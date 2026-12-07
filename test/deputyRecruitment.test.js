import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import { BAND_SALSA_CAMPAIGN, validateRecruitmentApplication, uniqueProfileMatch } from '../services/deputyRecruitment.js';
import router, { createDeputyRecruitmentRouter } from '../routes/deputyRecruitmentRoutes.js';

const photo = { mimetype: 'image/png', buffer: Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), Buffer.alloc(16)]) };
const valid = { firstName: 'Test', lastName: 'Applicant', email: 'TEST@example.com', roles: JSON.stringify(['Guitar']), base: 'London', experience: 'Salsa band guitar', videoUrl: 'https://www.youtube.com/watch?v=example', consent: 'true', source: 'fb-latin-musicians' };

test('recruitment requires BOTH photo and video, even when other fields are complete', () => {
  assert.deepEqual(validateRecruitmentApplication(valid, photo).errors, []);
  assert.match(validateRecruitmentApplication(valid, undefined).errors.join(' '), /photo/);
  assert.match(validateRecruitmentApplication({ ...valid, videoUrl: '' }, photo).errors.join(' '), /video/);
  assert.match(validateRecruitmentApplication({ ...valid, videoUrl: 'javascript:alert(1)' }, photo).errors.join(' '), /video/);
  assert.match(validateRecruitmentApplication(valid, { ...photo, buffer: Buffer.from('<svg>invalid</svg>') }).errors.join(' '), /photo/);
});
test('role, consent and source are validated and the email is normalized', () => {
  const result = validateRecruitmentApplication({ ...valid, roles: '["Guitar","Guitar","Admin"]' }, photo);
  assert.deepEqual(result.data.roles, ['Guitar']);
  assert.equal(result.data.email, 'test@example.com');
  assert.equal(result.data.source, 'fb-latin-musicians');
  assert.ok(validateRecruitmentApplication({ ...valid, consent: 'false' }, photo).errors.length);
  assert.ok(validateRecruitmentApplication({ ...valid, roles: '["Admin"]' }, photo).errors.length);
});
test('email matches are suggestions and ambiguous identities are not linked', () => {
  assert.equal(uniqueProfileMatch([]), null);
  assert.equal(uniqueProfileMatch([{ _id: 'existing-id' }]), 'existing-id');
  assert.equal(uniqueProfileMatch([{ _id: 'one' }, { _id: 'two' }]), null);
});
test('public campaign remains accessible; media enforcement and private review need no database access', async t => {
  const app = express(); app.use(express.json()); app.use('/api/deputy-recruitment', router);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}/api/deputy-recruitment/campaigns/`;
  const campaign = await fetch(base + BAND_SALSA_CAMPAIGN.key);
  assert.equal(campaign.status, 200); assert.equal((await campaign.json()).campaign.actName, 'Band Salsa');
  assert.equal((await fetch(base + 'unknown')).status, 404);
  const review = await fetch(base + BAND_SALSA_CAMPAIGN.key + '/applications');
  assert.equal(review.status, 401);
  const submission = await fetch(base + BAND_SALSA_CAMPAIGN.key + '/applications', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(valid) });
  assert.equal(submission.status, 400); assert.match((await submission.json()).message, /photo/);
});

test('valid photo/video submission records campaign and existing profile suggestion once, without creating a musician', async t => {
  const stored = []; let uploads = 0;
  const Applications = { init: async () => {}, exists: async query => stored.find(a => a.email === query.email), create: async data => { stored.push(data); return data; } };
  const Musicians = { find() { return { select() { return this; }, limit() { return this; }, lean: async () => [{ _id: 'existing-musician' }] }; } };
  const imageUploader = { upload_stream(_options, callback) { uploads++; return { end() { callback(null, { secure_url: 'https://res.cloudinary.com/example/photo.png', public_id: 'new-photo' }); } }; }, destroy: async () => {} };
  const app = express(); app.use('/recruit', createDeputyRecruitmentRouter({ Applications, Musicians, imageUploader }));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${server.address().port}/recruit/campaigns/${BAND_SALSA_CAMPAIGN.key}/applications`;
  const makeForm = () => { const form = new FormData(); for (const [k, v] of Object.entries(valid)) form.set(k, v); form.set('photo', new Blob([photo.buffer], { type: 'image/png' }), 'portrait.png'); return form; };
  assert.equal((await fetch(url, { method: 'POST', body: makeForm() })).status, 201);
  assert.equal(stored.length, 1); assert.equal(stored[0].campaignKey, BAND_SALSA_CAMPAIGN.key);
  assert.equal(stored[0].actId, BAND_SALSA_CAMPAIGN.actId); assert.equal(stored[0].source, 'fb-latin-musicians');
  assert.equal(stored[0].suggestedMusicianId, 'existing-musician'); assert.equal(stored[0].email, 'test@example.com');
  assert.equal(stored[0].photoUrl, 'https://res.cloudinary.com/example/photo.png'); assert.equal(stored[0].videoUrl, valid.videoUrl);
  assert.equal(stored[0].identityVerified, undefined); assert.equal(stored[0].status, undefined); // model defaults to unverified/new
  assert.equal((await fetch(url, { method: 'POST', body: makeForm() })).status, 200);
  assert.equal(stored.length, 1); assert.equal(uploads, 1);
});
