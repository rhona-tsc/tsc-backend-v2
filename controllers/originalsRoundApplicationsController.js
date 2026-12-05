import Round from '../models/originalRoundModel.js';
import Submission from '../models/originalSubmissionModel.js';
import { requireOriginalProjectManager } from '../services/originalsAccessService.js';
import { getOriginalsUserId } from '../services/originalsPolicyService.js';

export async function closeOriginalRoundApplications(req, res) {
  try {
    const round = await Round.findById(req.params.roundId).lean();
    if (!round) return res.status(404).json({ success: false, message: 'Round not found' });
    const project = await requireOriginalProjectManager(req, res, round.projectId);
    if (!project) return;
    if (String(project.currentRoundId) !== String(round._id) || !['open','reopened','review'].includes(round.state)) return res.status(409).json({ success: false, message: 'Only the current recording round can close to new applicants.' });
    if (req.body?.reopen === true) {
      if (round.selectionSealedAt || !['open','reopened'].includes(round.state) || (round.closesAt && new Date(round.closesAt) <= new Date()) || await Submission.exists({ roundId: round._id, state: 'accepted' })) return res.status(409).json({ success: false, message: 'This round has reached selection or its deadline. Use Reopen round if another recording window is needed.' });
      const reopened = await Round.findOneAndUpdate({ _id: round._id, selectionSealedAt: null, state: { $in: ['open','reopened'] } }, { $set: { applicationsClosedAt: null, applicationsClosedBy: null }, $inc: { submissionSerial: 1 } }, { new: true });
      if (!reopened) return res.status(409).json({ success: false, message: 'The round has changed. Refresh and try again.' });
      return res.json({ success: true, round: reopened, message: 'Applications reopened.' });
    }
    const updated = await Round.findOneAndUpdate({ _id: round._id, state: { $in: ['open','reopened','review'] }, applicationsClosedAt: null }, { $set: { applicationsClosedAt: new Date(), applicationsClosedBy: getOriginalsUserId(req.user) }, $inc: { submissionSerial: 1 } }, { new: true });
    return res.json({ success: true, round: updated || round, message: 'Closed to new applicants. Existing recording windows remain open in full.' });
  } catch (error) { return res.status(500).json({ success: false, message: 'Could not close applications. Please try again.' }); }
}
