import { DateTime } from 'luxon';
import { isEncoreBooking } from './encoreSettlement.js';
import { isPayeMusician } from './musicianPayrollClassification.js';
import { confirmedRoster } from './performanceRoster.js';
import { readPaymentExpectation } from './bookingPaymentExpectation.js';
export const MUSICIAN_PAYMENT_PROVIDER = 'starling';
export const MONDAY_PAYMENT_TERMS_VERSION = 'monday-receipts-v1';
export const MONDAY_PAYMENT_TERMS = 'Your agreed performance fee and approved expenses are included in TSC’s Monday payment run for completed gigs from the previous Monday to Sunday, provided the performance funds have been received by TSC. If the client or booking agent pays after the performance, payment is included in the next Monday run once those funds have been received. Any separately agreed payment date remains subject to the agreement recorded for this booking. Cancelled performances are excluded from the normal performance-fee run and their existing cancellation terms are dealt with separately. These terms only replace an existing musician agreement where you have expressly agreed the change.';
export const localISO = value => {
  if (!value) return '';
  const parsed = value instanceof Date ? DateTime.fromJSDate(value, { zone: 'Europe/London' }) : DateTime.fromISO(String(value), { zone: 'Europe/London' });
  return parsed.isValid ? parsed.toISODate() : '';
};
export const mondayOnOrAfter = iso => {
  const date = DateTime.fromISO(iso || '', { zone: 'Europe/London' });
  return date.isValid ? date.plus({ days: (8 - date.weekday) % 7 }).toISODate() : '';
};
export const mondayAfterGig = iso => {
  const date = DateTime.fromISO(iso || '', { zone: 'Europe/London' });
  return date.isValid ? date.plus({ days: 8 - date.weekday }).toISODate() : '';
};
export const performanceFundsReceived = row => {
  if (row.payments?.performanceFundsReceived === true) return true;
  if (row.payments?.performanceFundsReceived === false && row.payments?.performanceFundsReceiptReference) return false;
  if (isEncoreBooking(row)) return false;
  return [row.balancePaid, row.balancePaymentReceived, row.invoicePaid, row.payments?.balancePaymentReceived, row.payments?.invoicePaid].some(v => v === true) || row.balanceStatus === 'paid';
};
export function musicianPaymentNotice(row, asOf = new Date()) {
  const eventDate = localISO(row.eventDateISO || row.eventDate || row.date);
  const received = performanceFundsReceived(row);
  const receivedDate = localISO(row.payments?.performanceFundsReceivedAt || row.payments?.paidAt);
  const agreed = row.musicianPaymentAgreement;
  const roster = confirmedRoster(row);
  const ids = [...new Set(roster.filter(m => !isPayeMusician(m)).map(m => String(m.musicianId)))].sort();
  const complete = !row.bandSize || new Set(roster.map(m => String(m.musicianId))).size >= Number(row.bandSize);
  const agreementCurrent = complete && agreed?.version === MONDAY_PAYMENT_TERMS_VERSION && agreed.participantIds?.length && [...agreed.participantIds].sort().join(',') === ids.join(',') && agreed.eventDate === eventDate;
  const contractors = roster.filter(m => !isPayeMusician(m));
  const allPaid = row.payments?.bandPaymentsSent === true || contractors.length > 0 && contractors.every(member => {
    if (member.paymentStatus === 'paid') return true;
    const samePerson = contractors.filter(m => String(m.musicianId) === String(member.musicianId));
    const owed = samePerson.reduce((sum, m) => sum + Number(m.totalFee || Number(m.fee || 0) + Number(m.travelFee || 0)), 0);
    const paid = (row.payments?.bandPayments || []).filter(p => String(p.musicianId) === String(member.musicianId) && p.status !== 'failed').reduce((sum, p) => sum + Number(p.amount || 0), 0);
    return owed > 0 && paid >= owed;
  });
  const historical = eventDate && eventDate < '2026-11-30' && !agreementCurrent;
  const expectation = readPaymentExpectation(row.paymentExpectation);
  const paymentExpectation = expectation && { source: expectation.source, from: expectation.from, by: expectation.by };
  const expectedFundsDate = localISO(paymentExpectation?.by || row.agreedClientPaymentDateISO || row.invoiceDueDateISO);
  const firstMonday = mondayAfterGig(eventDate), today = localISO(asOf);
  // Before funds arrive, show the Monday after the expected receipt date.
  // Once received, the actual receipt determines the next available run.
  const readinessDate = received ? receivedDate : mondayAfterGig(expectedFundsDate);
  const planned = firstMonday ? mondayOnOrAfter([firstMonday, readinessDate || firstMonday, today > firstMonday ? today : firstMonday].sort().at(-1)) : '';
  const agencyAfterEvent = isEncoreBooking(row) || (expectedFundsDate && eventDate && expectedFundsDate > eventDate);
  return { version: MONDAY_PAYMENT_TERMS_VERSION, provider: MUSICIAN_PAYMENT_PROVIDER, terms: MONDAY_PAYMENT_TERMS,
    agreementStatus: agreementCurrent ? 'agreed' : 'agreement_required', fundsReceived: received, expectedFundsDate, plannedMonday: planned, paymentExpectation,
    arrangement: agencyAfterEvent ? 'Agency settlement after the performance' : 'Client payment received by TSC before the payment run',
    fundsStatus: received ? 'Performance funds received by TSC' : 'Performance funds not yet confirmed as received by TSC',
    timing: allPaid ? 'Contractor payments are recorded as sent for this booking. PAYE payroll remains separate.' : historical ? 'Historical booking: refer to your existing musician agreement and recorded payments. This new Monday schedule does not automatically change earlier agreements.' : received ? `Planned Monday payment run: ${planned || 'date to confirm'}. Bank approval is required before payment is sent.` : `Waiting for performance funds. ${expectedFundsDate ? `Expected receipt date: ${expectedFundsDate}. ` : ''}The next Monday payment run after receipt is provisional until the funds arrive.`,
    agreementNote: agreementCurrent ? 'The current confirmed band has agreed these musician payment terms.' : 'This is the proposed Monday payment arrangement. It does not replace different existing musician terms without agreement. Please ask TSC to confirm any difference before performing.',
    clientExtension: row.agreedClientPaymentDateISO ? `The band-approved client payment date recorded for this booking is ${row.agreedClientPaymentDateISO}.` : '' };
}
