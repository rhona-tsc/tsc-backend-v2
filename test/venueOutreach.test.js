import test from 'node:test';
import assert from 'node:assert/strict';
import { venueEmailHash, venuePreferencesUrl, verifyVenuePreferencesToken, validateVenuePreferences, getVenueEmailPreferences } from '../services/venueEmailPreferences.js';
import { postGigDecision, postGigMessage, runVenuePostGig } from '../services/venuePostGig.js';
import { calculateVenueReferral } from '../services/venueReferralEconomics.js';
import { venueInvitation } from '../services/venueInvitation.js';
import { validateVenueSubmission } from '../services/venueSelfService.js';
import express from 'express';
import preferencesRouter from '../routes/venueEmailPreferencesRoutes.js';
import Preferences from '../models/venueEmailPreferenceModel.js';

test('preferences links have separate purpose, contain no address and cannot serve as editing tokens', () => {
  process.env.EMAIL_UNSUBSCRIBE_SECRET = 'test-only-venue-preferences-secret';
  const url = new URL(venuePreferencesUrl('Events@Example.com'));
  assert.equal(verifyVenuePreferencesToken(url.searchParams.get('token')), venueEmailHash('events@example.com'));
  assert.doesNotMatch(url.href, /events@example/i);
  assert.throws(() => verifyVenuePreferencesToken('invalid-token'));
  assert.throws(() => validateVenuePreferences({ recommendedSupplier: 'false', venueUpdates: true }));
  assert.deepEqual(validateVenuePreferences({ recommendedSupplier: false, venueUpdates: false }), { recommendedSupplier: false, venueUpdates: false });
});
test('an opted-out address stays suppressed in either category, independently', async () => {
  const repository = { findOne: () => ({ lean: async () => ({ recommendedSupplier: false, venueUpdates: true }) }) };
  assert.deepEqual(await getVenueEmailPreferences('events@example.com', repository), { recommendedSupplier: false, venueUpdates: true });
});
const now = new Date('2026-12-01T10:00:00Z');
const booking = { eventDateISO: '2026-11-30', bookingStatus: 'active' };
const preferences = { recommendedSupplier: true, venueUpdates: true };
test('post-gig messages exclude cancelled, future, already-claimed and opted-out venues', () => {
  assert.equal(postGigDecision({ venue: {}, booking, preferences, now }).send, true);
  assert.equal(postGigDecision({ venue: { claimedAt: now }, booking, preferences, now }).send, false);
  assert.equal(postGigDecision({ venue: {}, booking: { ...booking, eventDateISO: '2026-12-01' }, preferences, now }).send, false);
  assert.equal(postGigDecision({ venue: {}, booking: { ...booking, bookingStatus: 'cancelled' }, preferences, now }).send, false);
  assert.equal(postGigDecision({ venue: {}, booking, preferences: { ...preferences, venueUpdates: false }, now }).send, false);
  for (const venue of [{ partnershipStatus: 'recommended' }, { partnershipStatus: 'preferred' }, { partnershipStatus: 'declined' }]) assert.equal(postGigDecision({ venue, booking, preferences, now }).includePartnership, false);
  assert.equal(postGigDecision({ venue: {}, booking, preferences: { ...preferences, recommendedSupplier: false }, now }).includePartnership, false);
});
test('disabled post-gig worker cannot write or send without activation', async () => {
  const previous = process.env.VENUE_POST_GIG_ENABLED;delete process.env.VENUE_POST_GIG_ENABLED;
  assert.deepEqual(await runVenuePostGig(), { disabled: true });
  if (previous !== undefined) process.env.VENUE_POST_GIG_ENABLED = previous;
});
test('profile-only email contains no supplier offer and uses preference link', () => {
  const venue = { _id: 'example', name: 'Example Hall', rooms: [], visits: [] };
  const email = venueInvitation({ venue, claimLink: '[editing link]', preferencesLink: 'https://example.com/settings', includePartnership: false });
  assert.doesNotMatch(email.text, /commission on bookings|recommended-supplier list/);
  assert.match(email.html, /Manage venue email preferences/);
  assert.match(email.text, /one shared set of current details/);assert.match(email.text, /Dated past visits are kept separately/);
  const gig = postGigMessage({ venue, booking, actName: 'Example Band', claimLink: 'https://example.com/edit', preferencesLink: 'https://example.com/settings', includePartnership: false });
  assert.match(gig.text, /30 November 2026/);assert.doesNotMatch(gig.text, /commission on bookings/);
});
test('social links reject executable URLs and allow several other profiles', () => {
  assert.throws(() => validateVenueSubmission({ socialInstagram: 'javascript:alert(1)' }));
  assert.throws(() => validateVenueSubmission({ socialOther: 'https://safe.example\njavascript:alert(1)' }));
  validateVenueSubmission({ socialOther: 'https://bsky.app/profile/example.com\nhttps://www.pinterest.com/example/' });
});
test('real Kisstory guide example preserves supplier pay and reconciles every penny', () => {
  const result = calculateVenueReferral({ supplierCost: 1965, websitePrice: 2514, clientDiscountPercent: 10, venueCommissionPercent: 10 });
  assert.equal(result.clientPays, 2262.60);assert.equal(result.venueEarns, 226.26);assert.equal(result.tscBeforeCosts, 71.34);
  assert.equal(Math.round((result.supplierCost + result.venueEarns + result.tscBeforeCosts) * 100), Math.round(result.clientPays * 100));
  assert.equal(calculateVenueReferral({ supplierCost: 1965, websitePrice: 2514, venueCommissionPercent: 5 }).tscBeforeCosts, 423.30);
  assert.equal(calculateVenueReferral({ supplierCost: 1965, websitePrice: 2514, clientDiscountPercent: 10, venueCommissionPercent: 10, fixedCosts: 100 }).tscAfterEnteredCosts, -28.66);
  assert.throws(() => calculateVenueReferral({ supplierCost: 1, websitePrice: 2, clientDiscountPercent: 101 }));
});
test('preferences HTTP endpoints save both opt-outs only on POST and reject bad tokens', async () => {
  const previousFind = Preferences.findOne, previousSave = Preferences.findOneAndUpdate;
  let record = null, writes = 0;
  Preferences.findOne = () => ({ lean: async () => record });
  Preferences.findOneAndUpdate = async (filter, update) => { writes++;record = update.$set; };
  const app = express();app.use('/preferences', preferencesRouter);
  const server = app.listen(0, '127.0.0.1');await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/preferences`;
  const token = new URL(venuePreferencesUrl('venue@example.com')).searchParams.get('token');
  try {
    assert.equal((await fetch(`${base}?token=${token}`)).status, 200);assert.equal(writes, 0);
    assert.equal((await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token: 'bad', preferences: { recommendedSupplier: false, venueUpdates: false } }) })).status, 400);
    assert.equal(writes, 0);
    assert.equal((await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, preferences: { recommendedSupplier: false, venueUpdates: false } }) })).status, 200);
    const result = await (await fetch(`${base}?token=${token}`)).json();assert.deepEqual(result.preferences, { recommendedSupplier: false, venueUpdates: false });assert.equal(writes, 1);
  } finally { await new Promise(resolve => server.close(resolve));Preferences.findOne = previousFind;Preferences.findOneAndUpdate = previousSave; }
});
test('post-gig dry run cannot write, and a replay cannot send the same visit twice', async () => {
  const oldStart = process.env.VENUE_POST_GIG_START_DATE, oldEnabled = process.env.VENUE_POST_GIG_ENABLED;
  process.env.VENUE_POST_GIG_START_DATE = '2026-11-30';process.env.VENUE_POST_GIG_ENABLED = 'true';
  let writes = 0, emails = 0;const processed = new Set();
  const venue = { _id: 'venue1', name: 'Example Hall', postcode: 'CM1 1AA', publicEmail: 'venue@example.com', visits: [] };
  const event = { ...booking, _id: 'booking1', actName: 'Example Band', address: 'Example Hall, Essex CM1 1AA' };
  const repositories = {
    venues: { find: () => ({ lean: async () => [venue] }), findById: () => ({ lean: async () => venue }), updateOne: async () => { writes++; } },
    claims: { findOne: () => ({ sort: () => ({ lean: async () => null }) }), create: async () => { writes++; } },
    bookings: { find: () => ({ select: () => ({ lean: async () => [event] }) }) },
    acts: { find: () => ({ select: () => ({ lean: async () => [{ _id: 'act1', name: 'Example Band', tscName: 'Example Band', slug: 'example-band' }] }) }) },
    deliveries: { create: async entry => { if (processed.has(entry.bookingId)) throw Object.assign(new Error('duplicate'), { code: 11000 });processed.add(entry.bookingId);writes++;return { ...entry, save: async () => { writes++; } }; } },
    getPreferences: async () => preferences,
  };
  const deliver = async () => { emails++;return { ok: true }; };
  try {
    const preview = await runVenuePostGig({ now, dryRun: true, repositories, deliver });
    assert.equal(preview.results[0].status, 'would_send');assert.equal(writes, 0);assert.equal(emails, 0);
    await runVenuePostGig({ now, repositories, deliver });await runVenuePostGig({ now, repositories, deliver });assert.equal(emails, 1);
  } finally {
    if (oldStart === undefined) delete process.env.VENUE_POST_GIG_START_DATE;else process.env.VENUE_POST_GIG_START_DATE = oldStart;
    if (oldEnabled === undefined) delete process.env.VENUE_POST_GIG_ENABLED;else process.env.VENUE_POST_GIG_ENABLED = oldEnabled;
  }
});
