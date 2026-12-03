import { DateTime } from 'luxon';
import { musicianPaymentNotice, mondayAfterGig } from '../utils/musicianPaymentTerms.js';

const clean = value => String(value || '').trim();
const lower = value => clean(value).toLowerCase();
import { isPayeMusician } from '../utils/musicianPayrollClassification.js';
export { isPayeMusician };

export const musicianPaymentRules = Object.freeze({ provider: 'starling', schedule: 'monday', waitForClientPayment: true, cancelledGigsExcluded: true, timezone: 'Europe/London', payeMusicianName: 'Ewan McIntosh' });

const dateISO = value => {
  const text = value instanceof Date ? value.toISOString().slice(0, 10) : clean(value).slice(0, 10);
  const parsed = DateTime.fromISO(text, { zone: 'Europe/London' });
  return /^\d{4}-\d{2}-\d{2}$/.test(text) && parsed.isValid && parsed.toISODate() === text ? text : '';
};
const pence = value => {
  if (value === undefined || value === null || value === '') return 0;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 && Math.abs(n * 100 - Math.round(n * 100)) < 0.000001 && Number.isSafeInteger(Math.round(n * 100)) ? Math.round(n * 100) : null;
};
const roster = row => row.assignedMusicians?.length ? row.assignedMusicians : row.bookingDetails?.assignedMusicians || [];
const cancelled = row => row.cancelled === true || Boolean(row.cancelledAt || row.cancellation?.cancelledAt) || [row.status, row.bookingStatus].some(s => ['cancelled', 'canceled'].includes(lower(s)));
export const isCancelledPaymentGig = cancelled;
const confirmed = member => ['accepted', 'confirmed', 'completed'].includes(lower(member.status)) && (!member.withdrawnAt || new Date(member.acceptedAt || member.respondedAt || 0) > new Date(member.withdrawnAt));
const clientPaid = row => row.balancePaid === true || row.balancePaymentReceived === true || row.invoicePaid === true || row.payments?.balancePaymentReceived === true || row.payments?.invoicePaid === true;

