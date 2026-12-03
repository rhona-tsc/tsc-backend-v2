import test from 'node:test';
import assert from 'node:assert/strict';
import { createTellerooClient, tellerooConfig } from '../services/tellerooClient.js';
import { bankFingerprint, recipientMatchesBank, paymentInstruction, paymentRecordId, assertPaymentEligible, submitTellerooPayment, tellerooState, verifiedTransaction, reconcileTellerooRecord, withTellerooRunLock } from '../services/tellerooPaymentPolicy.js';
const accountId = '11111111-1111-1111-1111-111111111111', recipientId = '22222222-2222-2222-2222-222222222222', txId = '33333333-3333-3333-3333-333333333333';
const config = { mode: 'live', enabled: true, accountId, fingerprintSecret: 'test-secret' };
const musician = { _id: 'musician', bank_account: { sort_code: '123456', account_number: '12345678', account_name: 'Test Player' } };
const entry = { bookingId: 'booking', musicianId: 'musician', bookingRef: 'TEST 123', name: 'Test Player', state: 'due', treatment: 'Contractor', amountPence: 22500 };
const link = { mode: 'live', accountId, recipientId, verifiedAt: new Date(), bankFingerprint: bankFingerprint(musician.bank_account, config.fingerprintSecret) };
const recipient = { id: recipientId, currency_code: 'GBP', name: 'Test Player', account_no: '12345678', sort_code: '123456' };
const instruction = paymentInstruction(config, entry, link);
const transaction = { id: txId, ...instruction, status: 'Preparing Payment' };
const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

