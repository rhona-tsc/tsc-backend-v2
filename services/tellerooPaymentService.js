import mongoose from 'mongoose';
import { DateTime } from 'luxon';
import { buildMusicianPaymentPlan, isPayeMusician } from './musicianPaymentPlanService.js';
import { createTellerooClient, tellerooConfig, validTellerooId } from './tellerooClient.js';
import { bankFingerprint, recipientMatchesBank, submitTellerooPayment, tellerooState, verifiedTransaction, reconcileTellerooRecord, withTellerooRunLock } from './tellerooPaymentPolicy.js';

const db = () => mongoose.connection.db;
const coll = name => db().collection(name);
const esc = value => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const oid = value => mongoose.isValidObjectId(value) ? new mongoose.Types.ObjectId(value) : null;
const members = booking => booking.assignedMusicians?.length ? booking.assignedMusicians : booking.bookingDetails?.assignedMusicians || [];
const day = () => DateTime.now().setZone('Europe/London').toISODate();

export function tellerooPublicConfig(config = tellerooConfig()) {
  return { mode: config.mode, configured: config.configured, enabled: config.enabled, activationDate: config.activationDate, issues: config.issues, tokenConfigured: Boolean(config.token), accountConfigured: validTellerooId(config.accountId) };
}
export async function checkTellerooConnection(config = tellerooConfig()) {
  if (!config.token || !validTellerooId(config.accountId)) throw new Error('Add the Telleroo API token and account ID to the backend environment first.');
  const accounts = await createTellerooClient(config).accounts();
  const account = accounts.find(a => a.id === config.accountId && a.currency_code === 'GBP' && a.status === 'active');
  if (!account) throw new Error('The configured Telleroo account is not an active GBP account accessible to this token.');
  await coll('telleroosettings').updateOne({ _id: `connection:${config.mode}` }, { $set: { checkedAt: new Date(), accountId: config.accountId, successful: true } }, { upsert: true });
  return { ...tellerooPublicConfig(config), account: { name: account.name, currency: account.currency_code, availablePence: account.balance }, checkedAt: new Date() };
}

export async function linkTellerooRecipient({ musicianId, recipientId, verified, actor }, config = tellerooConfig()) {
  if (!oid(musicianId) || !validTellerooId(recipientId) || verified !== true) throw new Error('Choose a musician and Telleroo recipient, and confirm the bank and payee checks.');
  if (!config.configured) throw new Error('Complete the Telleroo connection settings first.');
  const musician = await coll('musicians').findOne({ _id: oid(musicianId) });
  if (!musician || musician.privateTestProfile || musician.profileDeletedAt || musician.mergedIntoMusicianId || isPayeMusician(musician)) throw new Error('This musician is not eligible for contractor payments.');
  const fingerprint = bankFingerprint(musician.bank_account, config.fingerprintSecret);
  const recipient = await createTellerooClient(config).recipient(recipientId);
  if (!recipientMatchesBank(recipient, musician.bank_account)) throw new Error('Telleroo recipient details do not exactly match this musician’s bank details, or the payee check is not a full match. Masked details require Telleroo support to verify access.');
  await coll('telleroorecipients').updateOne({ _id: `${config.mode}:${musicianId}` }, { $set: { mode: config.mode, musicianId, accountId: config.accountId, recipientId, bankFingerprint: fingerprint, verifiedAt: new Date(), verifiedBy: actor } }, { upsert: true });
  return { musicianId, verified: true, mode: config.mode };
}

