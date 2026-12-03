import { createHmac, createHash, randomUUID } from 'node:crypto';
import { isPayeMusician, isCancelledPaymentGig } from './musicianPaymentPlanService.js';

export function bankFingerprint(bank, secret) {
  if (!secret || !bank || !/^\d{6}$/.test(bank.sort_code || '') || !/^\d{8}$/.test(bank.account_number || '') || !String(bank.account_name || '').trim()) throw new Error('Complete bank details and the fingerprint secret are required.');
  return createHmac('sha256', secret).update(JSON.stringify([bank.sort_code, bank.account_number, bank.account_name.trim().toLowerCase()])).digest('hex');
}
export function recipientMatchesBank(recipient, bank) {
  const name = value => String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
  return Boolean(recipient && recipient.currency_code === 'GBP' && recipient.account_no === bank?.account_number && recipient.sort_code === bank?.sort_code && name(recipient.name) === name(bank?.account_name) && (!recipient.cop || recipient.cop === 'full_match') && recipient.cop_recipient_type_correct !== false);
}
export const paymentRecordId = (mode, entry) => `${mode}:${entry.bookingId}:${entry.musicianId}`;
export function paymentInstruction(config, entry, link) {
  const id = paymentRecordId(config.mode, entry);
  return { account_id: config.accountId, recipient_id: link.recipientId, amount: entry.amountPence, currency_code: 'GBP', reference: `TSC ${entry.bookingRef}`.replace(/[^a-zA-Z0-9 \-]/g, '').slice(0, 18), tag: 'musician-fees', reconciliation: id, idempotent_key: `tsc-${createHash('sha256').update(id).digest('hex')}` };
}
export function assertPaymentEligible(config, entry, musician, link) {
  if (!config.enabled || config.mode !== 'live') throw new Error('Live Telleroo transfers are disabled.');
  if (!entry || entry.state !== 'due' || entry.treatment !== 'Contractor' || isPayeMusician(musician) || isPayeMusician(entry)) throw new Error('Payment is not eligible for the contractor run.');
  if (!Number.isSafeInteger(entry.amountPence) || entry.amountPence <= 0) throw new Error('Invalid agreed payment amount.');
  if (!link?.verifiedAt || link.mode !== config.mode || link.accountId !== config.accountId || link.bankFingerprint !== bankFingerprint(musician?.bank_account, config.fingerprintSecret)) throw new Error('Telleroo recipient needs verification against the current bank details.');
}
export function verifiedTransaction(transaction, instruction) {
  return Boolean(transaction?.id && transaction.account_id === instruction.account_id && transaction.recipient_id === instruction.recipient_id && transaction.amount === instruction.amount && transaction.currency_code === instruction.currency_code && transaction.idempotent_key === instruction.idempotent_key);
}
export function tellerooState(status) {
  return ({ 'Payment Sent': 'paid', Failed: 'failed', Cancelled: 'cancelled', 'Preparing Payment': 'processing', 'Waiting for funds': 'waiting_for_funds', 'Waiting for approval': 'waiting_for_approval', 'On Hold': 'held', 'Looking into it': 'held' })[status] || 'needs_review';
}

export async function reconcileTellerooRecord({ record, client, booking, ledger, recordBoardPayment }) {
  let transaction = await client.transaction(record.transactionId);
  if (!verifiedTransaction(transaction, record.instruction)) throw new Error('Transaction identity mismatch');
  if ((!booking || isCancelledPaymentGig(booking)) && !['paid', 'failed', 'cancelled'].includes(tellerooState(transaction.status))) {
    await client.cancelTransfer(record.transactionId);
    transaction = await client.transaction(record.transactionId);
    if (!verifiedTransaction(transaction, record.instruction)) throw new Error('Transaction identity mismatch');
  }
  await ledger.updateOne({ _id: record._id }, { $set: { status: tellerooState(transaction.status), providerStatus: transaction.status, checkedAt: new Date(), updatedAt: new Date(), reason: '' } });
  await recordBoardPayment(record, transaction);
  return tellerooState(transaction.status);
}

export async function withTellerooRunLock(locks, run) {
  const owner = randomUUID(), id = 'payment-run-lock';
  try {
    const lock = await locks.findOneAndUpdate({ _id: id, $or: [{ expiresAt: { $lt: new Date() } }, { expiresAt: { $exists: false } }] }, { $set: { owner, expiresAt: new Date(Date.now() + 120000) } }, { upsert: true, returnDocument: 'after' });
    if ((lock?.owner || lock?.value?.owner) !== owner) return { skipped: 'another_run' };
  } catch (error) { if (error.code === 11000) return { skipped: 'another_run' }; throw error; }
  const renew = async () => {
    const result = await locks.updateOne({ _id: id, owner, expiresAt: { $gt: new Date() } }, { $set: { expiresAt: new Date(Date.now() + 120000) } });
    if (result.matchedCount !== 1) throw new Error('Telleroo payment runner lost its lock.');
  };
  try { return await run(renew); }
  finally { await locks.deleteOne({ _id: id, owner }); }
}

// A durable claim precedes the HTTP call. An uncertain call is never submitted
// again automatically; staff reconcile it in Telleroo. A fee edit cannot create
// a second key for the same musician and gig.
export async function submitTellerooPayment({ config, entry, musician, link, client, ledger, reload }) {
  assertPaymentEligible(config, entry, musician, link);
  const instruction = paymentInstruction(config, entry, link), id = paymentRecordId(config.mode, entry);
  try { await ledger.insertOne({ _id: id, mode: config.mode, bookingId: entry.bookingId, musicianId: entry.musicianId, bookingRef: entry.bookingRef, name: entry.name, amountPence: entry.amountPence, instruction, bankFingerprint: link.bankFingerprint, status: 'preparing', createdAt: new Date(), updatedAt: new Date() }); }
  catch (error) { if (error.code === 11000) return { state: 'already_recorded' }; throw error; }
  let submitted = false;
  try {
    const fresh = await reload();
    assertPaymentEligible(config, fresh.entry, fresh.musician, fresh.link);
    if (fresh.entry.amountPence !== entry.amountPence || fresh.link.recipientId !== link.recipientId || fresh.link.bankFingerprint !== link.bankFingerprint) throw new Error('Payment details changed before submission.');
    const recipient = await client.recipient(link.recipientId);
    if (!recipientMatchesBank(recipient, fresh.musician.bank_account)) throw new Error('Telleroo recipient no longer matches the verified bank details.');
    // Cancellation/allocation/payment evidence are read again after the API lookup.
    const final = await reload();
    assertPaymentEligible(config, final.entry, final.musician, final.link);
    if (final.link.bankFingerprint !== link.bankFingerprint || JSON.stringify(paymentInstruction(config, final.entry, final.link)) !== JSON.stringify(instruction)) throw new Error('Payment details changed before submission.');
    submitted = true;
    const transaction = await client.transfer(instruction);
    if (!verifiedTransaction(transaction, instruction)) throw new Error('Telleroo transaction does not match the payment instruction.');
    const status = tellerooState(transaction.status);
    await ledger.updateOne({ _id: id }, { $set: { transactionId: transaction.id, status, providerStatus: transaction.status, updatedAt: new Date() } });
    return { state: status, recordId: id };
  } catch (error) {
    await ledger.updateOne({ _id: id }, { $set: { status: submitted ? 'unknown' : 'held', reason: submitted ? 'Submission outcome needs checking in Telleroo. Do not create a replacement payment.' : error.message, updatedAt: new Date() } });
    return { state: submitted ? 'unknown' : 'held', recordId: id };
  }
}
