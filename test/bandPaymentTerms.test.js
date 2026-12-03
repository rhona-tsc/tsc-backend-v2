import test from 'node:test';
import assert from 'node:assert/strict';
import { paymentTermsDecision, paymentTermsClientDraft, nextBandBalanceUpdate } from '../services/bandPaymentTermsPolicy.js';
import { recordBandPaymentVote, sendBandMessageOnce } from '../services/bandPaymentWorkflowService.js';

const booking = { _id: 'board', bookingRef: 'REF', bandSize: 2, bookingStatus: 'confirmed', eventDateISO: '2026-12-30', invoiceDueDateISO: '2026-12-01', assignedMusicians: [{ musicianId: 'a', status: 'confirmed' }, { musicianId: 'b', status: 'accepted' }], payments: { balancePaymentReceived: false } };
const proposal = { _id: '0123456789abcdef01234567', active: true, participantIds: ['a', 'b'], bookingRef: 'REF', eventDate: booking.eventDateISO, originalDueDate: booking.invoiceDueDateISO, proposedPaymentDate: '2026-12-31', votes: {} };

test('silence and a majority cannot produce a client acceptance', () => {
  for (const votes of [{}, { a: { decision: 'accept' } }, { a: { decision: 'accept' }, outsider: { decision: 'accept' } }]) {
    const decision = paymentTermsDecision({ ...proposal, votes }, booking);
    assert.equal(decision.state, 'pending'); assert.equal(decision.canAccept, false);
    assert.equal(paymentTermsClientDraft(proposal, decision), '');
  }
});
test('only unanimous decisions from the current complete band unlock acceptance', () => {
  const decision = paymentTermsDecision({ ...proposal, votes: { a: { decision: 'accept' }, b: { decision: 'accept' } } }, booking);
  assert.equal(decision.state, 'unanimous'); assert.equal(decision.canAccept, true);
  assert.match(paymentTermsClientDraft(proposal, decision), /All members of the band have agreed/);
});
test('one refusal blocks acceptance and creates the requested polite contract reply', () => {
  const decision = paymentTermsDecision({ ...proposal, votes: { a: { decision: 'accept' }, b: { decision: 'decline' } } }, booking);
  assert.equal(decision.state, 'declined'); assert.equal(decision.canAccept, false);
  const draft = paymentTermsClientDraft(proposal, decision);
  assert.match(draft, /not in a position to accept/); assert.match(draft, /adhere to the payment terms in your contract/);
  assert.ok(!draft.includes('b declined'));
});
test('a roster, invoice-date or event-date change invalidates all earlier yes votes', () => {
  const voted = { ...proposal, votes: { a: { decision: 'accept' }, b: { decision: 'accept' } } };
  for (const update of [{ invoiceDueDateISO: '2026-12-02' }, { eventDateISO: '2026-12-29' }, { assignedMusicians: [{ musicianId: 'a', status: 'confirmed' }, { musicianId: 'c', status: 'confirmed' }] }, { bandSize: 3 }, { assignedMusicians: [{ musicianId: 'a', status: 'confirmed' }, { musicianId: 'b', status: 'selected' }] }]) assert.equal(paymentTermsDecision(voted, { ...booking, ...update }).canAccept, false);
  for (const update of [{ status: 'cancelled' }, { cancellation: { cancelledAt: new Date() } }, { balancePaid: true }, { bookingStatus: 'provisional' }]) assert.equal(paymentTermsDecision(voted, { ...booking, ...update }).canAccept, false);
  assert.equal(paymentTermsDecision({ ...voted, active: false }, booking).canAccept, false);
});
test('duplicate roles for one musician cannot stand in for a missing band member', () => {
  assert.equal(paymentTermsDecision({ ...proposal, participantIds: ['a'], votes: { a: { decision: 'accept' } } }, { ...booking, assignedMusicians: [{ musicianId: 'a', status: 'confirmed' }, { musicianId: 'a', status: 'confirmed' }] }).canAccept, false);
});

