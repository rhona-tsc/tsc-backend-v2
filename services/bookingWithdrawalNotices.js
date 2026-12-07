import mongoose from 'mongoose';
import { createHash } from 'node:crypto';
import {canonicalRoleSlot} from '../utils/urgentAllocationPolicy.js';
import sendEmail from '../utils/sendEmail.js';
import { escapeEmailHtml } from '../utils/tscEmailBranding.js';

export async function queueBookingWithdrawalNotice({ board, assignment, now = new Date(), outbox = mongoose.connection.collection('bookingwithdrawalnotices') }) {
  const cycle = assignment.acceptedAt || assignment.offerRequestId || assignment.taggedAt || 'manual';
  const key = `${board._id}:${canonicalRoleSlot(assignment.roleSlotId)}:${assignment.musicianId}:${cycle}`;
  const text = [
    `${assignment.name || 'An allocated musician'} has withdrawn from a confirmed booking.`,
    `Booking: ${board.bookingRef}`, `Act: ${board.actTscName || board.actName || ''}`,
    `Date: ${board.eventDateISO}`, `Venue: ${board.address || board.venue || 'Not recorded'}`,
    `Role: ${assignment.role || assignment.instrument}`, `Fee: GBP ${assignment.totalFee || assignment.fee || 'not recorded'}`,
    `Withdrawn: ${now.toLocaleString('en-GB', { timeZone: 'Europe/London' })} UK time`,
    board.allocation?.managerApprovalRequired ? 'Client approval is required. Replacement offers remain on hold.' : 'The replacement search will follow the act deputy process; its progress is shown on the booking board.',
    'https://admin.thesupremecollective.co.uk/booking-board', 'TSC Assistant',
  ].join('\n');
  await outbox.updateOne({ _id: key }, { $setOnInsert: { boardId: board._id, bookingRef: board.bookingRef,
    to: process.env.ALLOCATION_FAILURE_EMAIL || process.env.ADMIN_EMAIL || 'rhona@thesupremecollective.co.uk',
    subject: `Musician cancelled: ${assignment.role || assignment.instrument} — ${board.eventDateISO} — ${board.bookingRef}`,
    text, status: 'pending', sendAfter: now, createdAt: now, attempts: 0 } }, { upsert: true });
  return key;
}

export async function deliverBookingWithdrawalNotices({ now = new Date(), outbox = mongoose.connection.collection('bookingwithdrawalnotices'), send = sendEmail } = {}) {
  await outbox.updateMany({ status: 'sending', claimedAt: { $lt: new Date(+now - 15 * 60000) } },
    { $set: { status: 'uncertain', reason: 'Interrupted send: reconcile Sent before retrying' } });
  const results = [];
  for (let n = 0; n < 20; n++) {
    const row = await outbox.findOneAndUpdate({ status: 'pending', sendAfter: { $lte: now } },
      { $set: { status: 'sending', claimedAt: now }, $inc: { attempts: 1 } }, { returnDocument: 'after' });
    if (!row) break;
    const messageId = `<withdrawal-${createHash('sha256').update(row._id).digest('hex')}@thesupremecollective.co.uk>`;
    await outbox.updateOne({ _id: row._id }, { $set: { messageId } });
    try {
      const result = await send({ to: row.to, from: 'The Supreme Collective <hello@thesupremecollective.co.uk>',
        subject: row.subject, text: row.text, html: `<div style="font-family:Arial;line-height:1.6">${row.text.split('\n').map(s => `<p>${escapeEmailHtml(s)}</p>`).join('')}</div>`, messageId });
      if (!result?.ok) throw new Error(result?.error || 'No delivery receipt');
      await outbox.updateOne({ _id: row._id, status: 'sending' }, { $set: { status: 'sent', sentAt: new Date(), providerMessageId: result.messageId || messageId } });
      results.push('sent');
    } catch (error) {
      await outbox.updateOne({ _id: row._id, status: 'sending' }, { $set: { status: 'uncertain', reason: error.message } });
      results.push('uncertain');
    }
  }
  return results;
}
