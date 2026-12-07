import { randomUUID } from 'node:crypto';
import { activeAllocationHold, activeBooking, vocalistAllocationBlocked, confirmedAllocation } from '../utils/bookingAllocationPolicy.js';
import { canonicalRoleSlot, urgentAllocationMode, HOUR } from '../utils/urgentAllocationPolicy.js';

// One durable lease per role. Network ambiguity pauses the search for review,
// rather than sending the same musician an unrecorded second invitation.
export function createUrgentDeputySearchRunner({ jobs, messages, getBoard, sendNext, remind, publish }) {
  return async function run({ now = new Date(), jobId } = {}) {
    const due = { 'urgentSearch.active': true, 'urgentSearch.nextStepAt': { $lte: now },
      $or: [{ 'urgentSearch.leaseUntil': null }, { 'urgentSearch.leaseUntil': { $lt: now } }] };
    if (jobId) due._id = jobId;
    const candidates = await jobs.find(due).limit(25).lean();
    const results = [];
    for (const candidate of candidates) {
      const owner = randomUUID();
      const job = await jobs.findOneAndUpdate({ ...due, _id: candidate._id }, { $set: {
        'urgentSearch.owner': owner, 'urgentSearch.leaseUntil': new Date(+now + 10 * 60000),
      } }, { new: true }).lean();
      if (!job) continue;
      const owned = { _id: job._id, 'urgentSearch.owner': owner };
      try {
        const board = await getBoard(job.automation.bookingBoardItemId);
        const slot = (board?.assignedMusicians || []).find(a => canonicalRoleSlot(a.roleSlotId) === job.automation.roleSlotId);
        if (!board || !activeBooking(board) || confirmedAllocation(slot) || ['allocated', 'filled'].includes(job.status)) {
          await jobs.updateOne(owned, { $set: { 'urgentSearch.active': false, 'urgentSearch.nextStepAt': null } });
          results.push({ jobId: String(job._id), stopped: true }); continue;
        }
        if (activeAllocationHold(board, job.automation.roleSlotId, now) || vocalistAllocationBlocked(board, job.instrument)) {
          await jobs.updateOne(owned, { $set: { 'urgentSearch.nextStepAt': new Date(+now + 60000) } });
          continue;
        }
        // Cross the 48-hour threshold even if the next chain step is not due yet.
        if (urgentAllocationMode(board, now) === 'parallel' && (job.status !== 'open' || !job.automaticNotificationState)) await publish(job, board);
        const latest = await messages.findOne({ 'meta.urgentSearchJobId': job._id, reminderPausedAt: null }).sort({ createdAt: -1 }).lean();
        const nextAt = latest ? new Date(+new Date(latest.createdAt) + HOUR) : now;
        if (latest && !latest.reply && nextAt > now) {
          await jobs.updateOne(owned, { $set: { 'urgentSearch.nextStepAt': new Date(Math.min(+nextAt, +now + 60000)) } });
          continue;
        }
        if (latest && !latest.reply && !latest.urgentReminderSentAt) {
          const receipt = await remind(latest);
          if (!receipt?.sid) throw new Error('Urgent reminder has no delivery receipt');
          await messages.updateOne({ _id: latest._id }, { $set: { urgentReminderSentAt: now, bookingReminderSid: receipt.sid },
            $addToSet: { bookingReminderSids: receipt.sid } });
        }
        const sent = await sendNext(latest || job.urgentSearch.rootMessage, job);
        if (!sent) {
          await publish(job, board);
          await jobs.updateOne(owned, { $set: { 'urgentSearch.active': false, 'urgentSearch.exhaustedAt': now,
            'urgentSearch.nextStepAt': null } });
          results.push({ jobId: String(job._id), exhausted: true });
        } else {
          await jobs.updateOne(owned, { $set: { 'urgentSearch.nextStepAt': new Date(+now + 60000), 'urgentSearch.lastError': '' } });
          results.push({ jobId: String(job._id), invited: true });
        }
      } catch (error) {
        await jobs.updateOne(owned, { $set: { 'urgentSearch.nextStepAt': null,
          'urgentSearch.lastError': error.message, 'urgentSearch.reviewRequiredAt': now } });
        results.push({ jobId: String(job._id), reviewRequired: error.message });
      } finally {
        await jobs.updateOne(owned, { $set: { 'urgentSearch.leaseUntil': null, 'urgentSearch.owner': '' } });
      }
    }
    return results;
  };
}
