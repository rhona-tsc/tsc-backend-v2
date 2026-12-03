import { canManageOriginalProject } from './originalsPolicyService.js';
import { addOriginalAssetCredits } from './originalsAssetCreditService.js';
import { getOriginalAgreement } from './originalsAgreementService.js';

const id = value => String(value?._id || value || '');
const roleKey = value => String(value || '').trim().toLowerCase();

export async function addOriginalReservedPlaces({ roles = [], project, reservations = [], futureReservations = [], submissions = [], user, now = new Date() }) {
  // Do not return or even resolve competing identities for a project member.
  const cleanRoles = roles.map(({ reservedPlaces, ...role }) => role);
  if (!canManageOriginalProject(project, user)) return cleanRoles;
  const terms = getOriginalAgreement();
  const places = new Map();
  for (const place of futureReservations) {
    if (!['waiting', 'awaiting_agreement', 'activated'].includes(place.state) || (place.state === 'activated' && place.activeReservationId)) continue;
    places.set(`${roleKey(place.roleName)}:${id(place.musicianId)}`, {
      ...place, status: place.state === 'awaiting_agreement' || !place.agreementAcceptanceId || place.agreementVersion !== terms.version || place.agreementTextHash !== terms.textHash ? 'awaiting_agreement' : 'advance', expectedBy: null,
    });
  }
  for (const place of reservations) {
    if (id(place.roundId) !== id(project.currentRoundId) || place.slotHeld === false) continue;
    const submission = submissions.find(item => id(item.reservationId) === id(place._id));
    if (submission && ['accepted', 'rejected', 'retracted', 'withdrawn'].includes(submission.state)) continue;
    const active = place.state === 'active' && new Date(place.expiresAt) > now;
    if (!active && place.state !== 'submitted') continue;
    places.set(`${roleKey(place.roleName)}:${id(place.musicianId)}`, { ...place, status: active ? 'recording' : 'submitted', expectedBy: active ? new Date(place.expiresAt).toISOString() : null });
  }
  const wantedRoles = new Set(cleanRoles.filter(role => role.timingState !== 'complete').map(role => roleKey(role.name)));
  const selected = [...places.values()].filter(place => wantedRoles.has(roleKey(place.roleName)));
  // Reuse the existing alias/privacy rules: anonymous places never look up or
  // expose a real musician profile, including in the owner's view.
  const credited = await addOriginalAssetCredits({ project, assets: selected.map(place => ({ _id: place._id, ownerId: place.musicianId, reservationId: place._id })), reservations: selected });
  return cleanRoles.map(role => ({ ...role, reservedPlaces: selected.flatMap((place, index) => roleKey(place.roleName) === roleKey(role.name) ? [{
    credit: credited[index].submittedBy,
    status: place.status,
    expectedBy: place.expectedBy,
    seatNumber: place.seatNumber || null,
  }] : []).sort((a, b) => (a.seatNumber || 99) - (b.seatNumber || 99)) }));
}
