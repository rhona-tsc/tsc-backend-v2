import Future from '../models/originalRoleReservationModel.js';
import { getOriginalAgreement, requireCurrentOriginalAgreement } from './originalsAgreementService.js';

export const originalAdvanceNeedsAgreement = place => {
  const terms = getOriginalAgreement();
  return place.state === 'awaiting_agreement' || !place.agreementAcceptanceId || place.agreementVersion !== terms.version || place.agreementTextHash !== terms.textHash;
};

// Pending consent is an expression of interest, never a seat. Keep the old
// evidence and renewal route while freeing the unique waiting-seat index.
export async function releaseUnsignedOriginalAdvancePlaces(projectId) {
  const places = await Future.find({ projectId, state: 'waiting' }).sort({ createdAt: 1 }).lean();
  for (const place of places) {
    try {
      await requireCurrentOriginalAgreement({ agreementAcceptanceId: place.agreementAcceptanceId, projectId, musicianId: place.musicianId, roleName: place.roleName });
    } catch (error) {
      if (error.code !== 'ORIGINALS_AGREEMENT_REQUIRED') throw error;
      await Future.updateOne({ _id: place._id, state: 'waiting', agreementAcceptanceId: place.agreementAcceptanceId || null }, { $set: { state: 'awaiting_agreement' } });
    }
  }
}
