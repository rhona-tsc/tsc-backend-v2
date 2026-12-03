import { DateTime } from 'luxon';

const clean = value => String(value || '').trim();
const lower = value => clean(value).toLowerCase();
const PAYE_IDS = new Set(['6a05f1a00358e40a87adb33d']);
const PAYE_EMAILS = new Set(['ewanneilmcintosh@gmail.com']);

// Rhona's payment instruction, 3 December 2026. PAYE is a monthly earnings
// tally only; this classification must also guard the older Stripe job runner.
export const isPayeMusician = musician => Boolean(musician &&
  [musician._id, musician.musicianId, ...(musician.mergedProfileIds || [])].some(id => PAYE_IDS.has(String(id || ''))) || musician &&
  [musician.email, ...(musician.mergedProfileEmails || [])].some(email => PAYE_EMAILS.has(lower(email))));

export const musicianPaymentRules = Object.freeze({ delayDays: 5, waitForClientPayment: false, cancelledGigsExcluded: true, timezone: 'Europe/London', payeMusicianName: 'Ewan McIntosh' });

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
const cancelled = row => row.cancelled === true || Boolean(row.cancelledAt) || [row.status, row.bookingStatus].some(s => ['cancelled', 'canceled'].includes(lower(s)));
export const isCancelledPaymentGig = cancelled;
const confirmed = member => ['accepted', 'confirmed', 'completed'].includes(lower(member.status)) && (!member.withdrawnAt || new Date(member.acceptedAt || member.respondedAt || 0) > new Date(member.withdrawnAt));
const clientPaid = row => row.payments?.balancePaymentReceived === true || row.payments?.invoicePaid === true;

export const unpaidBalanceNotice = bookingRef => ({
  subject: `Pre-gig update — booking ${bookingRef}`,
  body: `The client’s balance for booking ${bookingRef} is still outstanding. TSC is handling recovery of the payment. This does not change your agreed fee or payment arrangements. Please continue to follow the confirmed gig arrangements unless TSC tells you otherwise. We will let you know promptly if the booking is cancelled or the arrangements change.`,
});

export function buildMusicianPaymentPlan({ bookings = [], musicians = [], duplicateRefs = [], asOf = new Date(), activationDate = '', warningHours = 48 } = {}) {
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
  const payments = [], payroll = new Map(), notices = [];
  for (const booking of bookings) {
    const eventDate = dateISO(booking.eventDateISO);
    const bookingRef = clean(booking.bookingRef) || String(booking._id);
    const due = eventDate ? DateTime.fromISO(eventDate, { zone: 'Europe/London' }).plus({ days: 5 }).set({ hour: 6 }) : null;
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
      const paid = booking.payments?.bandPaymentsSent === true || members.some(m => lower(m.paymentStatus) === 'paid') || (booking.payments?.bandPayments || []).some(p => String(p.musicianId) === musicianId && Number(p.amount) > 0);
      const isCancelled = cancelled(booking);
      let state;
      if (isCancelled) state = 'cancelled';
      else if (paye) state = blockedSource.length ? 'paye_review' : 'paye';
      else if (paid) state = 'already_paid';
      else {
        if (members.some(m => lower(m.paymentStatus) === 'held')) reasons.push('Payment is manually held');
        if (members.some(m => m.deputyJobId)) reasons.push('Linked deputy job — reconcile its existing payout before moving payment');
        const bank = musician?.bank_account || {};
        if (!/^\d{6}$/.test(bank.sort_code || '') || !/^\d{8}$/.test(bank.account_number || '') || !clean(bank.account_name)) reasons.push('Bank details are incomplete');
        if (!start) reasons.push('Payment activation date has not been set');
        else if (eventDate && eventDate < start) reasons.push('Historic gig — explicit reconciliation required');
        state = reasons.length ? 'needs_review' : now < due ? 'scheduled' : 'due';
      }
      const entry = { key: `${booking._id}:${musicianId || 'unresolved'}`, bookingId: String(booking._id), bookingRef, musicianId, name, eventDate, dueDate: due?.toISODate() || '', releaseAt: due?.toISO() || '', roles: members.map(m => m.role || m.instrument || 'Unspecified role'), amountPence, expensesPence, feePence: amountPence - expensesPence, clientPaid: clientPaid(booking), treatment: paye ? 'PAYE' : 'Contractor', state, reasons: [...new Set(reasons)] };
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
    if (eventDate && eventDate >= today && !cancelled(booking) && !clientPaid(booking) && !duplicates.has(lower(booking.bookingRef)) && ![booking.status, booking.bookingStatus].some(s => ['enquiry', 'provisional', 'declined'].includes(lower(s)))) {
      const recipients = [...groups.values()].filter(g => g.members.some(confirmed)).map(g => ({ musicianId: g.musicianId, name: [g.musician?.firstName, g.musician?.lastName].filter(Boolean).join(' ') || g.members[0].name || 'Musician' }));
      if (recipients.length) notices.push({ bookingId: String(booking._id), bookingRef, eventDate, plannedAt: DateTime.fromISO(eventDate, { zone: 'Europe/London' }).minus({ hours: warningHours }).toISO(), recipients, ...unpaidBalanceNotice(bookingRef) });
    }
  }
  return { asOf: now.toISO(), rules: musicianPaymentRules, payments: payments.sort((a, b) => a.eventDate.localeCompare(b.eventDate) || a.name.localeCompare(b.name)), payroll: [...payroll.values()].sort((a, b) => a.month.localeCompare(b.month)), notices, execution: { enabled: false, reason: 'Telleroo account connection and sandbox verification are required before payments can start.', activationDate: start, warningHours, noticesEnabled: false } };
}
