import Submission from '../models/originalSubmissionModel.js';
import Reservation from '../models/originalReservationModel.js';
import { requireOriginalProjectManager } from '../services/originalsAccessService.js';
import { originalReviewStatus } from '../services/originalsReviewService.js';

export async function getOriginalReviewStatus(req, res) {
  try {
    const project = await requireOriginalProjectManager(req, res, req.params.id);
    if (!project) return;
    const [submissions, reservations] = await Promise.all([Submission.find({ projectId: project._id }).select('_id revision state revisionRequest revisionSession').lean(), Reservation.find({ projectId: project._id }).select('state slotHeld expiresAt').lean()]);
    res.set('Cache-Control', 'no-store');
    return res.json({ success: true, ...originalReviewStatus(submissions, reservations) });
  } catch { return res.status(500).json({ success: false, message: 'Could not refresh submissions awaiting review' }); }
}
