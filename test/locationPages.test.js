import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLocationPages, canonicalCounty, reviewCounty } from '../services/locationPageService.js';
test('county aliases combine London without guessing missing locations', () => {
  assert.equal(canonicalCounty('South west London'), 'London');
  assert.equal(canonicalCounty(' Greater London '), 'London');
  assert.equal(canonicalCounty(''), '');
  assert.equal(canonicalCounty('west sussex'), 'West Sussex');
  assert.equal(canonicalCounty('North Yorkshire'), 'North Yorkshire');
  assert.equal(canonicalCounty('South Yorkshire'), '');
  assert.equal(reviewCounty('London Road, Essex'), '');
});
test('priority counties use URL-safe keys and keep Sussex counties separate', () => {
  const data = buildLocationPages([], [], [{ _id: 'e', name: 'East Hall', county: 'East Sussex', photoUrl: 'https://images.example/east-hall.jpg', photoAlt: 'East Hall exterior' }, { _id: 'w', name: 'West Hall', county: 'West Sussex' }]);
  assert.equal(Object.keys(data).length, 12);
  assert.equal(data['north-yorkshire'].county, 'North Yorkshire');
  assert.equal(data['west-sussex'].venues[0].name, 'West Hall');
  assert.equal(data['east-sussex'].venues[0].name, 'East Hall');
  assert.equal(data['east-sussex'].venues[0].photoUrl, 'https://images.example/east-hall.jpg');
  assert.equal(data['east-sussex'].venues[0].photoAlt, 'East Hall exterior');
});
test('only confirmed originals affect ranking, not deputies or shared admin contacts', () => {
  const musicians = [{ _id: 'm1', email: 'a@example.test', firstName: 'Alice', lastName: 'Smith', address: { county: 'Essex', postcode: 'PRIVATE' } }];
  const make = (id, member) => ({ _id: id, slug: id, tscName: id, lineups: [{ bandMembers: [member] }] });
  const acts = [make('a', { email: 'a@example.test', firstName: 'Wrong', lastName: 'Name', postCode: 'CM19' }), make('b', { firstName: 'Alice', lastName: 'Smith', email: 'a@example.test' }), make('c', { deputies: [{ musicianId: 'm1' }] }), make('d', { musicianId: 'm1' })];
  const data = buildLocationPages(acts, musicians, []);
  assert.deepEqual(data.essex.bands.filter(b => b.hasLocalOriginal).map(b => b.id), ['b', 'd']);
  assert.ok(!JSON.stringify(data).includes('a@example.test'));
  assert.ok(!JSON.stringify(data).includes('PRIVATE'));
});
test('reviews require verification and a county match; duplicates and emails are excluded', () => {
  const review = { verified: true, eventLocation: 'Kent', comment: 'Wonderful band and evening.', clientFirstName: 'Sam', clientEmail: 'private@example.test' };
  const acts = [{ _id: 'a', tscName: 'Band', slug: 'band', lineups: [], reviews: [review, review, { ...review, verified: false, comment: 'Not approved' }, { ...review, comment: 'Contact private@example.test' }] }];
  const data = buildLocationPages(acts, [], [{ _id: 'v', name: 'Example Hall', county: 'Kent' }, { _id: 'p', name: 'Private home', county: 'Kent' }]);
  assert.equal(data.kent.reviews.length, 1);
  assert.equal(data.kent.venues.length, 1);
  assert.ok(!JSON.stringify(data).includes('private@example.test'));
  assert.equal(data.essex.reviews.length, 0);
});

test('county cards and venue examples exclude venues removed from public listings', () => {
  const data = buildLocationPages([], [], [
    { _id: 'visible', name: 'Open Hall', county: 'Greater London' },
    { _id: 'removed', name: 'Dulwich College', county: 'Greater London', publicListingSuppressed: true,
      visits: [{ actName: 'Band', eventDate: '2025-01-01' }] },
  ]);
  assert.deepEqual(data.london.venues.map(venue => venue.id), ['visible']);
  assert.ok(!JSON.stringify(data).includes('Dulwich College'));
});

test('county database query excludes suppressed venues and preserves their visibility flag', async () => {
  const { default: Act } = await import('../models/actModel.js');
  const { default: Musician } = await import('../models/musicianModel.js');
  const { default: Venue } = await import('../models/venueModel.js');
  const { getLocationPages } = await import('../services/locationPageService.js');
  const originals = [Act.find, Musician.find, Venue.find];
  let filter, projection;
  Act.find = Musician.find = () => ({ select: () => ({ lean: async () => [] }) });
  Venue.find = query => {
    filter = query;
    return { select: fields => { projection = fields; return { lean: async () => [] }; } };
  };
  try {
    await getLocationPages();
    assert.deepEqual(filter, { publicListingSuppressed: { $ne: true } });
    assert.ok(projection.split(' ').includes('publicListingSuppressed'));
  } finally {
    [Act.find, Musician.find, Venue.find] = originals;
  }
});
