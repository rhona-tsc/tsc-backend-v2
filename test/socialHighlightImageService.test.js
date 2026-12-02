import test from 'node:test';
import assert from 'node:assert/strict';
import { instagramHighlightCode, saveInstagramHighlightImage } from '../services/socialHighlightImageService.js';

const post = { url: 'https://www.instagram.com/reel/Example_123/?tracking=ignored' };
const image = () => new Response(new Uint8Array([255, 216, 255, 1]), { headers: { 'content-type': 'image/jpeg' } });

test('copies the reviewed image after safe redirects and returns approval only after storage succeeds', async () => {
  const calls = [];
  const saved = await saveInstagramHighlightImage(post, {
    musicianId: 'musician',
    fetchImage: async url => { calls.push(url); return calls.length === 1 ? new Response(null, { status: 302, headers: { location: 'https://scontent.cdninstagram.com/cover.jpg' } }) : image(); },
    upload: async (bytes, options) => { assert.equal(bytes.length, 4); assert.equal(options.public_id, 'musicians/musician/social/instagram/Example_123'); return { secure_url: 'https://res.cloudinary.com/tsc/image/upload/cover.jpg' }; },
  });
  assert.equal(calls[0], 'https://www.instagram.com/p/Example_123/media/?size=l');
  assert.equal(saved.moderationStatus, 'approved');
  assert.equal(saved.mediaUrl, saved.thumbnailUrl);
  assert.equal(saved.visible, true);
});

test('rejects non-post URLs and redirects outside Instagram image hosts before fetching them', async () => {
  for (const raw of ['https://example.com/reel/abc/', 'https://instagram.com/a-profile/', 'http://instagram.com/p/abc/']) assert.throws(() => instagramHighlightCode(raw));
  const calls = [];
  await assert.rejects(saveInstagramHighlightImage(post, { musicianId: 'm', fetchImage: async url => { calls.push(url); return new Response(null, { status: 302, headers: { location: 'https://127.0.0.1/private' } }); }, upload: () => assert.fail('must not upload') }), /unsupported image address/);
  assert.equal(calls.length, 1);
});

test('login pages, empty responses and failed storage cannot produce an approved result', async () => {
  for (const response of [new Response('<html>Sign in</html>', { headers: { 'content-type': 'text/html' } }), new Response(null, { headers: { 'content-type': 'image/jpeg' } })]) {
    await assert.rejects(saveInstagramHighlightImage(post, { musicianId: 'm', fetchImage: async () => response, upload: () => assert.fail('must not upload') }));
  }
  await assert.rejects(saveInstagramHighlightImage(post, { musicianId: 'm', fetchImage: async () => image(), upload: async () => { throw new Error('Storage failed'); } }), /Storage failed/);
});

test('bounds streamed image memory even when the provider omits content length', async () => {
  let cancelled = false;
  const body = new ReadableStream({ pull(controller) { controller.enqueue(new Uint8Array(3 * 1024 * 1024)); }, cancel() { cancelled = true; } });
  await assert.rejects(saveInstagramHighlightImage(post, { musicianId: 'm', fetchImage: async () => new Response(body, { headers: { 'content-type': 'image/jpeg' } }), upload: () => assert.fail('must not upload') }), /5 MB/);
  assert.equal(cancelled, true);
});
