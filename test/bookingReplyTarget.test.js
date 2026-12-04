import test from 'node:test';
import assert from 'node:assert/strict';
import { findBookingReplyBySid } from '../services/bookingReplyTarget.js';

const phone = '+447366395942';
const offers = [
  { enquiryId: 'other-gig', phone, meta: { kind: 'booking' }, messageSid: 'other-original' },
  { enquiryId: 'sax-17-dec', phone, meta: { kind: 'booking' }, messageSid: 'original',
    bookingReminderSid: 'third-reminder', bookingReminderSids: ['first-reminder', 'second-reminder', 'third-reminder'] },
  { enquiryId: 'availability', phone, meta: { kind: 'availability' }, messageSid: 'enquiry-original' },
];
const modelFor = rows => ({ findOne: async query => rows.find(row => row.phone === query.phone &&
  row.meta.kind === query['meta.kind'] && query.$or.some(condition => Object.entries(condition).every(([key, value]) =>
    Array.isArray(row[key]) ? row[key].includes(value) : row[key] === value))) || null });
const Messages = modelFor(offers);

test('a NO button on any reminder resolves the same booking, even with another pending gig', async () => {
  for (const repliedSid of ['original', 'first-reminder', 'second-reminder', 'third-reminder']) {
    assert.equal((await findBookingReplyBySid(Messages, { repliedSid, phone }))?.enquiryId, 'sax-17-dec');
  }
});

test('pre-upgrade offers remain replyable through their saved latest reminder', async () => {
  const legacy = { ...offers[1], bookingReminderSids: undefined };
  const legacyModel = modelFor([offers[0], legacy]);
  assert.equal((await findBookingReplyBySid(legacyModel, { repliedSid: legacy.bookingReminderSid, phone }))?.enquiryId, 'sax-17-dec');
});

test('an unknown reference, different sender or availability enquiry cannot consume a booking offer', async () => {
  for (const input of [
    { repliedSid: 'unknown', phone },
    { repliedSid: 'first-reminder', phone: '+447700900999' },
    { repliedSid: 'enquiry-original', phone },
    { phone },
  ]) assert.equal(await findBookingReplyBySid(Messages, input), null);
});