async function planRows(bookings, config, asOf = new Date()) {
  const rows = bookings.flatMap(members), ids = [...new Set(rows.map(m => String(m.musicianId || '')).filter(mongoose.isValidObjectId))].map(oid);
  const emails = [...new Set(rows.map(m => String(m.email || '').trim()).filter(Boolean))];
  const musicians = await coll('musicians').find({ $or: [{ _id: { $in: ids } }, { mergedProfileIds: { $in: ids.map(String) } }, ...emails.map(email => ({ email: new RegExp(`^${esc(email)}$`, 'i') }))] }).project({ firstName: 1, lastName: 1, email: 1, mergedProfileIds: 1, mergedProfileEmails: 1, mergedIntoMusicianId: 1, privateTestProfile: 1, profileDeletedAt: 1, bank_account: 1 }).toArray();
  const refs = bookings.map(b => b.bookingRef).filter(Boolean);
  const duplicates = refs.length ? await coll('bookingboarditems').aggregate([{ $match: { bookingRef: { $in: refs } } }, { $group: { _id: '$bookingRef', count: { $sum: 1 } } }, { $match: { count: { $gt: 1 } } }]).toArray() : [];
  const plan = buildMusicianPaymentPlan({ bookings, musicians, duplicateRefs: duplicates.map(d => d._id), activationDate: config.activationDate, asOf });
  // A legacy job can exist even when its ID was not copied onto the board slot.
  // Reconcile that payout before introducing a second payment pipeline.
  const jobs = await coll('deputyjobs').find({ 'automation.bookingBoardItemId': { $in: [...bookings.map(b => b._id), ...bookings.map(b => String(b._id))] } }).project({ bookedMusicianId: 1, automation: 1 }).toArray();
  for (const entry of plan.payments) {
    const musician = musicians.find(m => String(m._id) === entry.musicianId);
    const ids = new Set([entry.musicianId, ...(musician?.mergedProfileIds || []).map(String)]);
    if (['due', 'scheduled'].includes(entry.state) && jobs.some(job => String(job.automation?.bookingBoardItemId) === entry.bookingId && ids.has(String(job.bookedMusicianId)))) {
      entry.state = 'needs_review'; entry.reasons.push('Legacy deputy job exists — reconcile its payout before Telleroo payment');
    }
  }
  return { musicians, plan };
}
async function currentPayment(record, config) {
  const booking = await coll('bookingboarditems').findOne({ _id: oid(record.bookingId) });
  if (!booking) return {};
  const { musicians, plan } = await planRows([booking], config);
  return { entry: plan.payments.find(p => p.musicianId === record.musicianId), musician: musicians.find(m => String(m._id) === record.musicianId), link: await coll('telleroorecipients').findOne({ _id: `${config.mode}:${record.musicianId}` }) };
}
async function recordBoardPayment(record, transaction) {
  if (record.mode !== 'live') return;
  const status = tellerooState(transaction.status);
  if (status !== 'paid' && status !== 'failed') return;
  const query = { _id: oid(record.bookingId), 'payments.bandPayments.transactionId': transaction.id };
  const existing = await coll('bookingboarditems').findOne(query, { projection: { _id: 1 } });
  if (existing) await coll('bookingboarditems').updateOne(query, { $set: { 'payments.bandPayments.$.providerStatus': transaction.status, 'payments.bandPayments.$.status': status } });
  else if (status === 'paid') await coll('bookingboarditems').updateOne({ _id: oid(record.bookingId), 'payments.bandPayments.transactionId': { $ne: transaction.id } }, { $push: { 'payments.bandPayments': { musicianId: oid(record.musicianId), amount: record.amountPence / 100, sentAt: new Date(), method: 'telleroo', transactionId: transaction.id, status, providerStatus: transaction.status } } });
}

export async function reconcileTellerooPayments(config = tellerooConfig()) {
  if (!config.token || !validTellerooId(config.accountId)) return { checked: 0 };
  const client = createTellerooClient(config);
  await coll('telleroopayments').updateMany({ mode: config.mode, status: 'preparing', transactionId: { $exists: false }, createdAt: { $lt: new Date(Date.now() - 300000) } }, { $set: { status: 'unknown', reason: 'Interrupted submission — reconciling with Telleroo before any further action.' } });
  const uncertain = await coll('telleroopayments').find({ mode: config.mode, status: 'unknown', 'instruction.account_id': config.accountId, transactionId: { $exists: false } }).limit(20).toArray();
  for (const record of uncertain) {
    try {
      const created = DateTime.fromJSDate(record.createdAt, { zone: 'Europe/London' });
      for (let page = 1; page <= 20; page++) {
        const transactions = await client.transactions({ account_id: config.accountId, start_date: created.minus({ days: 1 }).toISODate(), end_date: created.plus({ days: 1 }).toISODate(), page });
        const found = transactions.find(t => verifiedTransaction(t, record.instruction));
        if (found) { await coll('telleroopayments').updateOne({ _id: record._id }, { $set: { transactionId: found.id, status: tellerooState(found.status), providerStatus: found.status, reason: '', updatedAt: new Date() } }); break; }
        if (transactions.length < 40) break;
      }
    } catch { /* Retain the unknown claim. Never create a second transfer. */ }
  }
  // Keep checking sent transactions for late failures. Never treat initial API
  // acceptance, a webhook payload or an approval queue as a completed payment.
  const records = await coll('telleroopayments').find({ mode: config.mode, 'instruction.account_id': config.accountId, transactionId: { $exists: true }, $or: [{ createdAt: { $gte: DateTime.now().minus({ days: 90 }).toJSDate() } }, { status: { $nin: ['paid', 'failed', 'cancelled'] } }] }).sort({ checkedAt: 1 }).limit(100).toArray();
  let checked = 0;
  for (const record of records) {
    try {
      const booking = await coll('bookingboarditems').findOne({ _id: oid(record.bookingId) }, { projection: { status: 1, bookingStatus: 1, cancelled: 1, cancelledAt: 1, cancellation: 1 } });
      await reconcileTellerooRecord({ record, client, booking, ledger: coll('telleroopayments'), recordBoardPayment }); checked++;
    } catch { await coll('telleroopayments').updateOne({ _id: record._id }, { $set: { reason: 'Telleroo status or cancellation needs checking. No replacement payment will be submitted.', checkedAt: new Date() } }); }
  }
  return { checked };
}

