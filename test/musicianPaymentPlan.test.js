import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMusicianPaymentPlan, isPayeMusician } from '../services/musicianPaymentPlanService.js';
const person = { _id: 'musician-1', firstName: 'Test', lastName: 'Player', email: 'test@example.com', bank_account: { account_name: 'Test Player', sort_code: '123456', account_number: '12345678' } };
const slot = { musicianId: person._id, roleSlotId: 'guitar', role: 'Guitar', status: 'confirmed', fee: 200, travelFee: 25, totalFee: 225, currency: 'GBP' };
const booking = { _id: 'board-1', bookingRef: 'REF-1', eventDateISO: '2026-12-03', bookingStatus: 'confirmed', assignedMusicians: [slot], payments: { balancePaymentReceived: false } };
const plan = (changes = {}) => buildMusicianPaymentPlan({ bookings: [booking], musicians: [person], asOf: '2026-12-07T06:00:00Z', activationDate: '2026-12-03', ...changes });

test('Monday runs cover the previous week only once funds reach TSC', () => {
  const unpaid = plan().payments[0];
  assert.equal(unpaid.dueDate, '2026-12-07'); assert.equal(unpaid.state, 'awaiting_funds'); assert.equal(unpaid.clientPaid, false);
  const paidBooking = { ...booking, payments: { balancePaymentReceived: true } };
  assert.equal(plan({ bookings: [paidBooking] }).payments[0].state, 'due');
  assert.equal(plan({ bookings: [paidBooking], asOf: '2026-12-07T05:59:59Z' }).payments[0].state, 'scheduled');
  assert.equal(plan({ bookings: [paidBooking], asOf: '2026-12-08T10:00:00Z' }).payments[0].dueDate, '2026-12-14');
  assert.equal(unpaid.amountPence, 22500); assert.equal(plan().execution.enabled, false);
});
test('London Monday runs survive leap years and daylight saving changes', () => {
  for (const [date, due, release] of [['2026-03-25', '2026-03-30', '2026-03-30T06:00:00.000+01:00'], ['2028-02-25', '2028-02-28', '2028-02-28T06:00:00.000+00:00']]) {
    const row = plan({ bookings: [{ ...booking, eventDateISO: date }], activationDate: '2026-01-01', asOf: '2026-01-01T10:00:00Z' }).payments[0];
    assert.equal(row.dueDate, due); assert.equal(row.releaseAt, release);
  }
});
test('cancelled gigs are excluded even if another status still says confirmed', () => {
  assert.equal(plan({ bookings: [{ ...booking, status: 'cancelled' }] }).payments[0].state, 'cancelled');
  assert.equal(plan({ bookings: [{ ...booking, cancelledAt: new Date() }] }).payroll.length, 0);
});
test('Ewan is payroll-only by canonical ID, email and merged identity, never by first name alone', () => {
  for (const m of [{ musicianId: '6a05f1a00358e40a87adb33d' }, { email: 'EWANNEILMCINTOSH@GMAIL.COM' }, { mergedProfileIds: ['6a05f1a00358e40a87adb33d'] }]) assert.equal(isPayeMusician(m), true);
  assert.equal(isPayeMusician({ firstName: 'Ewan', email: 'someone-else@example.com' }), false);
  assert.equal(isPayeMusician(null), false);
});
test('PAYE tallies completed fees separately from travel and future earnings', () => {
  const ewan = { ...person, _id: '6a05f1a00358e40a87adb33d', firstName: 'Ewan', lastName: 'McIntosh', bank_account: {} };
  const b = { ...booking, assignedMusicians: [{ ...slot, musicianId: ewan._id }] };
  const result = plan({ musicians: [ewan], bookings: [b, { ...b, _id: 'future', bookingRef: 'future', eventDateISO: '2026-12-30' }] });
  assert.ok(result.payments.every(p => p.state === 'paye'));
  assert.deepEqual(result.payroll[0], { month: '2026-12', name: 'Ewan McIntosh', earnedFeePence: 20000, earnedExpensesPence: 2500, forecastFeePence: 20000, needsReview: 0, gigs: 1 });
  assert.equal(plan({ musicians: [ewan], bookings: [{ ...b, status: 'cancelled' }] }).payroll.length, 0);
});
test('unknown or unconfirmed fees never enter earned PAYE totals', () => {
  const ewan = { ...person, email: 'ewanneilmcintosh@gmail.com' };
  const result = plan({ musicians: [ewan], bookings: [{ ...booking, assignedMusicians: [{ ...slot, status: 'selected' }] }] });
  assert.equal(result.payroll[0].earnedFeePence, 0); assert.equal(result.payroll[0].needsReview, 1);
});
test('existing payment evidence and linked deputy jobs prevent duplicate payment instructions', () => {
  for (const update of [{ payments: { bandPaymentsSent: true } }, { payments: { bandPayments: [{ musicianId: person._id, amount: 225 }] } }, { assignedMusicians: [{ ...slot, paymentStatus: 'paid' }] }]) assert.equal(plan({ bookings: [{ ...booking, ...update }] }).payments[0].state, 'already_paid');
  assert.match(plan({ bookings: [{ ...booking, assignedMusicians: [{ ...slot, deputyJobId: 'existing-job' }] }] }).payments[0].reasons.join(' '), /Linked deputy job/);
});
test('partial musician payments are held for reconciliation rather than paid in full again', () => {
 const row = plan({bookings:[{...booking,payments:{bandPayments:[{musicianId:person._id,amount:20}]}}]}).payments[0];
 assert.equal(row.state,'needs_review');assert.match(row.reasons.join(' '),/Partial musician payment/);
});
test('duplicate booking rows or duplicate role slots require reconciliation', () => {
  for (const changes of [{ bookings: [booking, { ...booking, _id: 'duplicate' }] }, { duplicateRefs: ['REF-1'] }, { bookings: [{ ...booking, assignedMusicians: [slot, slot] }] }]) assert.ok(plan(changes).payments.every(p => p.state === 'needs_review'));
});
test('distinct roles for the same musician aggregate once per booking', () => {
  const result = plan({ bookings: [{ ...booking, assignedMusicians: [slot, { ...slot, roleSlotId: 'dj', role: 'DJ', fee: 100, travelFee: 0, totalFee: 100 }] }] });
  assert.equal(result.payments.length, 1); assert.equal(result.payments[0].amountPence, 32500);
});
test('malformed money, currency and missing bank data are held', () => {
  for (const update of [{ fee: -1 }, { totalFee: 20 }, { fee: 'bad' }, { fee: 200.001 }, { fee: 0, travelFee: 0, totalFee: 0 }, { currency: 'USD' }]) assert.equal(plan({ bookings: [{ ...booking, assignedMusicians: [{ ...slot, ...update }] }] }).payments[0].state, 'needs_review');
  assert.equal(plan({ musicians: [{ ...person, bank_account: {} }] }).payments[0].state, 'needs_review');
});
test('no missing activation date or historic booking silently becomes payable', () => {
  assert.match(plan({ activationDate: '' }).payments[0].reasons.join(' '), /activation date/);
  assert.match(plan({ activationDate: '2026-12-04' }).payments[0].reasons.join(' '), /Historic gig/);
});
test('the payment-plan response never exposes bank account details or enables transfers', () => {
  const result = plan({ asOf: '2026-12-01T10:00:00Z' });
  assert.equal(result.execution.enabled, false);
  assert.ok(!JSON.stringify(result).includes('12345678'));
});
