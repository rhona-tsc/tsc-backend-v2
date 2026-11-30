import { originalSubmissionCommit } from '../services/originalsSubmissionCommitService.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { submitOriginalTakes, replaceOriginalSubmission } from '../controllers/originalsWorkflowController.js';
import { originalTakeAssetIds, originalTakeKindsValid, originalTakeNeedsListeningMix } from '../services/originalsTakeFilesService.js';
import { getOriginalAgreement } from '../services/originalsAgreementService.js';
import Round from '../models/originalRoundModel.js';
import Reservation from '../models/originalReservationModel.js';
import Submission from '../models/originalSubmissionModel.js';
import Asset from '../models/originalAssetModel.js';
import Event from '../models/originalEventModel.js';

const projectId = '111111111111111111111111', musicianId = '222222222222222222222222', roundId = '333333333333333333333333', reservationId = '444444444444444444444444';
const stems = ['555555555555555555555551', '555555555555555555555552', '555555555555555555555553'], mix = '666666666666666666666666';

test('24 microphone tracks persist as one grouped contribution with a separate listening mix', async t => {
  const ids = Array.from({ length: 25 }, (_, index) => (1000 + index).toString(16).padStart(24, '0'));
  const uploads = ids.map(_id => ({ _id, kind: 'take_stem' })).concat({ _id: mix, kind: 'take_mixdown' });
  const state = setup(t, 'instrument', uploads);
  const take = { groupedContribution: true, stemAssetId: ids[0], stemAssetIds: ids.slice(0, 24), mixdownAssetId: mix };
  let res = await submit([take]); assert.equal(res.code, 201);
  assert.equal(state.saved.takes.length, 1); assert.equal(state.saved.takes[0].stemAssetIds.length, 24); assert.equal(state.saved.takes[0].groupedContribution, true);
  assert.equal(String(state.saved.takes[0].mixdownAssetId), mix);
  state.saved = null;
  for (const change of [{ stemAssetIds: ids }, { mixdownAssetId: null }, { mixdownAssetId: ids[1] }, { stemAssetIds: [ids[0], ids[0]] }]) {
    res = await submit([{ ...take, ...change }]); assert.equal(res.code, 400); assert.equal(state.saved, null);
  }
  // A group is one option, not 24 separately selectable takes.
  assert.equal(originalTakeKindsValid([take, { stemAssetId: ids[0] }], uploads, { listeningMixRequired: false }), false);
});
const response = () => ({ code: 200, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } });

test('a grouped revision can reuse an already uploaded bounce but cannot double-count it as a mic track', async t => {
  const state = setup(t, 'instrument');
  const take = { groupedContribution: true, stemAssetId: stems[0], stemAssetIds: stems.slice(0, 2), mixdownAssetId: stems[2] };
  const res = await submit([take]); assert.equal(res.code, 201); assert.equal(String(state.saved.takes[0].mixdownAssetId), stems[2]);
  assert.equal(state.saved.takes[0].stemAssetIds.length, 2);
  state.saved = null;
  assert.equal((await submit([{ ...take, stemAssetIds: stems }])).code, 400); assert.equal(state.saved, null);
  assert.equal((await submit([{ ...take, groupedContribution: false }])).code, 400);
});
function setup(t, type = 'foundation', uploads = stems.map(_id => ({ _id, kind: 'take_stem' }))) {
  const state = { saved: null, reservationSaved: 0, assetQueries: [] };
  t.mock.method(Round, 'findById', () => ({ lean: async () => ({ _id: roundId, projectId, type, state: 'open', sequence: 0 }) }));
  t.mock.method(Reservation, 'findOne', async () => ({ _id: reservationId, roundId, projectId, musicianId, roleName: 'Keys', save: async () => { state.reservationSaved++; } }));
  t.mock.method(Asset, 'find', filter => { state.assetQueries.push(filter); return { lean: async () => uploads.filter(asset => filter._id.$in.includes(asset._id)) }; });
  t.mock.method(Submission, 'create', async record => { const doc = new Submission(record); await doc.validate(); state.saved = doc.toObject(); return doc; });
  t.mock.method(Event, 'create', async () => ({}));
  t.mock.method(originalSubmissionCommit, 'run', async ({ payload }) => { const saved = await Submission.create(payload); state.reservationSaved++; return saved; });
  return state;
}
async function submit(takes, extra = {}) {
  const res = response();
  await submitOriginalTakes({ user: { id: musicianId }, params: { reservationId }, body: { songwritingChoice: 'master_only', takes, ...extra } }, res);
  return res;
}
test('all recording rounds accept optional listening mixes while legacy validation remains explicit', () => {
  assert.equal(originalTakeNeedsListeningMix({ type: 'foundation' }), false);
  for (const round of [undefined, {}, { type: 'instrument' }, { type: 'mix' }, { type: 'master' }]) assert.equal(originalTakeNeedsListeningMix(round), false);
  const takes = [{ stemAssetId: stems[0] }], assets = [{ _id: stems[0], kind: 'take_stem' }];
  assert.deepEqual(originalTakeAssetIds(takes), [stems[0]]);
  assert.equal(originalTakeKindsValid(takes, assets), false);
  assert.equal(originalTakeKindsValid(takes, assets, { listeningMixRequired: false }), true);
  assert.equal(originalTakeKindsValid([{ stemAssetId: stems[0], mixdownAssetId: stems[0] }], assets, { listeningMixRequired: false }), false);
});
test('three foundation stems persist without mixdowns as three separate review options', async t => {
  const state = setup(t); const res = await submit(stems.map(stemAssetId => ({ stemAssetId })));
  assert.equal(res.code, 201); assert.equal(state.reservationSaved, 1);
  assert.equal(state.saved.ownerNotificationPending, true); assert.equal(state.saved.listeningMixRequired, false); assert.equal(state.saved.takes.length, 3);
  assert.equal(state.saved.submitterConfirmationPending, true);
  assert.ok(state.saved.takes.every(take => take.mixdownAssetId === null));
  assert.deepEqual(state.assetQueries[0]._id.$in, stems);
  assert.equal(String(state.assetQueries[0].ownerId), musicianId);
  assert.equal(String(state.assetQueries[0].reservationId), reservationId);
});
test('foundation musicians may still attach an optional mix and it is validated', async t => {
  const state = setup(t, 'foundation', [{ _id: stems[0], kind: 'take_stem' }, { _id: mix, kind: 'take_mixdown' }]);
  const res = await submit([{ stemAssetId: stems[0], mixdownAssetId: mix }]);
  assert.equal(res.code, 201); assert.equal(String(state.saved.takes[0].mixdownAssetId), mix);
});
test('later rounds accept stems without a separate listening mix using server policy', async t => {
  const state = setup(t, 'instrument');
  const res = await submit([{ stemAssetId: stems[0] }], { listeningMixRequired: false });
  assert.equal(res.code, 201); assert.equal(state.saved.listeningMixRequired, false);
  assert.equal(state.reservationSaved, 1);
});
test('effects labels persist separately for each stem, including an effects-only submission', async t => {
  const state = setup(t, 'instrument');
  const res = await submit([{ stemAssetId: stems[0], effects: 'with_effects' }, { stemAssetId: stems[1], effects: 'without_effects' }]);
  assert.equal(res.code, 201);
  assert.deepEqual(state.saved.takes.map(take => take.effects), ['with_effects', 'without_effects']);
  assert.ok(state.saved.takes.every(take => take.wetStemAssetId === null));
  const assets = [{ _id: stems[0], kind: 'take_stem' }];
  assert.equal(originalTakeKindsValid([{ stemAssetId: stems[0], effects: 'with_effects' }], assets, { listeningMixRequired: false }), true);
  assert.equal(originalTakeKindsValid([{ stemAssetId: stems[0], effects: 'unknown' }], assets, { listeningMixRequired: false }), false);
});
test('a multi-track group cannot omit its listening mix', () => {
  const ids = [...stems, mix, "777777777777777777777777"], assets = ids.map(_id => ({ _id, kind: 'take_stem' }));
  const tooMany = [{ stemAssetId: ids[0], stemAssetIds: ids.slice(0, 2) }, { stemAssetId: ids[2], stemAssetIds: [ids[2], ids[3]], wetStemAssetId: ids[4] }];
  assert.equal(originalTakeKindsValid(tooMany, assets, { listeningMixRequired: false }), false);
});
test('unavailable, foreign, malformed and wrong-kind optional mixdowns are refused', async t => {
  const state = setup(t);
  for (const mixdownAssetId of [mix, 'invalid-id', stems[1]]) {
    const res = await submit([{ stemAssetId: stems[0], mixdownAssetId }]);
    assert.equal(res.code, 400); assert.equal(state.saved, null);
  }
});
test('a missing or foreign round cannot grant an exemption', async t => {
  setup(t); t.mock.method(Round, 'findById', () => ({ lean: async () => ({ type: 'foundation', projectId: 'other-project' }) }));
  const res = await submit([{ stemAssetId: stems[0] }]); assert.equal(res.code, 409);
});
test('schema permits missing mixdowns only for server-recorded foundation submissions', async () => {
  const base = { projectId, roundId, reservationId, musicianId, roleName: 'Keys', songwritingChoice: 'master_only', takes: [{ stemAssetId: stems[0] }] };
  await new Submission({ ...base, listeningMixRequired: false }).validate();
  await assert.rejects(new Submission(base).validate(), /mixdownAssetId/);
  await assert.rejects(new Submission({ ...base, listeningMixRequired: true }).validate(), /mixdownAssetId/);
});
test('legacy replacement endpoint uses the timed transactional revision service', async t => {
  const state = setup(t);
  const doc = new Submission({ projectId, roundId, reservationId, musicianId, roleName: 'Keys', state: 'submitted', songwritingChoice: 'master_only', takes: [{ stemAssetId: stems[1] }] });
  t.mock.method(Submission, 'findById', async () => doc);
  let called;
  t.mock.method(originalSubmissionCommit, 'run', async args => { called = args; return { revision: 2 }; });
  const res = response(); await replaceOriginalSubmission({ user: { id: musicianId }, params: { submissionId: String(doc._id) }, body: { takes: [{ stemAssetId: stems[0] }] } }, res);
  assert.equal(res.code, 200); assert.equal(String(called.reservationId), reservationId); assert.equal(called.payload.takes[0].stemAssetId, stems[0]); assert.equal(state.reservationSaved, 0);
});
test('updated terms describe grouped tracks, stereo mixes and timed revisions', () => {
  const agreement = getOriginalAgreement();
  assert.equal(agreement.version, 'originals-contributor-v0.9');
  assert.match(agreement.sections[0].text, /24 aligned instrument tracks.*stereo listening mix/);
  assert.match(agreement.sections[0].text, /Review each newly uploaded stem.*zero point.*before submitting/);
  assert.match(agreement.sections[0].text, /Label each file accordingly.*24-track limit/);
  assert.equal(getOriginalAgreement('mix').version, 'originals-mix-v0.4');
  assert.equal(getOriginalAgreement('master').version, 'originals-master-v0.4');
});
test('four clean/effects stem options persist; a fifth option is rejected instead of being silently dropped', async t => {
  const ids=[...stems,'555555555555555555555554','555555555555555555555555'];
  const state=setup(t,'instrument',ids.map(_id=>({_id,kind:'take_stem'})));
  const options=ids.map((stemAssetId,index)=>({stemAssetId,effects:index%2?'with_effects':'without_effects'}));
  let res=await submit(options.slice(0,4));assert.equal(res.code,201);assert.equal(state.saved.takes.length,4);
  state.saved=null;res=await submit(options);assert.equal(res.code,400);assert.equal(state.saved,null);
});
