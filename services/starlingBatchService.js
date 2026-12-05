import mongoose from 'mongoose';
import { DateTime } from 'luxon';
import { randomUUID } from 'node:crypto';
import { buildMusicianPaymentPlan, isPayeMusician } from './musicianPaymentPlanService.js';
import { parseStarlingTemplate, starlingBankFingerprint, validateStarlingPayee, starlingInstruction, starlingCsv, encryptStarlingFile, decryptStarlingFile, reserveStarlingClaims, assertStarlingSnapshot, legacyPayoutNeedsChecking } from './starlingBatchPolicy.js';
const coll = name => mongoose.connection.db.collection(name);
const oid = value => { if (!mongoose.isValidObjectId(value)) throw new Error('Invalid booking or musician ID.'); return new mongoose.Types.ObjectId(value); };
const secret = () => process.env.STARLING_BATCH_SECRET || process.env.JWT_SECRET;
const now = () => DateTime.now().setZone('Europe/London');
const esc = value => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export async function starlingSettings() {
  return { activationDate: '2026-11-30', ...(await coll('starlingpaymentsettings').findOne({ _id: 'monday' }) || {}) };
}
export async function saveStarlingSettings(body, actor) {
  const patch = { updatedAt: new Date(), updatedBy: actor };
  if (body.activationDate !== undefined) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(body.activationDate) || !DateTime.fromISO(body.activationDate).isValid || body.historyChecked !== true) throw new Error('Choose a valid cutover date and confirm earlier/manual payments have been checked.');
    patch.activationDate = body.activationDate;
  }
  if (body.template !== undefined) patch.template = parseStarlingTemplate(body.template);
  await coll('starlingpaymentsettings').updateOne({ _id: 'monday' }, { $set: patch }, { upsert: true });
  return { saved: true };
}
export async function saveStarlingPayee(musicianId, body, actor) {
  const musician = await coll('musicians').findOne({ _id: oid(musicianId) });
  if (!musician || isPayeMusician(musician) || musician.privateTestProfile || musician.profileDeletedAt || musician.mergedIntoMusicianId) throw new Error('This profile is not eligible for contractor payments.');
  if (body.checked !== true) throw new Error('Confirm the payee name and bank details have been checked.');
  const name = validateStarlingPayee(musician.bank_account, body);
  await coll('starlingpayees').updateOne({ _id: musicianId }, { $set: { ...name, bankFingerprint: starlingBankFingerprint(musician.bank_account, secret()), verifiedAt: new Date(), verifiedBy: actor } }, { upsert: true });
  return { saved: true };
}
export async function starlingPlan(asOf = new Date()) {
  const clock = DateTime.fromJSDate(asOf, { zone: 'Europe/London' }), settings = await starlingSettings();
  const bookings = await coll('bookingboarditems').find({ eventDateISO: { $gte: settings.activationDate, $lt: clock.toISODate() } }).limit(2000).toArray();
  const members = bookings.flatMap(b => b.assignedMusicians?.length ? b.assignedMusicians : b.bookingDetails?.assignedMusicians || []);
  const ids = [...new Set(members.map(m => String(m.musicianId || '')).filter(mongoose.isValidObjectId))];
  const emails = [...new Set(members.map(m => String(m.email || '').trim()).filter(Boolean))];
  const musicians = await coll('musicians').find({ $or: [{ _id: { $in: ids.map(oid) } }, { mergedProfileIds: { $in: ids } }, ...emails.map(email => ({ email: new RegExp(`^${esc(email)}$`, 'i') }))] }).toArray();
  const refs = bookings.map(b => b.bookingRef).filter(Boolean);
  const duplicates = refs.length ? await coll('bookingboarditems').aggregate([{ $match: { bookingRef: { $in: refs } } }, { $group: { _id: '$bookingRef', count: { $sum: 1 } } }, { $match: { count: { $gt: 1 } } }]).toArray() : [];
  const plan = buildMusicianPaymentPlan({ bookings, musicians, duplicateRefs: duplicates.map(d => d._id), activationDate: settings.activationDate, asOf });
  const jobIds = members.map(m => m.deputyJobId).filter(id => mongoose.isValidObjectId(String(id))).map(id => oid(String(id)));
  const jobs = await coll('deputyjobs').find({ $or: [{ _id: { $in: jobIds } }, { 'automation.bookingBoardItemId': { $in: [...bookings.map(b => b._id), ...bookings.map(b => String(b._id))] } }] }).project({ bookedMusicianId: 1, automation: 1, payoutStatus: 1, latestTransferId: 1, payoutPaidAt: 1, paymentEvents: 1 }).toArray();
  const claims = await coll('starlingpaymentclaims').find({ bookingId: { $in: bookings.map(b => String(b._id)) }, status: { $ne: 'void' } }).toArray();
  const oldPayments = await coll('telleroopayments').find({ mode: 'live', bookingId: { $in: bookings.map(b => String(b._id)) } }).project({ bookingId: 1, musicianId: 1 }).toArray();
  const payees = await coll('starlingpayees').find({ _id: { $in: musicians.map(m => String(m._id)) } }).toArray();
  for (const entry of plan.payments) {
    const musician = musicians.find(m => String(m._id) === entry.musicianId);
    const aliases = new Set([entry.musicianId, ...(musician?.mergedProfileIds || []).map(String)]);
    const booking = bookings.find(b => String(b._id) === entry.bookingId);
    const slots = (booking?.assignedMusicians?.length ? booking.assignedMusicians : booking?.bookingDetails?.assignedMusicians || []).filter(m => aliases.has(String(m.musicianId)));
    const referenced = slots.map(m => String(m.deputyJobId || '')).filter(Boolean);
    const linked = jobs.filter(j => referenced.includes(String(j._id)) || (String(j.automation?.bookingBoardItemId) === entry.bookingId && aliases.has(String(j.bookedMusicianId))));
    const allJobIds = [...new Set([...referenced, ...linked.map(j => String(j._id))])].sort();
    if (allJobIds.length && entry.treatment === 'Contractor' && !['cancelled', 'already_paid'].includes(entry.state)) {
      const clearance = booking?.starlingLegacyClearances?.[entry.musicianId];
      const safe = clearance?.reviewedAt && clearance.reference && [...(clearance.jobIds || [])].sort().join(',') === allJobIds.join(',') && linked.length === allJobIds.length && !linked.some(legacyPayoutNeedsChecking);
      if (safe) {
        entry.reasons = entry.reasons.filter(r => !r.startsWith('Linked deputy job'));
        if (!entry.reasons.length) entry.state = !entry.clientPaid ? 'awaiting_funds' : clock.weekday === 1 && clock >= DateTime.fromISO(entry.releaseAt) ? 'due' : 'scheduled';
      } else {
        entry.state = 'needs_review'; entry.legacyJobIds = allJobIds;
        if (!entry.reasons.some(r => r.startsWith('Linked deputy job'))) entry.reasons.push('Linked deputy job — reconcile its existing payout before moving payment');
      }
    }
    const claim = claims.find(c => c.bookingId === entry.bookingId && aliases.has(c.musicianId));
    if (claim) { entry.batchId = claim.batchId; if (claim.status === 'paid') entry.state = 'already_paid'; else if (['due', 'scheduled', 'awaiting_funds'].includes(entry.state)) entry.state = 'reserved'; }
    if (oldPayments.some(p => p.bookingId === entry.bookingId && aliases.has(p.musicianId))) { entry.state = 'needs_review'; entry.reasons.push('Existing Telleroo payment instruction needs reconciliation.'); }
    const payee = payees.find(p => p._id === entry.musicianId);
    try { entry.payeeVerified = Boolean(payee?.verifiedAt && payee.bankFingerprint === starlingBankFingerprint(musician?.bank_account, secret())); } catch { entry.payeeVerified = false; }
    if (entry.state === 'due' && !entry.payeeVerified) { entry.state = 'needs_review'; entry.reasons.push('Verify the Starling payee name and current bank details.'); }
  }
  return { settings, bookings, musicians, payees, plan, clock };
}
export async function reconcileStarlingLegacy(bookingId, musicianId, body, actor) {
  if (body.noPriorPayment !== true || String(body.reference || '').trim().length < 10) throw new Error('Check Stripe and manual bank payments, then confirm this fee has not already been paid. Add a reconciliation reference.');
  const context = await starlingPlan();
  const entry = context.plan.payments.find(p => p.bookingId === bookingId && p.musicianId === musicianId);
  if (!entry?.legacyJobIds?.length) throw new Error('Refresh the payment plan; no unresolved legacy jobs were found for this fee.');
  const jobs = await coll('deputyjobs').find({ _id: { $in: entry.legacyJobIds.map(oid) } }).toArray();
  if (jobs.length !== entry.legacyJobIds.length || jobs.some(legacyPayoutNeedsChecking)) throw new Error('A legacy payout is missing, pending or already transferred. Reconcile that actual payment before proceeding.');
  await coll('bookingboarditems').updateOne({ _id: oid(bookingId) }, { $set: { [`starlingLegacyClearances.${musicianId}`]: { jobIds: entry.legacyJobIds, reviewedAt: new Date(), reviewedBy: actor, reference: body.reference.trim() } } });
  return { reconciled: true };
}
export async function starlingFinanceView(extraMusicians = []) {
  const context = await starlingPlan();
  const batches = await coll('starlingpaymentbatches').find({}).project({ file: 0, 'entries.bankFingerprint': 0 }).sort({ createdAt: -1 }).limit(30).toArray();
  const allMusicians = [...new Map([...context.musicians, ...extraMusicians].map(m => [String(m._id), m])).values()];
  const availablePayees = await coll('starlingpayees').find({ _id: { $in: allMusicians.map(m => String(m._id)) } }).toArray();
  const payeeSetup = allMusicians.filter(m => !isPayeMusician(m) && !m.privateTestProfile && !m.profileDeletedAt && !m.mergedIntoMusicianId).map(m => {
    let verified = false; try { verified = availablePayees.find(p => p._id === String(m._id))?.bankFingerprint === starlingBankFingerprint(m.bank_account, secret()); } catch {}
    return { musicianId: String(m._id), name: [m.firstName, m.lastName].filter(Boolean).join(' '), accountName: m.bank_account?.account_name || '', accountType: m.bank_account?.account_type || '', verified };
  });
  return { activationDate: context.settings.activationDate, templateReady: Boolean(context.settings.template), headers: context.settings.template?.headers || [], monday: context.clock.weekday === 1, ready: context.plan.payments.filter(p => p.state === 'due'), outstanding: context.plan.payments.filter(p => !['already_paid', 'paye', 'paye_review', 'cancelled'].includes(p.state)), payees: payeeSetup, batches };
}
export async function createStarlingBatch(keys, actor, { asOf = new Date() } = {}) {
  const { settings, musicians, payees, plan, clock } = await starlingPlan(asOf);
  if (clock.weekday !== 1 || clock.hour < 6) throw new Error('Create the weekly bank file on Monday from 06:00 London time.');
  if (!settings.template) throw new Error('Save Starling’s blank CSV template first.');
  if (!Array.isArray(keys) || !keys.length || keys.length > 250 || new Set(keys).size !== keys.length) throw new Error('Select between 1 and 250 different payments.');
  const entries = keys.map(key => { const entry = plan.payments.find(p => p.key === key); if (!entry || entry.state !== 'due') throw new Error('A selected fee is no longer eligible. Refresh before creating the file.'); return entry; });
  const instructions = entries.map(entry => starlingInstruction(entry, musicians.find(m => String(m._id) === entry.musicianId), payees.find(p => p._id === entry.musicianId), secret()));
  const csv = starlingCsv(settings.template, instructions), id = randomUUID();
  await coll('starlingpaymentbatches').insertOne({ _id: id, runDate: clock.toISODate(), status: 'building', createdAt: new Date(), createdBy: actor, entries: entries.map((e, i) => ({ key: e.key, bookingId: e.bookingId, musicianId: e.musicianId, bookingRef: e.bookingRef, name: e.name, amountPence: e.amountPence, bankFingerprint: payees.find(p => p._id === e.musicianId).bankFingerprint, status: 'reserved' })), totalPence: entries.reduce((s, e) => s + e.amountPence, 0) });
  try {
    await reserveStarlingClaims(coll('starlingpaymentclaims'), entries, id);
    await coll('starlingpaymentbatches').updateOne({ _id: id }, { $set: { status: 'ready', file: encryptStarlingFile(csv, secret()) } });
    return { id };
  } catch { await coll('starlingpaymentbatches').updateOne({ _id: id }, { $set: { status: 'needs_review' } }); throw new Error('Batch could not be completed, or a fee was reserved elsewhere. Review and void this batch before trying again.'); }
}
export async function prepareStarlingMondayBatch() {
  const context = await starlingPlan();
  if (context.clock.weekday !== 1 || !context.settings.template) return { prepared: false };
  const keys = context.plan.payments.filter(p => p.state === 'due').slice(0, 250).map(p => p.key);
  if (!keys.length) return { prepared: false, reason: 'no_eligible_fees' };
  return { prepared: true, ...(await createStarlingBatch(keys, 'scheduled-monday-run')) };
}
export async function downloadStarlingBatch(id, { asOf = new Date() } = {}) {
  const batch = await coll('starlingpaymentbatches').findOne({ _id: id });
  if (!batch || !['ready', 'downloaded'].includes(batch.status)) throw new Error('This batch cannot be downloaded.');
  const context = await starlingPlan(asOf);
  for (const item of batch.entries) {
    const current = context.plan.payments.find(p => p.key === item.key);
    const musician = context.musicians.find(m => String(m._id) === item.musicianId);
    assertStarlingSnapshot(item, current, musician, id, secret());
  }
  await coll('starlingpaymentbatches').updateOne({ _id: id }, { $set: { status: 'downloaded', downloadedAt: new Date() } });
  return { csv: decryptStarlingFile(batch.file, secret()), runDate: batch.runDate };
}
export async function confirmStarlingPayment(id, key, body, actor) {
  const batch = await coll('starlingpaymentbatches').findOne({ _id: id });
  const entry = batch?.entries.find(e => e.key === key);
  if (!entry || batch.status === 'void' || body.bankConfirmed !== true || !String(body.reference || '').trim() || String(body.reference).length > 200) throw new Error('Confirm the individual payment was sent in Starling and enter its bank reference.');
  const claim = await coll('starlingpaymentclaims').findOne({ _id: key, batchId: id, status: { $in: ['reserved', 'paid'] } });
  if (!claim) throw new Error('Payment reservation does not match this batch.');
  if (claim.status === 'paid' && claim.reference !== body.reference.trim()) throw new Error('This payment is already recorded with a different bank reference.');
  const transactionId = `starling:${id}:${key}`;
  const result = await coll('starlingpaymentclaims').updateOne({ _id: key, batchId: id, status: 'reserved' }, { $set: { status: 'paid', reference: body.reference.trim(), confirmedAt: new Date(), confirmedBy: actor } });
  if (!result.modifiedCount && claim.status !== 'paid') throw new Error('This reservation changed. Refresh and check the bank before continuing.');
  await coll('bookingboarditems').updateOne({ _id: oid(entry.bookingId), 'payments.bandPayments.transactionId': { $ne: transactionId } }, { $push: { 'payments.bandPayments': { musicianId: oid(entry.musicianId), amount: entry.amountPence / 100, sentAt: new Date(), method: 'starling', transactionId, status: 'paid', bankReference: body.reference.trim() } } });
  await coll('starlingpaymentbatches').updateOne({ _id: id, 'entries.key': key }, { $set: { 'entries.$.status': 'paid', 'entries.$.reference': body.reference.trim() } });
  return { confirmed: true };
}
export async function voidStarlingBatch(id, body, actor) {
  if (body.bankDraftCancelled !== true || String(body.reason || '').trim().length < 10) throw new Error('Confirm no payments were sent and any uploaded/scheduled Starling draft is cancelled. Add a reason.');
  const batch = await coll('starlingpaymentbatches').findOne({ _id: id });
  if (!batch || batch.entries.some(e => e.status === 'paid')) throw new Error('A batch with confirmed payments cannot be voided.');
  await coll('starlingpaymentbatches').updateOne({ _id: id }, { $set: { status: 'void', voidedAt: new Date(), voidedBy: actor, voidReason: body.reason } });
  await coll('starlingpaymentclaims').updateMany({ batchId: id, status: 'reserved' }, { $set: { status: 'void' } });
  return { voided: true };
}
export async function voidStarlingEntry(id, key, body, actor) {
  if (body.bankPaymentCancelled !== true || String(body.reason || '').trim().length < 10) throw new Error('Confirm this individual payment was not sent and any scheduled bank instruction is cancelled. Add a reason.');
  const result = await coll('starlingpaymentclaims').updateOne({ _id: key, batchId: id, status: 'reserved' }, { $set: { status: 'void', voidedAt: new Date(), voidedBy: actor, voidReason: body.reason } });
  if (!result.modifiedCount) throw new Error('This payment is no longer reserved in this file. Refresh before proceeding.');
  await coll('starlingpaymentbatches').updateOne({ _id: id, 'entries.key': key }, { $set: { 'entries.$.status': 'void' } });
  return { voided: true };
}
