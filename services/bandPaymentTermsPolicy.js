import { DateTime } from 'luxon';
import { confirmedRoster } from '../utils/performanceRoster.js';
import { isCancelledPaymentGig } from './musicianPaymentPlanService.js';
import { musicianPaymentNotice, performanceFundsReceived } from '../utils/musicianPaymentTerms.js';
import { isEncoreBooking } from '../utils/encoreSettlement.js';
import { isPayeMusician } from '../utils/musicianPayrollClassification.js';
import { paymentExpectationSentence, readablePaymentDate } from '../utils/bookingPaymentExpectation.js';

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
  const name = clean(booking.clientFirstNames || booking.bookerName).replace(/[\r\n]+/g, ' ');
  const event = `${name ? `${name}’s event` : 'your event'} on ${readablePaymentDate(eventDate)}`;
  const notice = musicianPaymentNotice(booking, asOf);
  const expectation = paymentExpectationSentence(booking.paymentExpectation, today);
  const payer = clean(booking.agent) && !/^direct(?: booking)?$/i.test(clean(booking.agent)) ? 'the booking agent' : 'the client';
  const run = notice.plannedMonday ? `Monday ${readablePaymentDate(notice.plannedMonday)}` : '';
  const message = (kind, subject, paragraphs) => ({
    kind, day: today, dueDate, subject: `${subject} for ${event}`, body: paragraphs.filter(Boolean).join('\n\n'),
  });
  if (performanceFundsReceived(booking)) return last && last.kind !== 'paid' ? message('paid', 'Payment received', [
    `The payment for ${event} has reached TSC.`,
    notice.timing.startsWith('Planned Monday') && run ? `Your planned payment run is ${run}, in line with your agreed terms.` : '',
  ]) : null;
  if (['enquiry', 'provisional', 'declined'].includes(clean(booking.bookingStatus || booking.status).toLowerCase())) return null;
  if (!last && eventDate >= today && (isEncoreBooking(booking) || dueDate > eventDate)) return message('arrangement', 'Payment timing', [
    `A quick note about payment for ${event}. We expect payment from ${payer} after the performance.`,
    expectation || (dueDate ? `The invoice is due on ${readablePaymentDate(dueDate)}.` : ''),
    'We’ll let you know when the money arrives. You can find the payment details on your musician event sheet.',
    'We include completed gigs in the next Monday run after the money reaches TSC, in line with your agreed terms.',
  ]);
  if (!dueDate || dueDate >= today) return null;
  const previous = last?.sentAt ? DateTime.fromJSDate(new Date(last.sentAt), { zone: 'Europe/London' }) : null;
  const first = !last?.wasOverdue || last.dueDate !== dueDate || ['paid', 'arrangement'].includes(last.kind);
  if (!first && previous?.toISODate() === today) return null;
  const daysToGig = DateTime.fromISO(eventDate, { zone: 'Europe/London' }).diff(now.startOf('day'), 'days').days;
  if (!first && (daysToGig > 7 || daysToGig < 0) && now.diff(previous, 'days').days < 7) return null;
  return message(first ? 'overdue' : daysToGig >= 0 && daysToGig <= 7 ? 'daily' : 'weekly', 'Payment update', [
    `A quick update on ${event}. The invoice was due on ${readablePaymentDate(dueDate)}. We’re still waiting for payment, and I’m following up with ${payer}.`,
    expectation,
    'I’ll let you know when the money reaches us.',
    run ? `If it arrives in time, we expect to include your fee in the ${run} run, in line with your agreed terms.` : '',
    'If a later payment is agreed with the band, we’ll let you know which Monday run to expect.',
    eventDate >= today && dueDate <= eventDate ? 'If the client or agent asks to move the payment date to after the performance, I’ll share the proposed date with the band so everyone can have their say before we respond.' : '',
  ]);
}

export function bandNoticeForRecipient(message, person) {
  if (!message || !isPayeMusician(person)) return message;
  const paragraphs = message.body.split('\n\n').filter(paragraph => !/in line with your agreed terms|which Monday run to expect/.test(paragraph));
  return { ...message, body: [...paragraphs, 'Your earnings for this booking are handled through PAYE payroll, so the Monday contractor payment run does not apply to you.'].join('\n\n') };
}
