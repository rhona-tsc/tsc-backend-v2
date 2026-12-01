import { buildTscEmailFooter, buildTscEmailFooterText } from '../utils/tscEmailBranding.js';
import { venueCredibilityCopy, venueReferralCopy } from './venuePartnershipCopy.js';
import crypto from 'node:crypto';
import Venue from '../models/venueModel.js';
import VenueClaim from '../models/venueClaimModel.js';
import BookingBoardItem from '../models/bookingBoardItem.js';
import Act from '../models/actModel.js';
import Delivery from '../models/venuePostGigDeliveryModel.js';
import { sendEmail } from '../utils/sendEmail.js';
import { matchesVenue } from './venueInvitation.js';
import { createActNameResolver } from './actNameMatching.js';
import { isPublicVenue } from './locationMatching.js';
import { publicActStatuses } from '../utils/publicActStatuses.js';
import { getVenueEmailPreferences, venueEmailHash, venuePreferencesUrl } from './venueEmailPreferences.js';
import { invalidatePublicPerformanceHistory } from './publicPerformanceHistory.js';

const label = date => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/London' });
const escape = text => String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function postGigDecision({ venue, booking, preferences, now = new Date() }) {
  if (booking.bookingStatus === 'cancelled' || booking.cancellation?.cancelledAt) return { send: false, reason: 'cancelled' };
  const today = now.toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(booking.eventDateISO || '') || booking.eventDateISO >= today) return { send: false, reason: 'not_finished' };
  if (venue.claimedAt) return { send: false, reason: 'already_updated_by_venue' };
  if (!preferences.venueUpdates) return { send: false, reason: 'venue_updates_opt_out' };
  return { send: true, includePartnership: preferences.recommendedSupplier && !['recommended', 'preferred', 'declined'].includes(venue.partnershipStatus) };
}
export function postGigMessage({ venue, booking, actName, claimLink, preferencesLink, includePartnership }) {
  const profile = `${String(process.env.FRONTEND_URL || 'https://thesupremecollective.co.uk').replace(/\/+$/, '')}/venues/?venue=${venue._id}`;
  const blocks = [`Hello ${venue.name} team,`, `It was lovely to have ${actName} at ${venue.name} on ${label(booking.eventDateISO)}. We've added this latest performance to your Little Black Book listing:\n${profile}`,
    `If you haven't had a chance to make the listing your own yet, you can add your venue photo, preferred website page and social links, and correct the current room details here:\n${claimLink}`,
    `Your changes publish as soon as you save. For an older event note or visit that needs correcting, tell us its date and room in the private correction-request box.`,
    ...(includePartnership ? [venueCredibilityCopy, venueReferralCopy] : []),
    `Best wishes,\nRhona\nThe Supreme Collective`, `Choose whether to receive recommended-supplier emails and/or venue profile update emails:\n${preferencesLink}`];
  const text = [...blocks, buildTscEmailFooterText()].join('\n\n');
  let html = blocks.map(block => `<p>${escape(block).replace(/\n/g, '<br>')}</p>`).join('');
  for (const url of [profile, claimLink, preferencesLink]) html = html.replace(escape(url), `<a href="${escape(url)}">${url === claimLink ? 'Update your venue listing' : url === preferencesLink ? 'Manage email preferences' : 'View your venue listing'}</a>`);
  html = `<div style="max-width:720px;margin:0 auto;padding:24px 16px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.7;color:#222;">${html}${buildTscEmailFooter({ audience: 'venue' })}</div>`;
  return { subject: `Your venue listing now includes our latest visit — ${venue.name}`, text, html };
}

