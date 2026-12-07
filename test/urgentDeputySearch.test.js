import test from 'node:test';
import assert from 'node:assert/strict';
import { urgentAllocationMode, canonicalRoleSlot, urgentWideningDuties } from '../utils/urgentAllocationPolicy.js';
import { createUrgentDeputySearchRunner } from '../services/urgentDeputySearchRunner.js';
import { maySeeDeputyJob } from '../utils/deputyJobVisibility.js';

test('exact London call-time boundaries distinguish seven days and 48 hours', () => {
  const board = { eventDateISO: '2026-12-10', arrivalTime: '17:00' };
  assert.equal(urgentAllocationMode(board, new Date('2026-12-03T17:00Z')), 'standard');
  assert.equal(urgentAllocationMode(board, new Date('2026-12-03T17:00:01Z')), 'chain_first');
  assert.equal(urgentAllocationMode(board, new Date('2026-12-08T17:00Z')), 'chain_first');
  assert.equal(urgentAllocationMode(board, new Date('2026-12-08T17:00:01Z')), 'parallel');
  assert.equal(urgentAllocationMode({ eventDateISO: '2027-06-10', arrivalTime: '17:00' }, new Date('2027-06-08T16:00:01Z')), 'parallel');
  assert.equal(canonicalRoleSlot('keys-1'), canonicalRoleSlot('keyboard-1'));
  assert.notEqual(canonicalRoleSlot('keys-1'), canonicalRoleSlot('keyboard-2'));
  assert.match(urgentWideningDuties('Keyboard'), /also asking the next approved deputy/);
});

function fixture({ at = '2026-12-07T12:00Z', count = 3, failReminder = false } = {}) {
  let clock = new Date(at);
  const job = { _id: 'job', status: 'closed', instrument: 'Keyboard', automation: { bookingBoardItemId: 'board', roleSlotId: 'keyboard-1' },
    urgentSearch: { active: true, nextStepAt: clock, rootMessage: { seed: true } } };
  const board = { _id: 'board', eventDateISO: '2026-12-10', arrivalTime: '17:00', assignedMusicians: [
    { role: 'Lead Female Vocal', status: 'confirmed', musicianId: 'singer' }, { roleSlotId: 'keyboard-1', status: 'unfilled' },
  ] };
  const offers = [], calls = [];
  const due = q => (!q._id || q._id === job._id) && job.urgentSearch.active &&
    job.urgentSearch.nextStepAt && +job.urgentSearch.nextStepAt <= +q['urgentSearch.nextStepAt'].$lte &&
    (!job.urgentSearch.leaseUntil || +job.urgentSearch.leaseUntil < +q['urgentSearch.nextStepAt'].$lte);
  const patch = update => { for (const [path, value] of Object.entries(update.$set || {})) {
    const parts = path.split('.'); let target = job; for (const key of parts.slice(0, -1)) target = target[key] ||= {};
    target[parts.at(-1)] = value;
  } };
  const jobs = {
    find: q => ({ limit: () => ({ lean: async () => due(q) ? [structuredClone(job)] : [] }) }),
    findOneAndUpdate: (q, u) => ({ lean: async () => { if (!due(q)) return null; patch(u); return structuredClone(job); } }),
    updateOne: async (q, u) => { if (q['urgentSearch.owner'] && q['urgentSearch.owner'] !== job.urgentSearch.owner) return; patch(u); },
  };
  const messages = {
    findOne: () => ({ sort: () => ({ lean: async () => offers.at(-1) || null }) }),
    updateOne: async (q, u) => Object.assign(offers.find(o => o._id === q._id), u.$set),
  };
  const run = createUrgentDeputySearchRunner({ jobs, messages, getBoard: async () => board,
    sendNext: async () => { if (offers.length >= count) return false; const n = offers.length + 1; calls.push(`invite${n}`);
      offers.push({ _id: String(n), createdAt: new Date(clock), reply: null }); return true; },
    remind: async latest => { if (failReminder) throw new Error('Unknown delivery'); calls.push(`remind${latest._id}`); return { sid: `reminder${latest._id}` }; },
    publish: async () => { calls.push('publish'); job.status = 'open'; },
  });
  return { job, board, offers, calls, run: async value => { if (value) clock = new Date(value); return run({ now: clock }); } };
}

test('first deputy is asked immediately; each hour reminds the newest person and adds exactly one', async () => {
  const f = fixture(); await f.run(); await f.run('2026-12-07T12:59Z');
  assert.deepEqual(f.calls, ['invite1']);
  await f.run('2026-12-07T13:00Z');
  assert.deepEqual(f.calls, ['invite1', 'remind1', 'invite2']);
  assert.equal(f.offers[0].reply, null); // earlier offer remains live
  await f.run('2026-12-07T14:00Z');
  assert.deepEqual(f.calls, ['invite1', 'remind1', 'invite2', 'remind2', 'invite3']);
  await f.run('2026-12-07T15:00Z');
  assert.equal(f.calls.at(-1), 'publish'); assert.equal(f.job.urgentSearch.active, false);
});

test('a definite decline advances immediately; overlapping schedulers invite only one deputy', async () => {
  const f = fixture(); await Promise.all([f.run(), f.run()]); assert.deepEqual(f.calls, ['invite1']);
  f.offers[0].reply = 'unavailable'; f.job.urgentSearch.nextStepAt = new Date('2026-12-07T12:10Z');
  await f.run('2026-12-07T12:10Z'); assert.deepEqual(f.calls, ['invite1', 'invite2']);
});

test('under 48 hours opens the board alongside the chain; a winner or role hold prevents further offers', async () => {
  const f = fixture({ at: '2026-12-09T12:00Z' }); await f.run();
  assert.deepEqual(f.calls, ['publish', 'invite1']);
  f.job.status = 'filled'; await f.run('2026-12-09T13:00Z'); assert.equal(f.calls.length, 2);
  const held = fixture(); held.board.allocationHolds = [{ roleSlotId: 'keyboard-1', active: true, reason: 'Manager hold' }];
  await held.run(); assert.deepEqual(held.calls, []);
});

test('network ambiguity pauses rather than duplicating an offer', async () => {
  const f = fixture({ failReminder: true }); await f.run();
  await f.run('2026-12-07T13:00Z');
  assert.equal(f.job.urgentSearch.nextStepAt, null);
  assert.match(f.job.urgentSearch.lastError, /Unknown delivery/);
  await f.run('2026-12-07T14:00Z'); assert.deepEqual(f.calls, ['invite1']);
});

test('a specifically excluded musician cannot view a job or bypass exclusion anonymously', () => {
  const job = { status: 'open', excludedMusicianIds: ['renes'], createdByEmail: 'hello@thesupremecollective.co.uk' };
  assert.equal(maySeeDeputyJob(job, { id: 'renes', role: 'musician' }), false);
  assert.equal(maySeeDeputyJob(job, null), false);
  assert.equal(maySeeDeputyJob(job, { id: 'other', role: 'musician' }), true);
  assert.equal(maySeeDeputyJob(job, { id: 'admin', role: 'admin' }), true);
});