test('sandbox is the default; production needs its own token, account, activation and an explicit enable flag', () => {
  assert.equal(tellerooConfig({}).mode, 'sandbox'); assert.equal(tellerooConfig({}).enabled, false);
  const env = { TELLEROO_MODE: 'live', TELLEROO_LIVE_API_TOKEN: 'secret', TELLEROO_LIVE_ACCOUNT_ID: accountId, MUSICIAN_PAYMENTS_ACTIVATION_DATE: '2026-12-03', JWT_SECRET: 'hash-secret', TELLEROO_PAYMENTS_ENABLED: 'true', TELLEROO_SANDBOX_VERIFIED: 'true' };
  assert.equal(tellerooConfig(env).enabled, false); assert.match(tellerooConfig(env).issues.join(' '), /Starling/);
  assert.equal(tellerooConfig({ ...env, AUTO_DEPUTY_PAYOUTS_ENABLED: 'true' }).enabled, false);
  assert.equal(tellerooConfig({ ...env, TELLEROO_MODE: 'sandbox' }).enabled, false);
  assert.equal(tellerooConfig({ ...env, TELLEROO_MODE: 'https://attacker.example' }).configured, false);
  assert.equal(tellerooConfig({ ...env, TELLEROO_LIVE_API_TOKEN: '' }).enabled, false);
  assert.equal(tellerooConfig({ ...env, TELLEROO_SANDBOX_VERIFIED: '' }).enabled, false);
  assert.equal(tellerooConfig({ ...env, MUSICIAN_PAYMENTS_ACTIVATION_DATE: '2026-02-31' }).configured, false);
});
test('client uses the fixed HTTPS origin, Authorization header and pence in a form-encoded request', async () => {
  let called;
  const client = createTellerooClient({ mode: 'sandbox', token: 'private-token', fetchImpl: async (url, options) => { called = { url, options }; return response({ transaction }); } });
  await client.transfer(instruction);
  assert.equal(called.url, 'https://sandbox.telleroo.com/bank_transfers');
  assert.equal(called.options.headers.Authorization, 'private-token');
  assert.equal(called.options.redirect, 'error');
  assert.equal(called.options.headers['Content-Type'], 'application/x-www-form-urlencoded');
  assert.equal(called.options.body.get('amount'), '22500');
  assert.equal(called.options.body.get('idempotent_key'), instruction.idempotent_key);
});
test('Telleroo 409 replay is accepted only for the exact durable idempotent key', async () => {
  const client = body => createTellerooClient({ mode: 'sandbox', token: 'secret', fetchImpl: async () => response(body, 409) });
  assert.equal((await client({ transaction }).transfer(instruction)).id, txId);
  await assert.rejects(client({ transaction: { ...transaction, idempotent_key: 'other' } }).transfer(instruction), /HTTP 409/);
});
test('HTTP and transport errors do not disclose provider bodies or credentials', async () => {
  for (const fetchImpl of [async () => response({ secret: 'sensitive-bank-data' }, 400), async () => { throw new Error('private-token sensitive-bank-data'); }]) {
    const client = createTellerooClient({ mode: 'live', token: 'private-token', fetchImpl });
    await assert.rejects(client.transfer(instruction), error => !/private-token|sensitive-bank-data/.test(error.message));
  }
});
test('bank changes invalidate the link; masked, mismatched and partial payee matches are rejected', () => {
  assert.equal(recipientMatchesBank(recipient, musician.bank_account), true);
  for (const update of [{ account_no: '****5678' }, { sort_code: '654321' }, { name: 'Someone Else' }, { cop: 'partial_match' }, { cop_recipient_type_correct: false }, { currency_code: 'USD' }]) assert.equal(recipientMatchesBank({ ...recipient, ...update }, musician.bank_account), false);
  assert.throws(() => assertPaymentEligible(config, entry, { ...musician, bank_account: { ...musician.bank_account, account_number: '87654321' } }, link), /verification/);
  assert.ok(!link.bankFingerprint.includes('12345678'));
});
test('Ewan, cancelled/unconfirmed/paid/held allocations, sandbox and missing bank verification cannot submit', () => {
  for (const state of ['cancelled', 'already_paid', 'needs_review', 'scheduled', 'paye']) assert.throws(() => assertPaymentEligible(config, { ...entry, state }, musician, link));
  assert.throws(() => assertPaymentEligible(config, entry, { ...musician, email: 'ewanneilmcintosh@gmail.com' }, link));
  assert.throws(() => assertPaymentEligible({ ...config, mode: 'sandbox' }, entry, musician, link));
  assert.throws(() => assertPaymentEligible({ ...config, enabled: false }, entry, musician, link));
  assert.throws(() => assertPaymentEligible(config, entry, musician, null));
});
test('the payment key stays fixed after a fee edit and separate sandbox and live records cannot collide', () => {
  assert.equal(paymentInstruction(config, { ...entry, amountPence: 99999 }, link).idempotent_key, instruction.idempotent_key);
  assert.notEqual(paymentRecordId('live', entry), paymentRecordId('sandbox', entry));
});
function harness({ transfer = async () => transaction, reload, fetchRecipient = async () => recipient } = {}) {
  const records = new Map(); let sends = 0;
  const ledger = { insertOne: async record => { if (records.has(record._id)) { const error = new Error('duplicate'); error.code = 11000; throw error; } records.set(record._id, record); }, updateOne: async (query, update) => Object.assign(records.get(query._id), update.$set) };
  const current = { entry, musician, link };
  return { records, sends: () => sends, args: { config, ...current, ledger, reload: reload || (async () => current), client: { recipient: fetchRecipient, transfer: async fields => { sends++; assert.equal(records.size, 1, 'claim must exist before HTTP'); return transfer(fields); } } } };
}
test('a successful submission is durable and concurrent/repeated runs create only one transfer', async () => {
  const h = harness(); const results = await Promise.all([submitTellerooPayment(h.args), submitTellerooPayment(h.args)]);
  assert.equal(h.sends(), 1); assert.ok(results.some(r => r.state === 'processing'));
  assert.equal(h.records.get(paymentRecordId('live', entry)).transactionId, txId);
  assert.equal((await submitTellerooPayment({ ...h.args, entry: { ...entry, amountPence: 30000 } })).state, 'already_recorded');
  assert.equal(h.sends(), 1);
});
test('a timeout keeps the permanent unknown claim and never automatically resends', async () => {
  const h = harness({ transfer: async () => { throw new Error('timeout'); } });
  assert.equal((await submitTellerooPayment(h.args)).state, 'unknown');
  assert.equal((await submitTellerooPayment(h.args)).state, 'already_recorded'); assert.equal(h.sends(), 1);
});
test('a cancellation or fee/bank change during the preflight lookup stops submission', async () => {
  for (const changed of [{ entry: { ...entry, state: 'cancelled' } }, { entry: { ...entry, amountPence: 22600 } }, { link: { ...link, recipientId: accountId } }, { musician: { ...musician, bank_account: { ...musician.bank_account, account_number: '87654321' } } }]) {
    let reads = 0;
    const h = harness({ reload: async () => (++reads === 1 ? { entry, musician, link } : { entry, musician, link, ...changed }) });
    assert.equal((await submitTellerooPayment(h.args)).state, 'held'); assert.equal(h.sends(), 0);
  }
});
test('mismatched provider response is held as unknown and never marks a payment paid', async () => {
  for (const update of [{ amount: 1 }, { account_id: recipientId }, { recipient_id: accountId }, { idempotent_key: 'wrong' }, { currency_code: 'USD' }]) {
    assert.equal(verifiedTransaction({ ...transaction, ...update }, instruction), false);
    const h = harness({ transfer: async () => ({ ...transaction, ...update, status: 'Payment Sent' }) });
    assert.equal((await submitTellerooPayment(h.args)).state, 'unknown');
  }
});
test('only Payment Sent counts as paid; queued and late failure states remain distinct', () => {
  for (const status of ['Preparing Payment', 'Waiting for approval', 'Waiting for funds', 'Looking into it', 'On Hold', 'Failed', 'Cancelled', 'Unexpected']) assert.notEqual(tellerooState(status), 'paid');
  assert.equal(tellerooState('Payment Sent'), 'paid'); assert.equal(tellerooState('Failed'), 'failed');
});
test('reconciliation catches a late failure after a payment was sent', async () => {
  const writes = [], board = [];
  const record = { _id: 'record', transactionId: txId, instruction, status: 'paid' };
  const state = await reconcileTellerooRecord({ record, booking: {}, client: { transaction: async () => ({ ...transaction, status: 'Failed' }) }, ledger: { updateOne: async (filter, update) => writes.push(update.$set) }, recordBoardPayment: async (record, tx) => board.push(tx.status) });
  assert.equal(state, 'failed'); assert.equal(writes[0].status, 'failed'); assert.deepEqual(board, ['Failed']);
});
test('cancelling a gig attempts to cancel a queued transfer, then checks the actual Telleroo result', async () => {
  let reads = 0, cancels = 0; const writes = [];
  const state = await reconcileTellerooRecord({ record: { _id: 'record', transactionId: txId, instruction }, booking: { cancelled: true }, client: { transaction: async () => ({ ...transaction, status: ++reads === 1 ? 'Waiting for funds' : 'Cancelled' }), cancelTransfer: async id => { assert.equal(id, txId); cancels++; } }, ledger: { updateOne: async (filter, update) => writes.push(update.$set) }, recordBoardPayment: async () => {} });
  assert.equal(cancels, 1); assert.equal(reads, 2); assert.equal(state, 'cancelled'); assert.equal(writes[0].status, 'cancelled');
});
test('an unrelated Telleroo transaction cannot alter the ledger or booking', async () => {
  await assert.rejects(reconcileTellerooRecord({ record: { transactionId: txId, instruction }, booking: {}, client: { transaction: async () => ({ ...transaction, amount: 1 }) }, ledger: { updateOne: async () => assert.fail('must not write') }, recordBoardPayment: async () => assert.fail('must not record') }), /identity mismatch/);
});
test('overlapping server workers cannot both spend the same account balance', async () => {
  let lock = null, runs = 0;
  const locks = {
    findOneAndUpdate: async (filter, update) => { if (lock) { const error = new Error('duplicate'); error.code = 11000; throw error; } lock = { ...update.$set }; return lock; },
    updateOne: async filter => ({ matchedCount: lock?.owner === filter.owner ? 1 : 0 }),
    deleteOne: async filter => { assert.equal(lock.owner, filter.owner); lock = null; },
  };
  const results = await Promise.all([withTellerooRunLock(locks, async renew => { await renew(); runs++; return 'ran'; }), withTellerooRunLock(locks, async () => { runs++; return 'ran'; })]);
  assert.equal(runs, 1); assert.ok(results.some(r => r?.skipped === 'another_run')); assert.equal(lock, null);
});
test('a lost runner lease prevents later submission and releases only its own lock', async () => {
  let owner, released;
  const locks = { findOneAndUpdate: async (filter, update) => { owner = update.$set.owner; return { owner }; }, updateOne: async () => ({ matchedCount: 0 }), deleteOne: async filter => { released = filter.owner; } };
  await assert.rejects(withTellerooRunLock(locks, async renew => { await renew(); assert.fail('must not reach the transfer'); }), /lost its lock/);
  assert.equal(released, owner);
});