// A daily event-driven job, deliberately off until its deployment/start date is configured.
// Dry runs do not write visits, access links or delivery records, and never send email.
export async function runVenuePostGig({ now = new Date(), dryRun = false, repositories = {}, deliver = sendEmail } = {}) {
  const { venues: Venues = Venue, claims: Claims = VenueClaim, bookings: Bookings = BookingBoardItem, acts: Acts = Act, deliveries: Deliveries = Delivery, getPreferences = getVenueEmailPreferences } = repositories;
  if (!dryRun && process.env.VENUE_POST_GIG_ENABLED !== 'true') return { disabled: true };
  const start = process.env.VENUE_POST_GIG_START_DATE;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start || '')) return { disabled: true, reason: 'Set an explicit start date to prevent historical bulk emails' };
  if (!dryRun && typeof Deliveries.createIndexes === 'function') await Deliveries.createIndexes();
  const today = now.toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
  const floor = new Date(now.getTime() - 7 * 86400000).toISOString().slice(0, 10);
  const since = start > floor ? start : floor;
  const [venues, bookings, acts] = await Promise.all([
    Venues.find({}).lean(),
    Bookings.find({ eventDateISO: { $gte: since, $lt: today }, bookingStatus: { $ne: 'cancelled' } }).select('_id eventDateISO actName actTscName address bookingStatus cancellation.cancelledAt').lean(),
    Acts.find({ status: { $in: publicActStatuses } }).select('_id name tscName slug').lean(),
  ]);
  const resolve = createActNameResolver(acts);const results = [];
  for (const booking of bookings) {
    if (booking.cancellation?.cancelledAt) continue;
    const matches = venues.filter(v => isPublicVenue(v) && matchesVenue(v, (booking.address || '').split(',')[0], booking.address));
    const act = resolve(booking.actTscName || booking.actName);
    if (matches.length !== 1 || !act?.slug) { results.push({ bookingId: String(booking._id), status: 'held_ambiguous_venue_or_act' });continue; }
    const venue = matches[0];const bookingId = `board:${booking._id}`;
    const access = await Claims.findOne({ venueId: venue._id, status: { $in: ['invited', 'approved'] } }).sort({ updatedAt: -1 }).lean();
    const email = access?.contactEmail || venue.publicEmail;
    const preferences = email ? await getPreferences(email) : { venueUpdates: false, recommendedSupplier: false };
    const decision = postGigDecision({ venue, booking, preferences, now });
    if (dryRun) { results.push({ venueId: String(venue._id), bookingId, status: email ? decision.send ? 'would_send' : decision.reason : 'no_venue_contact', includePartnership: decision.includePartnership || false });continue; }
    // Only public performance facts are appended. Client notes never overwrite the venue's current details.
    const date = new Date(`${booking.eventDateISO}T12:00:00Z`);
    const visitExists = (venue.visits || []).some(v => v.bookingId === bookingId || (v.eventDate && new Date(v.eventDate).toISOString().slice(0, 10) === booking.eventDateISO && resolve(v.actName, v.actId)?.slug === act.slug));
    if (!visitExists) {
      await Venues.updateOne({ _id: venue._id, 'visits.bookingId': { $ne: bookingId } }, { $push: { visits: { bookingId, eventDate: date, actId: String(act._id), actName: act.tscName || act.name } } });
      invalidatePublicPerformanceHistory();
    }
    if (!email || !decision.send) { results.push({ venueId: String(venue._id), status: email ? decision.reason : 'no_venue_contact' });continue; }
    // Recheck immediately before reserving a delivery in case the venue has just claimed or opted out.
    const current = await Venues.findById(venue._id).lean();
    if (!current) continue;
    const currentDecision = postGigDecision({ venue: current, booking, preferences: await getPreferences(email), now });
    if (!currentDecision.send) { results.push({ venueId: String(venue._id), status: currentDecision.reason });continue; }
    const preferencesLink = venuePreferencesUrl(email);
    let delivery;
    try { delivery = await Deliveries.create({ venueId: venue._id, bookingId, emailHash: venueEmailHash(email), state: 'sending' }); }
    catch (err) { if (err.code === 11000) { results.push({ venueId: String(venue._id), status: 'already_processed' });continue; }throw err; }
    try {
      const rawToken = crypto.randomBytes(32).toString('hex');
      await Claims.create({ venueId: venue._id, contactEmail: email, status: 'invited', tokenHash: crypto.createHash('sha256').update(rawToken).digest('hex') });
      const base = String(process.env.FRONTEND_URL || 'https://thesupremecollective.co.uk').replace(/\/+$/, '');
      const message = postGigMessage({ venue, booking, actName: act.tscName || act.name, claimLink: `${base}/venues/claim/${rawToken}/`, preferencesLink, includePartnership: currentDecision.includePartnership });
      const response = await deliver({ to: email, ...message, replyTo: process.env.SMTP_REPLY_TO || 'hello@thesupremecollective.co.uk' });
      delivery.state = response?.ok ? 'sent' : 'failed';delivery.sentAt = response?.ok ? now : undefined;delivery.reason = response?.ok ? '' : 'Email service did not confirm delivery';await delivery.save();
      results.push({ venueId: String(venue._id), status: delivery.state });
    } catch (err) {
      delivery.state = 'uncertain';delivery.reason = 'Needs manual delivery review; no automatic retry';await delivery.save();
      results.push({ venueId: String(venue._id), status: 'uncertain' });
    }
  }
  return { disabled: false, dryRun, results };
}
