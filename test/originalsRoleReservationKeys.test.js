import test from 'node:test';
import assert from 'node:assert/strict';
import Future from '../models/originalRoleReservationModel.js';

test('advance places derive their lookup key from the current role name when created or renamed', async () => {
  const place = new Future({ projectId: '111111111111111111111111', musicianId: '222222222222222222222222', roleName: 'Bass guitar', roleKey: 'bass guitar – old performance description', seatNumber: 1 });
  await place.validate(); assert.equal(place.roleKey, 'bass guitar');
  place.roleName = 'Piano / keys'; await place.validate(); assert.equal(place.roleKey, 'piano / keys');
});
test('a missing derived key is filled without changing consent, place state or seat', async () => {
  const place = new Future({ projectId: '111111111111111111111111', musicianId: '222222222222222222222222', roleName: 'Guitar', seatNumber: 2, agreementAcceptanceId: '333333333333333333333333' });
  await place.validate(); assert.equal(place.roleKey, 'guitar'); assert.equal(place.state, 'waiting'); assert.equal(place.seatNumber, 2); assert.equal(String(place.agreementAcceptanceId), '333333333333333333333333');
});
