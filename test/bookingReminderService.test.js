import test from 'node:test';
import assert from 'node:assert/strict';
import { createBookingReminderRunner, nextBookingReminder } from '../services/bookingReminderService.js';

const now = Date.parse('2026-12-03T12:00:00Z');
const hour = 3_600_000;
function fixture(overrides = {}) {
  const row = { _id: 'offer-1', meta: { kind: 'booking' }, phone: '+447700900123',
    messageSid: 'original', createdAt: new Date(now - 25 * hour), ...overrides };
  const match = filter => Object.entries(filter).every(([key, value]) => {
    const actual = key.split('.').reduce((v, k) => v?.[k], row);
    if (value?.$nin) return !value.$nin.includes(actual);
    return value == null ? actual == null : value instanceof Date ? +actual === +value : actual === value;
  });
  const Messages = {
    find: () => ({ sort: () => ({ lean: async () => [{ ...row }] }) }),
    findById: () => ({ lean: async () => ({ ...row }) }),
    findOneAndUpdate: (filter, update) => ({ lean: async () => {
      if (!match(filter)) return null;
      Object.assign(row, update.$set); return { ...row };
    } }),
    updateOne: async (filter, update) => {
      if (!match(filter)) return;
      Object.assign(row, update.$set);
      for (const [key, value] of Object.entries(update.$addToSet || {}))
        row[key] = [...new Set([...(row[key] || []), ...(value.$each || [value])])];
    },
  };
  let sent = 0, escalated = 0;
  const dependencies = { Messages, prepare: async () => ({ active: true, firstName: 'Musician' }),
    getDelivery: async () => ({ status: 'delivered' }),
    sendReminder: async () => { sent++; return { sid: 'reminder-1', status: 'queued' }; },
    escalate: async () => { escalated++; }, logger: { warn() {} } };
  return { row, dependencies, sent: () => sent, escalated: () => escalated,
    run: () => createBookingReminderRunner(dependencies)({ now }) };
}

test('failed original delivery pauses review and never chases or escalates after 72 hours', async () => {
  const f = fixture({ createdAt: new Date(now - 100 * hour) });
  f.dependencies.getDelivery = async () => ({ status: 'undelivered', errorCode: '63024' });
  await f.run(); await f.run();
  assert.equal(f.sent(), 0); assert.equal(f.escalated(), 0);
  assert.match(f.row.bookingReminderPausedReason, /63024/);
  assert.equal(f.row.reminderPausedAt, undefined, 'delivery failure must not expire a reserved PA offer');
});

test('failed reminder prevents escalation even when the original was delivered', async () => {
  const f = fixture({ createdAt: new Date(now - 100 * hour), chaseSentAt: new Date(now - 75 * hour),
    secondChaseSentAt: new Date(now - 50 * hour), finalChaseSentAt: new Date(now - 25 * hour), bookingReminderSid: 'final' });
  f.dependencies.getDelivery = async sid => ({ status: sid === 'original' ? 'read' : 'undelivered', errorCode: '63049' });
  await f.run(); assert.equal(f.escalated(), 0); assert.equal(f.sent(), 0);
  assert.ok(f.row.bookingReminderPausedAt);
});

test('queued or sent provider acknowledgement is not proof of delivery', async () => {
  for (const status of ['queued', 'sent', 'unknown']) {
    const f = fixture(); f.dependencies.getDelivery = async () => ({ status });
    await f.run(); assert.equal(f.sent(), 0); assert.equal(f.row.chaseSentAt, undefined);
  }
});

test('overlapping cron runs send a delivered offer only once and save the reminder receipt', async () => {
  const f = fixture(); await Promise.all([f.run(), f.run()]);
  assert.equal(f.sent(), 1); assert.equal(f.row.bookingReminderSid, 'reminder-1');
  assert.deepEqual(f.row.bookingReminderSids, ['reminder-1']);
  assert.equal(+f.row.chaseSentAt, now);
});

test('a second chase retains the earlier reminder so its buttons still identify the offer', async () => {
  const f = fixture({ createdAt: new Date(now - 50 * hour),
    chaseSentAt: new Date(now - 25 * hour), bookingReminderSid: 'first-reminder' });
  await f.run();
  assert.deepEqual(f.row.bookingReminderSids, ['first-reminder', 'reminder-1']);
});

test('a reply arriving during delivery verification prevents the send', async () => {
  const f = fixture(); f.dependencies.getDelivery = async () => {
    f.row.reply = 'yes'; f.row.repliedAt = new Date(now); return { status: 'read' };
  };
  await f.run(); assert.equal(f.sent(), 0); assert.equal(f.escalated(), 0);
});

test('a hold or completed allocation introduced after claim prevents the send', async () => {
  const f = fixture(); let calls = 0;
  f.dependencies.prepare = async () => ({ active: ++calls === 1 });
  await f.run(); assert.equal(f.sent(), 0); assert.equal(f.row.bookingReminderAttemptStatus, 'cancelled');
});

test('an ambiguous send is retained for reconciliation and never automatically retried', async () => {
  const f = fixture(); let calls = 0;
  f.dependencies.sendReminder = async () => { calls++; throw new Error('socket closed after submit'); };
  await f.run(); await f.run(); assert.equal(calls, 1);
  assert.equal(f.row.bookingReminderAttemptStatus, 'unknown');
});

test('only a delivered final reminder allows non-response escalation, once', async () => {
  const f = fixture({ createdAt: new Date(now - 100 * hour), chaseSentAt: new Date(now - 75 * hour),
    secondChaseSentAt: new Date(now - 50 * hour), finalChaseSentAt: new Date(now - 25 * hour), bookingReminderSid: 'final' });
  await f.run(); await f.run(); assert.equal(f.escalated(), 1); assert.equal(f.sent(), 0);
});

test('corrected contacts and mismatched recipients require review, not a send to the old number', async () => {
  for (const status of ['contact-changed', 'recipient-mismatch']) {
    const f = fixture(); f.dependencies.getDelivery = async () => ({ status });
    await f.run(); assert.equal(f.sent(), 0); assert.ok(f.row.bookingReminderPausedAt);
  }
});

test('new reminder cadence waits 24 hours between chases and respects completed replies', () => {
  const f = fixture({ createdAt: new Date(now - 100 * hour), chaseSentAt: new Date(now - hour) });
  assert.equal(nextBookingReminder(f.row, now), null);
  assert.equal(nextBookingReminder({ ...f.row, reply: 'yes' }, now + 25 * hour), null);
});
