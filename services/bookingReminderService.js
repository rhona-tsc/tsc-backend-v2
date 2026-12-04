import { randomUUID } from 'node:crypto';

const HOUR = 3_600_000;
const received = value => ['delivered', 'read'].includes(value?.status);
const failed = value => ['failed', 'undelivered', 'canceled', 'recipient-mismatch', 'contact-changed'].includes(value?.status);
const unanswered = {
  'meta.kind': 'booking', reply: null, repliedAt: null,
  reminderPausedAt: null, bookingReminderPausedAt: null, autoEscalatedAt: null,
  bookingReminderAttemptStatus: { $nin: ['sending', 'unknown', 'failed'] },
};

export function nextBookingReminder(row, now = Date.now()) {
  if (row.meta?.kind !== 'booking' || row.reply != null || row.repliedAt ||
      row.reminderPausedAt || row.bookingReminderPausedAt || row.autoEscalatedAt ||
      ['sending', 'unknown', 'failed'].includes(row.bookingReminderAttemptStatus)) return null;
  const age = now - new Date(row.createdAt).getTime();
  if (!row.chaseSentAt) return age >= 24 * HOUR ? 'chaseSentAt' : null;
  if (!row.secondChaseSentAt) return age >= 48 * HOUR &&
    now - new Date(row.chaseSentAt).getTime() >= 24 * HOUR ? 'secondChaseSentAt' : null;
  if (!row.finalChaseSentAt) return age >= 72 * HOUR &&
    now - new Date(row.secondChaseSentAt).getTime() >= 24 * HOUR ? 'finalChaseSentAt' : null;
  return 'escalate';
}

// Dependencies are injected so delivery failures, callbacks and concurrent cron
// runs can be tested without contacting musicians or posting deputy requests.
export function createBookingReminderRunner({ Messages, prepare, getDelivery, sendReminder, escalate, logger = console }) {
  return async function runBookingChasers({ now = Date.now(), dryRun = false } = {}) {
    const result = { sent: [], escalated: [], paused: [], skipped: [], eligible: [] };
    const hour = Number(new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/London', hour: 'numeric', hourCycle: 'h23',
    }).format(new Date(now)));
    if (hour < 9 || hour >= 21) return result;
    const rows = await Messages.find(unanswered).sort({ createdAt: 1 }).lean();
    const phones = new Set();
    for (const row of rows) {
      const plan = nextBookingReminder(row, now);
      if (!plan || phones.has(row.phone)) continue;
      try {
        const preparation = await prepare(row);
        if (!preparation?.active) { result.skipped.push(String(row._id)); continue; }
        const original = await getDelivery(row.messageSid, row);
        const latest = row.bookingReminderSid ? await getDelivery(row.bookingReminderSid, row) : original;
        const failure = [original, latest].find(failed);
        if (failure) {
          const reason = `WhatsApp ${failure.status}${failure.errorCode ? ` (${failure.errorCode})` : ''}; verify contact or follow up by email. Failure is not a decline.`;
          if (!dryRun) await Messages.updateOne({ _id: row._id, ...unanswered }, {
            $set: { bookingReminderPausedAt: new Date(now), bookingReminderPausedReason: reason },
          });
          result.paused.push({ id: String(row._id), reason });
          continue;
        }
        // queued/sent means accepted by Twilio, not received by the musician.
        if (!received(original) || !received(latest)) { result.skipped.push(String(row._id)); continue; }
        result.eligible.push({ id: String(row._id), plan });
        if (dryRun) continue;
        const attemptId = randomUUID();
        const claim = await Messages.findOneAndUpdate({
          _id: row._id, ...unanswered,
          chaseSentAt: row.chaseSentAt || null,
          secondChaseSentAt: row.secondChaseSentAt || null,
          finalChaseSentAt: row.finalChaseSentAt || null,
        }, { $set: {
          bookingReminderAttemptId: attemptId, bookingReminderAttemptStatus: 'sending',
          bookingReminderAttemptAt: new Date(now),
        } }, { new: true }).lean();
        if (!claim) continue;
        // A reply/hold may arrive after the provider lookup but before the claim.
        const fresh = await Messages.findById(row._id).lean();
        if (!fresh || fresh.reply != null || fresh.repliedAt || fresh.reminderPausedAt || fresh.bookingReminderPausedAt ||
            !(await prepare(fresh))?.active) {
          await Messages.updateOne({ _id: row._id, bookingReminderAttemptId: attemptId }, {
            $set: { bookingReminderAttemptStatus: 'cancelled' },
          });
          continue;
        }
        phones.add(row.phone);
        try {
          if (plan === 'escalate') {
            // The final reminder must have a verified receipt before treating
            // silence as non-response and handing the role to another deputy.
            await escalate(fresh);
            await Messages.updateOne({ _id: row._id, bookingReminderAttemptId: attemptId }, {
              $set: { autoEscalatedAt: new Date(now), bookingReminderAttemptStatus: 'completed' },
            });
            result.escalated.push(String(row._id));
          } else {
            const message = await sendReminder({ msg: fresh, firstName: preparation.firstName });
            if (!message?.sid || failed(message)) throw new Error('Reminder was not accepted for delivery');
            await Messages.updateOne({ _id: row._id, bookingReminderAttemptId: attemptId }, {
              $set: { [plan]: new Date(now), bookingReminderSid: message.sid, bookingReminderAttemptStatus: 'queued' },
              $addToSet: { bookingReminderSids: { $each: [fresh.bookingReminderSid, message.sid].filter(Boolean) } },
            });
            result.sent.push({ id: String(row._id), sid: message.sid });
          }
        } catch (error) {
          // A network error after Twilio accepted a message is ambiguous. Never
          // resend automatically: reconcile Sent/provider receipts first.
          await Messages.updateOne({ _id: row._id, bookingReminderAttemptId: attemptId }, {
            $set: { bookingReminderAttemptStatus: 'unknown', bookingReminderPausedAt: new Date(now),
              bookingReminderPausedReason: `Reminder outcome needs review: ${error.message}` },
          });
          result.paused.push({ id: String(row._id), reason: error.message });
        }
      } catch (error) {
        logger.warn('Booking reminder verification failed; no message sent', { messageId: row._id, error: error.message });
        result.skipped.push(String(row._id));
      }
    }
    return result;
  };
}
