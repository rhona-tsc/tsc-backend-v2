const MAX_BYTES = 5 * 1024 * 1024;

export function instagramHighlightCode(raw) {
  const url = new URL(String(raw || ''));
  if (url.protocol !== 'https:' || !['instagram.com', 'www.instagram.com'].includes(url.hostname)) throw new Error('Choose an Instagram post or reel.');
  const code = url.pathname.match(/^\/(?:p|reel|tv)\/([A-Za-z0-9_-]+)\/?$/)?.[1];
  if (!code) throw new Error('Choose an individual Instagram post or reel.');
  return code;
}

const allowedImageUrl = raw => {
  const url = new URL(raw);
  return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
    (['www.instagram.com', 'instagram.com'].includes(url.hostname) || /(?:^|\.)(?:cdninstagram\.com|fbcdn\.net)$/.test(url.hostname));
};

// Copy a reviewed cover image once. Public profiles never need an Instagram
// session or an expiring provider CDN URL to display the saved highlight.
export async function saveInstagramHighlightImage(post, { musicianId, fetchImage = fetch, upload }) {
  const code = instagramHighlightCode(post.url);
  let url = `https://www.instagram.com/p/${code}/media/?size=l`;
  const signal = AbortSignal.timeout(20000);
  let response;
  for (let redirects = 0; redirects <= 5; redirects++) {
    if (!allowedImageUrl(url)) throw new Error('Instagram returned an unsupported image address.');
    response = await fetchImage(url, { redirect: 'manual', signal });
    if (![301, 302, 303, 307, 308].includes(response.status)) break;
    const location = response.headers.get('location');
    await response.body?.cancel();
    if (!location || redirects === 5) throw new Error('Instagram image is unavailable.');
    url = new URL(location, url).href;
  }
  if (!response.ok || !/^image\/(?:jpeg|png|webp)(?:;|$)/i.test(response.headers.get('content-type') || '')) throw new Error('Instagram did not return an image. Reconnect Instagram or supply a clean image.');
  if (Number(response.headers.get('content-length')) > MAX_BYTES) {
    await response.body?.cancel();
    throw new Error('Highlight image must be 5 MB or smaller.');
  }
  const chunks = [];
  let size = 0;
  const reader = response.body.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) { await reader.cancel(); throw new Error('Highlight image must be 5 MB or smaller.'); }
    chunks.push(Buffer.from(value));
  }
  if (!size) throw new Error('Instagram returned an empty image.');
  const saved = await upload(Buffer.concat(chunks), {
    resource_type: 'image', public_id: `musicians/${musicianId}/social/instagram/${code}`, overwrite: true,
  });
  if (!saved?.secure_url) throw new Error('The highlight image could not be saved.');
  const now = new Date();
  return { mediaUrl: saved.secure_url, thumbnailUrl: saved.secure_url, mediaType: 'image', platform: 'instagram', visible: true, importedAt: now, moderationStatus: 'approved', moderatedAt: now };
}