async function runTellerooPaymentsLocked(renew) {
  if (mongoose.connection.readyState !== 1) return { enabled: false };
  const config = tellerooConfig();
  await renew();
  await reconcileTellerooPayments(config);
  await renew();
  if (!config.enabled) return { enabled: false };
  // Re-evaluate gates on every run; credentials and recipient links never live
  // in the browser. Board fees, allocation and cancellation remain authoritative.
  const client = createTellerooClient(config);
  const account = (await client.accounts()).find(a => a.id === config.accountId && a.status === 'active' && a.currency_code === 'GBP');
  if (!account || !Number.isSafeInteger(account.balance)) throw new Error('Telleroo GBP account is unavailable.');
  const bookings = await coll('bookingboarditems').find({ eventDateISO: { $gte: config.activationDate, $lte: day() } }).sort({ eventDateISO: 1 }).limit(2000).toArray();
  const { plan, musicians } = await planRows(bookings, config);
  const existing = await coll('telleroopayments').find({ mode: config.mode, bookingId: { $in: bookings.map(b => String(b._id)) } }).project({ bookingId: 1, musicianId: 1 }).toArray();
  const unrecorded = plan.payments.filter(entry => {
    const musician = musicians.find(m => String(m._id) === entry.musicianId);
    const aliases = new Set([entry.musicianId, ...(musician?.mergedProfileIds || []).map(String)]);
    return entry.state === 'due' && !existing.some(record => record.bookingId === entry.bookingId && aliases.has(record.musicianId));
  });
  const results = []; let available = account.balance;
  for (const entry of unrecorded) {
    if (results.length >= 20) break;
    await renew();
    if (entry.amountPence > available) continue;
    const musician = musicians.find(m => String(m._id) === entry.musicianId);
    const link = await coll('telleroorecipients').findOne({ _id: `${config.mode}:${entry.musicianId}` });
    if (!link?.verifiedAt) continue;
    if (link.bankFingerprint !== bankFingerprint(musician?.bank_account, config.fingerprintSecret)) continue;
    try {
      const result = await submitTellerooPayment({ config, entry, musician, link, client, ledger: coll('telleroopayments'), reload: async () => { await renew(); return currentPayment(entry, tellerooConfig()); } });
      results.push(result);
      if (result.state !== 'already_recorded') available -= entry.amountPence;
    } catch { results.push({ state: 'needs_review', bookingId: entry.bookingId, musicianId: entry.musicianId }); }
  }
  return { enabled: true, results };
}

export async function runTellerooPayments() {
  if (mongoose.connection.readyState !== 1) return { enabled: false };
  const config = tellerooConfig();
  if (!config.token || !validTellerooId(config.accountId)) return { enabled: false };
  return withTellerooRunLock(coll('telleroosettings'), runTellerooPaymentsLocked);
}

export async function tellerooFinanceView(bookingIds = [], musicians = []) {
  const config = tellerooConfig();
  const records = await coll('telleroopayments').find({ bookingId: { $in: bookingIds }, mode: config.mode }).project({ instruction: 0, bankFingerprint: 0 }).limit(2000).toArray();
  const links = await coll('telleroorecipients').find({ mode: config.mode, accountId: config.accountId, musicianId: { $in: musicians.map(m => String(m._id)) } }).limit(5000).toArray();
  const recipients = links.map(link => {
    let verified = false;
    try { verified = link.bankFingerprint === bankFingerprint(musicians.find(m => String(m._id) === link.musicianId)?.bank_account, config.fingerprintSecret); } catch {}
    return { musicianId: link.musicianId, verifiedAt: verified ? link.verifiedAt : null };
  });
  return { ...tellerooPublicConfig(config), payments: records, recipients };
}
