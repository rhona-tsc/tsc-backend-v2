// Keep this browser-compatible cleaner in sync with the musician upload form.
const text = value => typeof value === 'string' ? value : '';
const escape = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const fold = value => text(value).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const marker = '⟦private⟧';
const audioFields = ['coverMp3s', 'originalMp3s'];

const namePattern = (value, compact = false) => {
  const tokens = fold(value).match(/[\p{L}\p{N}]+/gu) || [];
  const characters = token => [...token].map(c => escape(c) + '\\p{M}*').join(compact ? "[\\s._'’\\-]*" : '');
  return tokens.map(characters).join("[\\s._'’\\-–—]*");
};

export const audioIdentityNames = (musician = {}) => {
  musician = musician || {};
  const names = new Set();
  for (const source of [musician, musician.basicInfo || {}]) {
    const full = [source.firstName, source.lastName].map(text).filter(Boolean).join(' ');
    if (full && source.lastName) names.add(full);
  }
  for (const alias of Array.isArray(musician.audioTitlePrivacyAliases) ? musician.audioTitlePrivacyAliases : []) if (text(alias).trim()) names.add(alias.trim());
  for (const key of ['stageName', 'artistName', 'displayName']) if (text(musician[key]).trim()) names.add(musician[key].trim());

  // Match known account handles with/without spaces or apostrophes, including
  // stage names that differ from the name on the profile. Never infer a name
  // from a short generic mailbox such as info@ or bookings@.
  const handles = [musician.email, musician.basicInfo?.email].filter(Boolean).map(v => text(v).split('@')[0]);
  for (const link of Array.isArray(musician.social_media_links) ? musician.social_media_links : []) {
    const raw = text(link?.url);
    try {
      const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
      if (/instagram\.com|facebook\.com|tiktok\.com|youtube\.com/i.test(url.hostname)) handles.push(url.pathname.split('/').filter(Boolean).find(v => v !== 'c' && v !== 'user') || '');
      else if (!url.hostname.includes('.')) handles.push(url.hostname);
    } catch { /* A malformed social link does not interrupt an audio upload. */ }
  }
  for (const value of handles) {
    const handle = fold(value).replace(/^@/, '').replace(/\d+$/, '').replace(/(?:official|music|musician|sings|vocals|vocalist|drummer|drums|guitarist|guitar|bassist|bass|saxophonist|sax)$/, '');
    if (handle.replace(/[^a-z]/g, '').length >= 6 && !/^(contact|booking|bookings|management|hello|office|admin|enquiries|info)$/.test(handle)) names.add(handle);
  }
  return [...names].sort((a, b) => b.length - a.length);
};

export function cleanAudioTitle(value, musician = {}, { category = 'cover', index = 0 } = {}) {
  musician = musician || {};
  let title = text(value).slice(0, 2000).normalize('NFD')
    .replace(/<[^>]*>/g, ' ')
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\ufeff]/g, ' ');
  // Dates are not phone numbers, even when a filename includes a timestamp.
  const dates = [];
  title = title.replace(/\b(?:19|20)\d{2}[-/]\d{2}[-/]\d{2}(?:[ T]\d{2}[:_]\d{2})?\b/g, value => {
    dates.push(value); return `⟦date${String.fromCharCode(65 + dates.length - 1)}⟧`;
  });
  // Remove contact details before punctuation/filename cleanup.
  title = title.replace(/[\w.!#$%&'*+/=?^`{|}~-]+@[\w.-]+\.[a-z]{2,}/gi, marker)
    .replace(/(?:https?:\/\/|www\.)[^\s<>]+/gi, marker)
    .replace(/\b[a-z0-9][a-z0-9.-]*\.(?:com|co\.uk|org|net|music)(?:\/[^\s<>]*)?/gi, marker)
    .replace(/(^|\s)@[a-z0-9_.]+/gi, '$1' + marker)
    .replace(/(?:\+?\d[\d ().-]{7,}\d)/g, match => match.replace(/\D/g, '').length >= 10 ? marker : match)
    .replace(/\.(?:mp3|wav|m4a|aac|flac|aiff?|ogg|opus|mp4|webm)\b/gi, '');

  for (const candidate of audioIdentityNames(musician)) {
    const pattern = namePattern(candidate, !/\s/.test(candidate));
    if (pattern) title = title.replace(new RegExp(`(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])`, 'giu'), marker);
  }

  // A lone first name is removed only in a performer-credit position. This
  // avoids changing song titles such as Amazing Grace or Hey Jude.
  const first = text(musician.firstName || musician.basicInfo?.firstName).trim();
  if (first.length >= 4) {
    const pattern = namePattern(first);
    title = title.replace(new RegExp(`^\\s*${pattern}\\s*[-–—_|:]\\s*`, 'iu'), marker + ' - ')
      .replace(new RegExp(`\\s*[-–—_|]\\s*${pattern}\\s*$`, 'iu'), ' - ' + marker);
  }

  title = title
    .replace(/\([^)]*⟦private⟧[^)]*\)|\[[^\]]*⟦private⟧[^\]]*\]/g, ' ')
    .replace(/\b(?:words\s+and\s+music\s+by|cover\s+by|performed\s+by|sung\s+by|vocals?\s+by|featuring|feat\.?|ft\.?)\s*⟦private⟧/gi, ' ')
    .replace(/\bwith\s*⟦private⟧/gi, ' ')
    .replace(/⟦private⟧\s*(?:sax(?:ophone)?|bass|guitar|drums)\b/gi, ' ')
    .replaceAll(marker, ' ')
    .replace(/_/g, ' ')
    .replace(/\(\s*\)|\[\s*\]/g, ' ')
    .replace(/(?:\s*[-–—|]\s*){2,}/g, ' - ')
    .replace(/^[\s\-–—|:;,]+|[\s\-–—|:;,]+$/g, '')
    .replace(/\s+/g, ' ').trim().normalize('NFC');
  title = title.replace(/⟦date([A-Z])⟧/g, (_, letter) => dates[letter.charCodeAt(0) - 65]);
  if (!title || /^(?:mp3|audio|track|sample|file)(?:\s+\d+)?$/i.test(title)) return `${category === 'original' ? 'Original' : 'Cover'} audio ${index + 1}`;
  return title;
}

export function cleanMusicianAudioLists(musician = {}) {
  const result = {};
  for (const field of audioFields) {
    if (!Array.isArray(musician[field])) continue;
    result[field] = musician[field].map((item, index) => {
      const track = item?.toObject ? item.toObject() : item;
      if (!track || typeof track !== 'object') return track;
      return { ...track, title: cleanAudioTitle(track.title, musician, {category: field === 'originalMp3s' ? 'original' : 'cover', index}) };
    });
  }
  return result;
}
