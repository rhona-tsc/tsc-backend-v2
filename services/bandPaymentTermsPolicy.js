import { DateTime } from 'luxon';
import { confirmedRoster } from '../utils/performanceRoster.js';
import { isCancelledPaymentGig } from './musicianPaymentPlanService.js';
import { musicianPaymentNotice, performanceFundsReceived } from '../utils/musicianPaymentTerms.js';
import { isEncoreBooking } from '../utils/encoreSettlement.js';
import { isPayeMusician } from '../utils/musicianPayrollClassification.js';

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
  if (proposal.kind !== 'musician_payment_terms' && performanceFundsReceived(booking)) return { state: 'paid', canAccept: false };
  if ([booking.status, booking.bookingStatus].some(s => ['enquiry', 'provisional', 'declined'].includes(clean(s).toLowerCase()))) return { state: 'changed', canAccept: false };
  const roster = paymentTermsRoster(booking);
  if (proposal.kind === 'musician_payment_terms') roster.ids = roster.ids.filter(id => !isPayeMusician({ musicianId: id }));
  const applied = proposal.kind === 'musician_payment_terms' ? booking.musicianPaymentAgreement : booking.clientPaymentAgreement;
  if (applied?.proposalId === String(proposal._id) && roster.complete && roster.ids.join(',') === [...proposal.participantIds].sort().join(',') && booking.eventDateISO === proposal.eventDate) return { state: 'agreed', canAccept: false };
  if (!roster.complete || roster.ids.join(',') !== [...proposal.participantIds].sort().join(',') || clean(booking.invoiceDueDateISO) !== proposal.originalDueDate || booking.eventDateISO !== proposal.eventDate) return { state: 'changed', canAccept: false };
  const votes = roster.ids.map(id => proposal.votes?.[id]?.decision || 'pending');
  if (votes.includes('decline')) return { state: 'declined', canAccept: false, acceptedCount: votes.filter(v => v === 'accept').length, total: votes.length };
  const acceptedCount = votes.filter(v => v === 'accept').length;
  return { state: acceptedCount === votes.length ? 'unanimous' : 'pending', canAccept: acceptedCount === votes.length, acceptedCount, total: votes.length };
}

export function paymentTermsClientDraft(proposal, decision) {
  if (proposal.kind === 'musician_payment_terms') return '';
  if (decision.state === 'declined') return `Thank you for your message. Unfortunately, the band is not in a position to accept the proposed payment extension to ${proposal.proposedPaymentDate}. We would kindly ask you to adhere to the payment terms in your contract, including the agreed payment due date of ${proposal.originalDueDate}. Please let us know once payment has been made.\n\nWarmest wishes,\nRhona`;
  if (decision.canAccept) return `Thank you for your message. All members of the band have agreed to your proposed payment date of ${proposal.proposedPaymentDate} for booking ${proposal.bookingRef}. We can therefore agree to that payment date. All other booking terms remain unchanged.\n\nWarmest wishes,\nRhona`;
  return '';
}

export function nextBandBalanceUpdate(booking, last = null, asOf = new Date()) {
  const now = DateTime.fromJSDate(new Date(asOf), { zone: 'Europe/London' });
  const today = now.toISODate(), eventDate = iso(booking.eventDateISO), dueDate = iso(booking.invoiceDueDateISO);
  if (!eventDate || isCancelledPaymentGig(booking)) return null;
  const ref = clean(booking.bookingRef) || String(booking._id), notice = musicianPaymentNotice(booking, asOf);
  if (performanceFundsReceived(booking)) return last && last.kind !== 'paid' ? { kind: 'paid', day: today, dueDate, subject: `Performance funds received — booking ${ref}`, body: `Performance funds for booking ${ref} have now reached TSC. ${notice.timing} Your agreed fee and any existing binding payment terms remain in place.` } : null;
  if (['enquiry', 'provisional', 'declined'].includes(clean(booking.bookingStatus || booking.status).toLowerCase())) return null;
  if (!last && eventDate >= today && (isEncoreBooking(booking) || dueDate > eventDate)) return { kind: 'arrangement', day: today, dueDate, subject: `Payment arrangement — booking ${ref}`, body: `This booking’s agency settlement is expected after the performance. ${notice.timing}\n\n${notice.terms}\n\n${notice.agreementNote}\n\nPlease review the Payment section of your musician event sheet and contact TSC before performing if your existing agreement specifies different terms.` };
  if (!dueDate || dueDate >= today) return null;
  const previous = last?.sentAt ? DateTime.fromJSDate(new Date(last.sentAt), { zone: 'Europe/London' }) : null;
  const first = !last?.wasOverdue || last.dueDate !== dueDate || ['paid', 'arrangement'].includes(last.kind);
  if (!first && previous?.toISODate() === today) return null;
  const daysToGig = DateTime.fromISO(eventDate, { zone: 'Europe/London' }).diff(now.startOf('day'), 'days').days;
  if (!first && (daysToGig > 7 || daysToGig < 0) && now.diff(previous, 'days').days < 7) return null;
  return { kind: first ? 'overdue' : daysToGig >= 0 && daysToGig <= 7 ? 'daily' : 'weekly', day: today, dueDate, subject: `Performance funds ${first ? 'overdue' : 'update'} — booking ${ref}`, body: `Performance funds for booking ${ref} ${first ? 'are now overdue' : 'remain outstanding'}. TSC is following up with the client or agent. ${notice.timing}\n\nYour existing agreed payment terms remain binding. The proposed Monday-after-receipt arrangement only replaces different musician terms where you have agreed it.\n\nWe will update you weekly, daily in the final seven days before the gig, and when funds reach TSC. Any proposed change to the client’s payment terms requires agreement from every band member.` };
}

export function bandNoticeForRecipient(message, person) {
  if (!message || !isPayeMusician(person)) return message;
  return { ...message, body: `This is a band payment-status update. Your own earnings continue through PAYE payroll; the contractor Monday-after-receipt schedule does not apply to you.\n\n${message.kind === 'paid' ? 'The performance funds have now reached TSC.' : message.kind === 'arrangement' ? 'This booking’s agency settlement is expected after the performance. Contractor musicians are being informed of the proposed Monday-after-receipt arrangement; different existing terms require their express agreement.' : 'Performance funds for this booking remain outstanding and TSC is following up with the client or agent.'}` };
}
