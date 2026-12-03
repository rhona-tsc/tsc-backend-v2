import { DateTime } from 'luxon';
import { confirmedRoster } from '../utils/performanceRoster.js';
import { isCancelledPaymentGig } from './musicianPaymentPlanService.js';

const clean = value => String(value || '').trim();
export const balancePaid = row => [row.balancePaid, row.balancePaymentReceived, row.invoicePaid, row.payments?.balancePaymentReceived, row.payments?.invoicePaid].some(value => value === true) || row.balanceStatus === 'paid';
const iso = value => /^\d{4}-\d{2}-\d{2}$/.test(clean(value)) && DateTime.fromISO(value).isValid ? value : '';
export const paymentTermsRoster = booking => {
  const members = confirmedRoster(booking);
  const raw = booking.assignedMusicians?.length ? booking.assignedMusicians : booking.bookingDetails?.assignedMusicians || [];
  const expected = booking.lineupSlots?.filter(slot => !slot.excluded).length || Number(booking.bandSize || 0);
  const unresolved = raw.some(m => ['unfilled', 'selected', 'offered', 'provisional', 'proposed', 'deputies_exhausted', 'posted_to_job_board'].includes(clean(m.status).toLowerCase()));
  const ids = [...new Set(members.map(m => clean(m.musicianId)).filter(Boolean))].sort();
  return { members, ids, complete: expected > 0 && (booking.bandSize > 0 ? ids.length >= booking.bandSize : members.length >= expected) && !unresolved && members.every(m => clean(m.musicianId)) };
};

export function paymentTermsDecision(proposal, booking) {
  if (!booking || isCancelledPaymentGig(booking)) return { state: 'cancelled', canAccept: false };
  if (proposal.active === false) return { state: 'superseded', canAccept: false };
  if (balancePaid(booking)) return { state: 'paid', canAccept: false };
  if ([booking.status, booking.bookingStatus].some(s => ['enquiry', 'provisional', 'declined'].includes(clean(s).toLowerCase()))) return { state: 'changed', canAccept: false };
  const roster = paymentTermsRoster(booking);
  if (!roster.complete || roster.ids.join(',') !== [...proposal.participantIds].sort().join(',') || clean(booking.invoiceDueDateISO) !== proposal.originalDueDate || booking.eventDateISO !== proposal.eventDate) return { state: 'changed', canAccept: false };
  const votes = roster.ids.map(id => proposal.votes?.[id]?.decision || 'pending');
  if (votes.includes('decline')) return { state: 'declined', canAccept: false, acceptedCount: votes.filter(v => v === 'accept').length, total: votes.length };
  const acceptedCount = votes.filter(v => v === 'accept').length;
  return { state: acceptedCount === votes.length ? 'unanimous' : 'pending', canAccept: acceptedCount === votes.length, acceptedCount, total: votes.length };
}

export function paymentTermsClientDraft(proposal, decision) {
  if (decision.state === 'declined') return `Thank you for your message. Unfortunately, the band is not in a position to accept the proposed payment extension to ${proposal.proposedPaymentDate}. We would kindly ask you to adhere to the payment terms in your contract, including the agreed payment due date of ${proposal.originalDueDate}. Please let us know once payment has been made.\n\nWarmest wishes,\nRhona`;
  if (decision.canAccept) return `Thank you for your message. All members of the band have agreed to your proposed payment date of ${proposal.proposedPaymentDate} for booking ${proposal.bookingRef}. We can therefore agree to that payment date. All other booking terms remain unchanged.\n\nWarmest wishes,\nRhona`;
  return '';
}

export function nextBandBalanceUpdate(booking, last = null, asOf = new Date()) {
  const now = DateTime.fromJSDate(new Date(asOf), { zone: 'Europe/London' });
  const today = now.toISODate(), eventDate = iso(booking.eventDateISO), dueDate = iso(booking.invoiceDueDateISO);
  if (!eventDate || isCancelledPaymentGig(booking)) return null;
  const ref = clean(booking.bookingRef) || String(booking._id);
  if (balancePaid(booking)) {
    return last?.wasOverdue && last.kind !== 'paid' ? { kind: 'paid', day: today, dueDate, subject: `Balance paid — booking ${ref}`, body: `The client’s balance for booking ${ref} has now been paid. Thank you for your patience. Your confirmed performance and agreed musician-payment arrangements remain unchanged.` } : null;
  }
  if (!dueDate || dueDate >= today || eventDate < today || ['enquiry', 'provisional', 'declined'].includes(clean(booking.bookingStatus || booking.status).toLowerCase())) return null;
  const previous = last?.sentAt ? DateTime.fromJSDate(new Date(last.sentAt), { zone: 'Europe/London' }) : null;
  const first = !last?.wasOverdue || last.dueDate !== dueDate || last.kind === 'paid';
  if (!first && previous?.toISODate() === today) return null;
  const daysToGig = DateTime.fromISO(eventDate, { zone: 'Europe/London' }).diff(now.startOf('day'), 'days').days;
  if (!first && daysToGig > 7 && now.diff(previous, 'days').days < 7) return null;
  return { kind: first ? 'overdue' : daysToGig <= 7 ? 'daily' : 'weekly', day: today, dueDate, subject: `Client balance ${first ? 'overdue' : 'update'} — booking ${ref}`, body: `The client’s balance for booking ${ref} ${first ? 'is now overdue' : 'remains outstanding'}. TSC is handling payment recovery directly. Client non-payment will not change your agreed musician-payment arrangements.\n\nWe will update you weekly, daily in the final seven days before the gig, and when the balance is paid. Please continue with the confirmed gig arrangements unless TSC advises you otherwise. Any proposed change to the client’s payment terms requires agreement from every band member.` };
}