test('first overdue update starts after the invoice due day, with no premature notices', () => {
  assert.equal(nextBandBalanceUpdate(booking, null, '2026-12-01T23:59:00Z'), null);
  assert.equal(nextBandBalanceUpdate(booking, null, '2026-12-02T00:00:00Z').kind, 'overdue');
  assert.equal(nextBandBalanceUpdate({ ...booking, invoiceDueDateISO: '' }, null, '2026-12-02'), null);
  assert.equal(nextBandBalanceUpdate({ ...booking, balancePaid: 'false' }, null, '2026-12-02').kind, 'overdue');
});
test('weekly reminders become daily in the last seven days and stop duplicating within a day', () => {
  const last = { kind: 'overdue', wasOverdue: true, dueDate: booking.invoiceDueDateISO, sentAt: '2026-12-02T09:00:00Z' };
  assert.equal(nextBandBalanceUpdate(booking, last, '2026-12-08T09:00:00Z'), null);
  assert.equal(nextBandBalanceUpdate(booking, last, '2026-12-09T09:00:00Z').kind, 'weekly');
  const week = { ...last, kind: 'weekly', sentAt: '2026-12-22T09:00:00Z' };
  assert.equal(nextBandBalanceUpdate(booking, week, '2026-12-23T09:00:00Z').kind, 'daily');
  assert.equal(nextBandBalanceUpdate(booking, { ...week, kind: 'daily', sentAt: '2026-12-23T08:00:00Z' }, '2026-12-23T09:00:00Z'), null);
});
test('payment triggers one confirmation, including after the gig, and cancellation stops all updates', () => {
  const last = { kind: 'daily', wasOverdue: true, dueDate: booking.invoiceDueDateISO, sentAt: '2026-12-30T09:00:00Z' };
  assert.equal(nextBandBalanceUpdate({ ...booking, balancePaid: true }, last, '2027-01-02').kind, 'paid');
  assert.equal(nextBandBalanceUpdate({ ...booking, payments: { invoicePaid: true } }, { ...last, kind: 'paid' }, '2027-01-02'), null);
  assert.equal(nextBandBalanceUpdate({ ...booking, balancePaid: true }, null, '2026-12-03'), null);
  assert.equal(nextBandBalanceUpdate({ ...booking, bookingStatus: 'cancelled', balancePaid: true }, last, '2027-01-02'), null);
  assert.equal(nextBandBalanceUpdate(booking, last, '2027-01-02'), null);
});
test('a properly recorded new invoice deadline restarts overdue updates only after that deadline', () => {
  const last = { kind: 'weekly', wasOverdue: true, dueDate: booking.invoiceDueDateISO, sentAt: '2026-12-10T09:00Z' };
  assert.equal(nextBandBalanceUpdate({ ...booking, invoiceDueDateISO: '2026-12-20' }, last, '2026-12-19'), null);
  assert.equal(nextBandBalanceUpdate({ ...booking, invoiceDueDateISO: '2026-12-20' }, last, '2026-12-21').kind, 'overdue');
});

test('another musician cannot vote and an existing vote cannot be overwritten', async () => {
  let writes = 0;
  const proposals = { findOne: async () => proposal, updateOne: async filter => { writes++; assert.deepEqual(filter['votes.a'], { $exists: false }); return { modifiedCount: 0 }; } };
  const deps = { proposals, view: async () => ({ decision: { state: 'pending' } }) };
  await assert.rejects(recordBandPaymentVote(proposal._id, 'outsider', 'accept', deps), /not addressed/); assert.equal(writes, 0);
  await assert.rejects(recordBandPaymentVote(proposal._id, 'a', 'accept', deps), /already been recorded/); assert.equal(writes, 1);
  await assert.rejects(recordBandPaymentVote(proposal._id, 'a', 'maybe', deps), /accept or decline/);
});
test('a closed or changed proposal rejects a vote before any write', async () => {
  const deps = { proposals: { findOne: async () => proposal, updateOne: async () => assert.fail('must not write') }, view: async () => ({ decision: { state: 'changed' } }) };
  await assert.rejects(recordBandPaymentVote(proposal._id, 'a', 'accept', deps), /no longer open/);
});
test('the outbox sends once and holds uncertain mail delivery for checking rather than resending', async () => {
  const keys = new Set(), statuses = [], updates = [];
  const events = { insertOne: async item => { if (keys.has(item._id)) { const error = new Error('duplicate'); error.code = 11000; throw error; } keys.add(item._id); }, updateOne: async (filter, update) => statuses.push(update.$set.status) };
  const states = { updateOne: async (filter, update) => updates.push(update.$set) };
  const person = { musicianId: 'a', email: 'a@example.com' }, message = { subject: 'Test', body: 'Test only' }, state = { _id: 'state', bookingId: 'board', musicianId: 'a', kind: 'overdue', dueDate: '2026-12-01' };
  let sends = 0; const send = async () => { sends++; return { ok: true, accepted: ['a@example.com'], messageId: 'test-message' }; };
  assert.equal((await sendBandMessageOnce('key', person, message, state, { events, states, send })).state, 'sent');
  assert.equal((await sendBandMessageOnce('key', person, message, state, { events, states, send })).state, 'already_recorded'); assert.equal(sends, 1);
  assert.equal((await sendBandMessageOnce('failed-key', person, message, state, { events, states, send: async () => { throw new Error('connection lost'); } })).state, 'delivery_needs_checking');
  assert.equal(updates.at(-1).blocked, true); assert.equal(statuses.at(-1), 'needs_review');
});
