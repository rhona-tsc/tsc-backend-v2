export const BAND_SALSA_CAMPAIGN = Object.freeze({
  key: 'band-salsa-latin-deputies',
  actId: '695bd908d487ba9f1bda0873',
  actName: 'Band Salsa',
  title: 'Band Salsa — regular deputy applications',
  roles: ['Vocals', 'Bass', 'Keys', 'Guitar', 'Drums', 'Percussion', 'Saxophone', 'Trumpet'],
});

const clean = (v, max) => typeof v === 'string' ? v.trim().slice(0, max) : '';
export const recruitmentSource = (value) => clean(value, 100).replace(/[^a-z0-9_-]/gi, '').toLowerCase() || 'direct';
export function publicHttpsUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || !url.hostname.includes('.') || /^(localhost|127\.|0\.|10\.|192\.168\.|169\.254\.|\[)/i.test(url.hostname)) return '';
    return url.href;
  } catch { return ''; }
}

export function validateRecruitmentApplication(body = {}, file) {
  let roles = body.roles;
  if (typeof roles === 'string') { try { roles = JSON.parse(roles); } catch { roles = []; } }
  const data = {
    firstName: clean(body.firstName, 100), lastName: clean(body.lastName, 100),
    email: clean(body.email, 254).toLowerCase(), phone: clean(body.phone, 60),
    base: clean(body.base, 200), experience: clean(body.experience, 4000),
    transport: clean(body.transport, 1000), languages: clean(body.languages, 500),
    videoUrl: publicHttpsUrl(clean(body.videoUrl, 2000)),
    roles: [...new Set(Array.isArray(roles) ? roles.filter(r => BAND_SALSA_CAMPAIGN.roles.includes(r)) : [])],
    source: recruitmentSource(body.source), consent: body.consent === true || body.consent === 'true',
  };
  const errors = [];
  if (!data.firstName || !data.lastName) errors.push('Enter your first and last name.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) errors.push('Enter a valid email address.');
  if (!data.roles.length) errors.push('Select at least one role.');
  if (!data.base) errors.push('Tell us your town or city and usual travel area.');
  if (!data.experience) errors.push('Tell us about your salsa/Latin performance experience.');
  if (!data.videoUrl) errors.push('Add a public HTTPS link to a performance video.');
  if (!data.consent) errors.push('Confirm that we may contact you about this application.');
  if (!isRecruitmentPhoto(file)) errors.push('Upload a JPEG, PNG or WebP photo, up to 5 MB.');
  return { data, errors };
}

export function isRecruitmentPhoto(file) {
  const b = file?.buffer;
  if (!Buffer.isBuffer(b) || b.length < 12 || b.length > 5 * 1024 * 1024) return false;
  return (file.mimetype === 'image/jpeg' && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff)
    || (file.mimetype === 'image/png' && b.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])))
    || (file.mimetype === 'image/webp' && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP');
}

// An email match is a staff-review suggestion, never proof of identity or approval.
export function uniqueProfileMatch(matches = []) {
  return matches.length === 1 ? String(matches[0]._id) : null;
}