export function buildMusicianPaymentPlan({ bookings = [], musicians = [], duplicateRefs = [], asOf = new Date(), activationDate = '' } = {}) {
  const now = DateTime.fromJSDate(new Date(asOf), { zone: 'Europe/London' });
  if (!now.isValid) throw new Error('Invalid plan date');
  const today = now.toISODate();
  const start = dateISO(activationDate);
  const ids = new Map(), emails = new Map();
  for (const m of musicians) {
    if (m.mergedIntoMusicianId) continue;
    for (const id of [m._id, m.musicianId, ...(m.mergedProfileIds || [])].filter(Boolean)) ids.set(String(id), m);
    for (const email of [m.email, ...(m.mergedProfileEmails || [])].map(lower).filter(Boolean)) emails.set(email, [...(emails.get(email) || []), m]);
  }
  const refs = new Map();
  for (const b of bookings) { const ref = lower(b.bookingRef); if (ref) refs.set(ref, (refs.get(ref) || 0) + 1); }
  const duplicates = new Set([...duplicateRefs.map(lower), ...[...refs].filter(([, count]) => count > 1).map(([ref]) => ref)]);
  const payments = [], payroll = new Map();
  for (const booking of bookings) {
    const eventDate = dateISO(booking.eventDateISO);
    const bookingRef = clean(booking.bookingRef) || String(booking._id);
    const paymentNotice = musicianPaymentNotice(booking, new Date(asOf));
    const due = eventDate ? DateTime.fromISO(paymentNotice.plannedMonday || mondayAfterGig(eventDate), { zone: 'Europe/London' }).set({ hour: 6 }) : null;
    const groups = new Map();
    for (const [index, member] of roster(booking).entries()) {
      // Declined/replaced historical candidates never create payment obligations.
      if (['declined', 'unavailable', 'withdrawn', 'replaced', 'cancelled', 'unfilled', 'offered', 'proposed', 'provisional', 'posted_to_job_board', 'deputies_exhausted'].includes(lower(member.status))) continue;
      const emailMatches = emails.get(lower(member.email)) || [];
      const musician = ids.get(String(member.musicianId || '')) || (emailMatches.length === 1 ? emailMatches[0] : null);
      const musicianId = musician ? String(musician._id) : clean(member.musicianId);
      const key = musicianId || `unresolved-${index}`;
      if (!groups.has(key)) groups.set(key, { musician, musicianId, members: [] });
      groups.get(key).members.push(member);
    }
    for (const group of groups.values()) {
      const { musician, musicianId, members } = group;
      const paye = isPayeMusician(musician) || members.some(isPayeMusician);
      const reasons = [], slots = new Set();
      let amountPence = 0, expensesPence = 0;
      const name = [musician?.firstName, musician?.lastName].filter(Boolean).join(' ') || members[0].name || [members[0].firstName, members[0].lastName].filter(Boolean).join(' ') || 'Unresolved musician';
      if (!musician || !musicianId) reasons.push('Musician identity needs checking');
      if (musician?.privateTestProfile || musician?.profileDeletedAt) reasons.push('Test or deleted musician — excluded from payments');
      if (!eventDate) reasons.push('Missing or invalid event date');
      if (duplicates.has(lower(booking.bookingRef))) reasons.push('Duplicate booking reference — reconcile before payment');
      if ([booking.status, booking.bookingStatus].some(s => ['enquiry', 'provisional', 'declined'].includes(lower(s)))) reasons.push('Booking is not confirmed');
      if (!members.every(confirmed)) reasons.push('Allocation is not confirmed');
      for (const member of members) {
        const slot = clean(member.roleSlotId) || lower(member.role || member.instrument);
        if (!slot || slots.has(slot)) reasons.push('Allocation roles need checking');
        slots.add(slot);
        const fee = pence(member.fee), travel = pence(member.travelFee), total = pence(member.totalFee);
        if ([fee, travel, total].includes(null) || (total > 0 && total < fee + travel) || (total || fee + travel) <= 0) reasons.push('Agreed fee is missing or inconsistent');
        else { amountPence += total || fee + travel; expensesPence += travel; }
        if (lower(member.currency || 'GBP') !== 'gbp') reasons.push('Only GBP payments are supported');
      }
      if (!Number.isSafeInteger(amountPence) || !Number.isSafeInteger(expensesPence)) reasons.push('Agreed fee exceeds supported limits');
      const blockedSource = [...new Set(reasons)];
      const paymentIds = new Set([musicianId, ...(musician?.mergedProfileIds || []).map(String)]);
      const recordedAmount = (booking.payments?.bandPayments || []).filter(p => paymentIds.has(String(p.musicianId))).reduce((sum, p) => sum + (pence(p.amount) || 0), 0);
      const paid = booking.payments?.bandPaymentsSent === true || members.every(m => lower(m.paymentStatus) === 'paid') || recordedAmount >= amountPence && amountPence > 0;
      const isCancelled = cancelled(booking);
      let state;
      if (isCancelled) state = 'cancelled';
      else if (paye) state = blockedSource.length ? 'paye_review' : 'paye';
      else if (paid) state = 'already_paid';
      else {
        if (recordedAmount > 0 || members.some(m => lower(m.paymentStatus) === 'paid')) reasons.push('Partial musician payment is recorded — reconcile the remaining fee before exporting');
        if (members.some(m => lower(m.paymentStatus) === 'held')) reasons.push('Payment is manually held');
        if (members.some(m => m.deputyJobId)) reasons.push('Linked deputy job — reconcile its existing payout before moving payment');
        const bank = musician?.bank_account || {};
        if (!/^\d{6}$/.test(bank.sort_code || '') || !/^\d{8}$/.test(bank.account_number || '') || !clean(bank.account_name)) reasons.push('Bank details are incomplete');
        if (!start) reasons.push('Payment activation date has not been set');
        else if (eventDate && eventDate < start) reasons.push('Historic gig — explicit reconciliation required');
        state = reasons.length ? 'needs_review' : !paymentNotice.fundsReceived ? 'awaiting_funds' : now < due || eventDate >= today || now.weekday !== 1 ? 'scheduled' : 'due';
      }
      const entry = { key: `${booking._id}:${musicianId || 'unresolved'}`, bookingId: String(booking._id), bookingRef, musicianId, name, eventDate, dueDate: due?.toISODate() || '', releaseAt: due?.toISO() || '', roles: members.map(m => m.role || m.instrument || 'Unspecified role'), amountPence, expensesPence, feePence: amountPence - expensesPence, clientPaid: paymentNotice.fundsReceived, paymentNotice, treatment: paye ? 'PAYE' : 'Contractor', state, reasons: [...new Set(reasons)] };
      payments.push(entry);
      if (paye && !isCancelled && eventDate) {
        const month = eventDate.slice(0, 7);
        if (!payroll.has(month)) payroll.set(month, { month, name: 'Ewan McIntosh', earnedFeePence: 0, earnedExpensesPence: 0, forecastFeePence: 0, needsReview: 0, gigs: 0 });
        const summary = payroll.get(month);
        if (blockedSource.length) summary.needsReview++;
        else if (eventDate < today) { summary.earnedFeePence += entry.feePence; summary.earnedExpensesPence += expensesPence; summary.gigs++; }
        else summary.forecastFeePence += entry.feePence;
      }
    }
  }
  return { asOf: now.toISO(), rules: musicianPaymentRules, payments: payments.sort((a, b) => a.eventDate.localeCompare(b.eventDate) || a.name.localeCompare(b.name)), payroll: [...payroll.values()].sort((a, b) => a.month.localeCompare(b.month)), execution: { enabled: false, reason: 'Starling batches require upload and approval in your bank. Downloading a file does not pay anyone.', activationDate: start } };
}
