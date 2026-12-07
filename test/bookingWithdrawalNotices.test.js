import test from 'node:test';
import assert from 'node:assert/strict';
import { queueBookingWithdrawalNotice, deliverBookingWithdrawalNotices } from '../services/bookingWithdrawalNotices.js';

test('one withdrawal is queued once per accepted allocation and carries the hold warning', async () => {
  const rows = new Map(); const outbox = { updateOne: async (q, u) => { if (!rows.has(q._id)) rows.set(q._id, u.$setOnInsert); } };
  const input = { board: { _id: 'board', bookingRef: 'REF', eventDateISO: '2026-12-10', actName: 'Act', allocation: { managerApprovalRequired: true } },
    assignment: { musicianId: 'person', roleSlotId: 'keys-1', role: 'Keyboard', name: 'David', fee: 282, acceptedAt: '2026-10-23T18:00Z' }, outbox };
  const first = await queueBookingWithdrawalNotice({ ...input, now: new Date('2026-12-07T12:00Z') });
  const retry = await queueBookingWithdrawalNotice({ ...input, now: new Date('2026-12-07T12:01Z') });
  assert.equal(first, retry); assert.equal(rows.size, 1);
  assert.match(rows.get(first).text, /Client approval is required/);
  assert.match(rows.get(first).text, /TSC Assistant/);
});

test('delivery saves a receipt and an ambiguous send is held for reconciliation', async () => {
  for (const success of [true, false]) {
    let claimed = false; const writes = [];
    const outbox = { updateMany: async () => {}, findOneAndUpdate: async () => {
      if (claimed) return null; claimed = true; return { _id: 'unique', to: 'rhona@example.com', subject: 'Cancellation', text: 'David cancelled\nTSC Assistant' };
    }, updateOne: async (q, u) => writes.push(u.$set) };
    await deliverBookingWithdrawalNotices({ outbox, send: async msg => { assert.equal(msg.to, 'rhona@example.com'); return success ? { ok: true, messageId: 'receipt' } : { ok: false, error: 'Interrupted' }; } });
    assert.equal(writes.at(-1).status, success ? 'sent' : 'uncertain');
    if (success) assert.equal(writes.at(-1).providerMessageId, 'receipt');
  }
});
