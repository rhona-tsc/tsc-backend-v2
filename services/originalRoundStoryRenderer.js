import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import cloudinary from '../config/cloudinary.js';

const escape = value => String(value || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export function originalRoundStoryTemplate({ title, roleName }) {
  const text = (value, y, size, color = '#fff8ec') => `<text x="540" y="${y}" text-anchor="middle" font-family="Lato" font-weight="700" font-size="${Math.min(size, Math.floor(940 / Math.max(String(value).length * .61, 1)))}" fill="${color}">${escape(value)}</text>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920"><defs><linearGradient id="bg" x2="1" y2="1"><stop stop-color="#151a32"/><stop offset="1" stop-color="#543743"/></linearGradient></defs><rect width="1080" height="1920" fill="url(#bg)"/><circle cx="960" cy="1120" r="620" fill="#e1bc8a" opacity=".07"/>${text('TSC ORIGINALS',230,38,'#e1bc8a')}${text(title,490,86)}${text('Fancy playing on this one?',640,44)}<rect x="70" y="790" width="940" height="180" rx="20" fill="#ff6269"/>${text(`${roleName} ROUND OPEN`.toUpperCase(),900,62,'#171a30')}${text('Have a listen. Make it yours.',1180,45)}${text('Come and add your part.',1270,38)}${text('Join us',1510,55,'#e1bc8a')}${text('musicians.thesupremecollective.co.uk',1610,29)}${text('Explore Originals · sign in to take part',1680,28)}</svg>`;
}

export async function storyMediaReady(url, { fetcher = fetch } = {}) {
  const response = await fetcher(url, { method: 'HEAD', signal: AbortSignal.timeout(30000) });
  if (response.status === 423 || response.status === 404) return false;
  if (!response.ok) throw new Error(`Story media is unavailable (${response.status}).`);
  return true;
}

export async function renderOriginalRoundStory(job, guide, { media = cloudinary, ready = storyMediaReady, now = new Date() } = {}) {
  if (!guide?.cloudinaryPublicId || !guide.mimeType?.startsWith('audio/')) throw new Error('An audio guide is needed before this story can be posted.');
  job.render ||= {};
  const state = job.render;
  if (!state.posterPublicId) {
    const png = new Resvg(originalRoundStoryTemplate(job), { font: { loadSystemFonts: false, defaultFontFamily: 'Lato', fontFiles: ['Lato-Regular.ttf', 'Lato-Bold.ttf'].map(name => fileURLToPath(new URL(`../assets/story-fonts/${name}`, import.meta.url))) } }).render().asPng();
    const poster = await new Promise((resolve, reject) => media.uploader.upload_stream({ resource_type: 'image', public_id: `tsc/original-round-stories/${job._id}-${guide._id}-poster`, overwrite: false }, (e, r) => e ? reject(e) : resolve(r)).end(png));
    state.posterPublicId = poster.public_id; await job.save();
  }
  if (!state.audioRequestedAt) {
    const original = await media.api.resource(guide.cloudinaryPublicId, { resource_type: 'video', type: guide.deliveryType || 'authenticated' });
    state.audioTransformation = [{ start_offset: original.duration >= 70 ? 50 : 0, duration: 20, video_codec: 'none' }];
    // Eagerly trim the authenticated source in the background. Never re-upload
    // a complete private guide as a public asset or retry a synchronous trim.
    await media.uploader.explicit(guide.cloudinaryPublicId, { resource_type: 'video', type: guide.deliveryType || 'authenticated', eager_async: true, eager: [{ format: 'mp3', transformation: state.audioTransformation }] });
    state.audioRequestedAt = now; await job.save();
    return null;
  }
  if (!state.audioPublicId) {
    const source = media.url(guide.cloudinaryPublicId, { resource_type: 'video', type: guide.deliveryType || 'authenticated', format: 'mp3', secure: true, sign_url: true, transformation: state.audioTransformation });
    if (!await ready(source)) {
      if (+now - +new Date(state.audioRequestedAt) > 30 * 60000) throw Object.assign(new Error('Audio excerpt preparation timed out. Review the provider job before retrying.'), { code: 'STORY_RENDER_TIMEOUT' });
      return null;
    }
    const clip = await media.uploader.upload(source, { resource_type: 'video', public_id: `tsc/original-round-stories/${job._id}-${guide._id}-audio`, overwrite: false });
    state.audioPublicId = clip.public_id; await job.save();
  }
  if (!state.videoRequestedAt) {
    const result = await media.uploader.explicit('tsc/original-round-stories/canvas-20s', { resource_type: 'video', type: 'upload', eager_async: true, eager: [{ format: 'mp4', transformation: [
      { overlay: state.posterPublicId.replaceAll('/', ':') }, { width: 1080, height: 1920, crop: 'fill' }, { flags: 'layer_apply' },
      { overlay: `audio:${state.audioPublicId.replaceAll('/', ':')}` }, { start_offset: 0, duration: 20 }, { flags: 'layer_apply', start_offset: 0 },
      { video_codec: 'h264', audio_codec: 'aac', quality: 'auto:good' },
    ] }] });
    if (!result.eager?.[0]?.secure_url || result.eager[0].status === 'failed') throw new Error('Story rendering failed.');
    state.videoUrl = result.eager[0].secure_url; state.videoRequestedAt = now; await job.save();
    return null;
  }
  if (!await ready(state.videoUrl)) {
    if (+now - +new Date(state.videoRequestedAt) > 30 * 60000) throw Object.assign(new Error('Story video preparation timed out. Review the provider job before retrying.'), { code: 'STORY_RENDER_TIMEOUT' });
    return null;
  }
  return state.videoUrl;
}
