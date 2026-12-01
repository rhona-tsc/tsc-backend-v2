import { buildTscEmailFooter, buildTscEmailFooterText } from '../utils/tscEmailBranding.js';
import { venueCredibilityCopy, venueReferralCopy } from './venuePartnershipCopy.js';
const key = value => String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '').replace(/^the/, '');
const dateLabel = value => new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/London' });
const escapeHtml = value => String(value || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function matchesVenue(venue, name, address = '') {
  const candidate = key(name);
  const names = [venue.name, ...(venue.aliases || [])].map(key).filter(x => x.length > 2);
  const suppliedPostcode = String(address).match(/\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i)?.[0];
  const samePostcode = Boolean(venue.postcode && key(address).includes(key(venue.postcode)));
  if (venue.postcode && suppliedPostcode && key(suppliedPostcode) !== key(venue.postcode)) return false;
  return names.some(x => candidate === x && (x.length > 5 || samePostcode))
    || (samePostcode && names.some(x => x.length > 5 && key(address).includes(x)));
}

export function venueInvitation({ venue, contactName = '', claimLink, upcoming = [], now = new Date(), preferencesLink = '[Your email preferences link]', includePartnership = true }) {
  let past = [...new Map((venue.visits || []).filter(v => v.eventDate && Number.isFinite(new Date(v.eventDate).getTime()) && new Date(v.eventDate) <= now).map(v => {
    const date = new Date(v.eventDate).toISOString().slice(0, 10);
    return [`${date}|${key(v.actName)}`, { date, act: String(v.actName || '').trim() }];
  })).values()].sort((a, b) => b.date.localeCompare(a.date));
  const datesWithActs = new Set(past.filter(v => v.act).map(v => v.date));
  past = past.filter(v => v.act || !datesWithActs.has(v.date));
  const future = upcoming.filter(v => v.status === 'confirmed' && new Date(v.date) > now && matchesVenue(venue, v.venueName, v.venueAddress)).sort((a, b) => new Date(a.date) - new Date(b.date));
  const filming = (venue.filmingHistory || []).filter(x => x.eventDate ? new Date(x.eventDate) <= now : Number.isInteger(x.year) && x.year <= now.getFullYear());
  const blocks = [contactName ? `Hi ${contactName},` : `Hello ${venue.name} team,`,
    `We've included ${venue.name} in The Supreme Collective's Little Black Book of wedding and event venues, and we'd love you to make the listing your own.`,
    `Your listing is completely free and includes a direct link to your official website and enquiry page, helping couples find and contact you directly. There is no charge and no requirement to link back.`];
  if (past.length) blocks.push(`Our records include these previous visits:\n${past.map(v => `• ${dateLabel(v.date)}${v.act ? ` — ${v.act}` : ''}`).join('\n')}`);
  if (/upwaltham/i.test(venue.name)) {
    blocks.push(`We loved filming our bands at Upwaltham Barns in 2023 and 2024. We're big fans of your venue! I still dream about your beautiful walls!`);
    if (includePartnership) blocks.push(`I remember a kind offer from you to keep us as a recommended supplier — we'd love to build that relationship with you.`);
  } else if (filming.length) blocks.push(`We also loved filming our bands at ${venue.name} in ${[...new Set(filming.map(v => v.eventDate ? new Date(v.eventDate).getFullYear() : v.year))].sort().join(' and ')}. We're big fans of the venue!`);
  if (future.length === 1) blocks.push(`We're also due to be back with you on ${dateLabel(future[0].date)}${future[0].actName ? ` with ${future[0].actName}` : ''}.`);
  else if (future.length) blocks.push(`We're also due to be back with you for these confirmed bookings:\n${future.map(v => `• ${dateLabel(v.date)}${v.actName ? ` — ${v.actName}` : ''}`).join('\n')}`);
  if (venue.website || venue.homepageUrl) blocks.push(`We've started with your website link. You're welcome to change it to a specific wedding or events page if that's where you'd prefer couples to arrive.`);
  blocks.push(`You can add a venue photo, description, website link, direct enquiry details and room information using your secure editing link:\n${claimLink}`,
    `These listings draw on event sheets completed by clients, venue staff or myself after conversations with you or our clients. Each room has one shared set of current details, which may combine notes from different events. Please update those details directly; your changes publish as soon as you save. Dated past visits are kept separately. To flag an older note or visit, use the private 'Older notes or visit details to amend' box and include the event date, room and correction. The form does not rewrite original event sheets. Keep your secure link for future updates.`,
    `We find it gives couples extra reassurance to see that the band they like has performed at their venue before. We're already sharing the guide with couples who are looking for venues. In one recent conversation, a client contacted a venue after we shared the guide and continued discussing their shortlist with us.`,
    `We'll also be tagging venues in our social media posts as we share upcoming bookings, gig footage and post-gig reviews, so please look out for those and feel free to engage if you do that kind of thing! We'll be more than happy to return the favour and create buzz for you. You can add your Facebook, Instagram, TikTok, YouTube and other social links to your profile.`,
    ...(includePartnership ? [venueCredibilityCopy, venueReferralCopy] : []),
    `Best wishes,\nRhona\nThe Supreme Collective\nhttps://thesupremecollective.co.uk`,
    `If you'd prefer not to receive recommended-supplier emails and/or venue profile update emails from us, you can untick either option and save your settings here:\n${preferencesLink}`);
  if (venue._id) blocks.splice(3, 0, `View your listing: https://thesupremecollective.co.uk/venues/?venue=${venue._id}`);
  const text = [...blocks, buildTscEmailFooterText()].join('\n\n');
  let html = blocks.map(block => `<p>${escapeHtml(block).replace(/\n/g, '<br>')}</p>`).join('');
  if (/^https?:\/\//.test(claimLink || '')) html = html.replace(escapeHtml(claimLink), `<a href="${escapeHtml(claimLink)}" style="display:inline-block;background:#ff6677;color:#111;padding:12px 20px;border-radius:24px;text-decoration:none;font-weight:bold">Review and update your free listing</a>`);
  if (/^https?:\/\//.test(preferencesLink || '')) html = html.replace(escapeHtml(preferencesLink), `<a href="${escapeHtml(preferencesLink)}">Manage venue email preferences</a>`);
  if (venue._id) { const url = `https://thesupremecollective.co.uk/venues/?venue=${venue._id}`;html = html.replace(escapeHtml(url), `<a href="${escapeHtml(url)}">View your venue profile</a>`); }
  html = `<div style="max-width:720px;margin:0 auto;padding:24px 16px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.7;color:#222;">${html}${buildTscEmailFooter({ audience: 'venue' })}</div>`;
  return { subject: `Your complimentary venue listing — ${venue.name}`, text, html, pastVisits: past, upcomingVisits: future, filmingVisits: filming };
}
