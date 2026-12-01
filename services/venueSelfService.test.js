import test from 'node:test';
import assert from 'node:assert/strict';
import { publishVenueSubmission } from './venueSelfService.js';
import { venueInvitation, matchesVenue } from './venueInvitation.js';

const makeVenue = () => ({ name: 'Example Hall', address: 'Example Hall, Essex CM1 1AA', postcode: 'CM1 1AA', normalizedKey: 'stable-key', partnershipStatus: 'recommended', rooms: [{ _id: 'room1', name: 'Ballroom', notes: 'Historical source note', soundLimitations: 'Old wording' }], contacts: [{ private: true }], visits: [{ eventDate: '2023-06-03', actName: 'Test Band', clientName: 'Private client' }], sources: [{ sourceId: 'original' }] });
test('secure venue submission publishes public changes and preserves operational/history fields and supplier relationship', () => {
  const venue = makeVenue();const claim = { contactEmail: 'events@examplehall.co.uk', partnershipInterest: true };const now = new Date('2026-11-30T12:00:00Z');
  publishVenueSubmission(venue, claim, { website: 'https://examplehall.co.uk', rooms: [{ _id: 'room1', name: 'Main Ballroom', soundLimitations: 'Updated by venue' }], contacts: [], visits: [], normalizedKey: 'other' }, now);
  assert.equal(venue.website, 'https://examplehall.co.uk');assert.equal(venue.rooms[0].notes, 'Historical source note');assert.equal(venue.visits.length, 1);assert.equal(venue.contacts.length, 1);assert.equal(venue.normalizedKey, 'stable-key');assert.equal(venue.partnershipStatus, 'recommended');assert.equal(claim.status, 'approved');assert.equal(claim.previousPublicSnapshot.rooms[0].soundLimitations, 'Old wording');assert.equal(claim.publishedAt, now);
});
test('rejects another venue room ID before changing anything', () => {
  const venue = makeVenue();assert.throws(() => publishVenueSubmission(venue, {}, { name: 'Changed', rooms: [{ _id: 'foreign', name: 'Other' }] }));assert.equal(venue.name, 'Example Hall');
});
test('rejects unsafe website schemes and invalid public emails', () => {
  assert.throws(() => publishVenueSubmission(makeVenue(), {}, { website: 'javascript:alert(1)' }));assert.throws(() => publishVenueSubmission(makeVenue(), {}, { publicEmail: 'not-an-email' }));
});
test('partial edits preserve other public fields', () => {
  const venue = makeVenue();publishVenueSubmission(venue, {}, { publicDescription: 'Updated description' });assert.equal(venue.address, 'Example Hall, Essex CM1 1AA');assert.equal(venue.rooms.length, 1);
});
test('venue matching does not confuse same postcode or similarly named properties', () => {
  assert.equal(matchesVenue(makeVenue(), 'Another Hall', 'Another Hall, Essex CM1 1AA'), false);
  assert.equal(matchesVenue({ name: 'The Warren', postcode: 'BR2 7AL' }, 'The Warren Estate', 'The Warren Estate, Essex CM9 6RW'), false);
  assert.equal(matchesVenue(makeVenue(), 'Example Hall', 'Example Hall, Essex CM1 1AA'), true);
});
test('invitation uses past acts, confirmed venue-matched future dates, free website link and no client details', () => {
  const venue = makeVenue();venue.visits.push({ eventDate: '2027-01-01', actName: 'Unconfirmed future act' });
  const email = venueInvitation({ venue, claimLink: '[secure link]', now: new Date('2026-11-30'), upcoming: [{ status: 'confirmed', venueName: 'Example Hall', venueAddress: 'Example Hall, Essex CM1 1AA', date: '2026-12-12', actName: 'Next Band' }, { status: 'cancelled', venueName: 'Example Hall', date: '2026-12-14', actName: 'Cancelled Band' }] });
  assert.match(email.text, /3 June 2023 — Test Band/);assert.match(email.text, /12 December 2026 with Next Band/);assert.match(email.text, /no requirement to link back/);assert.doesNotMatch(email.text, /Private client|Unconfirmed future act|Cancelled Band/);
});
test('filming is described separately from performances and email HTML escapes venue text', () => {
  const email = venueInvitation({ venue: { name: 'Upwaltham Barns <test>', visits: [], filmingHistory: [{ eventDate: '2024-04-03' }, { eventDate: '2024-04-04' }] }, claimLink: '[link]', now: new Date('2026-11-30') });
  assert.match(email.text, /filming our bands/);assert.match(email.text, /2023 and 2024/);assert.doesNotMatch(email.text, /previous visits/);assert.match(email.html, /&lt;test&gt;/);
});
test('an unnamed duplicate visit is omitted when a named performance exists on that date', () => {
  const venue = makeVenue();venue.visits.push({ eventDate: '2023-06-03', actName: '' });
  const email = venueInvitation({ venue, claimLink: '[link]', now: new Date('2026-11-30') });
  assert.equal(email.pastVisits.length, 1);assert.equal(email.pastVisits[0].act, 'Test Band');
});
