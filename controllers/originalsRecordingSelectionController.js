import Submission from '../models/originalSubmissionModel.js';
import Event from '../models/originalEventModel.js';
import { requireOriginalProjectManager } from '../services/originalsAccessService.js';
import { getOriginalsUserId } from '../services/originalsPolicyService.js';
import { validateOriginalRecordingSelection } from '../services/originalsRecordingSelectionService.js';

export async function updateOriginalRecordingSelection(req, res) {
  try {
    const submission = await Submission.findById(req.params.submissionId);
    if (!submission || submission.state !== 'accepted' || submission.category !== 'contribution') return res.status(404).json({ success: false, message: 'Approved contribution not found' });
    if (!await requireOriginalProjectManager(req, res, submission.projectId)) return;
    if (submission.revisionSession?.status === 'editing') return res.status(409).json({ success: false, message: 'Wait for the updated submission before changing its recording files.' });
    submission.recordingAssetIds = validateOriginalRecordingSelection(submission, req.body?.recordingAssetIds);
    submission.$where = { state: 'accepted', revision: submission.revision, 'revisionSession.status': { $ne: 'editing' } };
    await submission.save();
    await Event.create({ projectId: submission.projectId, roundId: submission.roundId, type: 'recording_reference_changed', actorId: getOriginalsUserId(req.user), actorRole: req.user?.role || '', metadata: { submissionId: String(submission._id), recordingAssetIds: submission.recordingAssetIds.map(String) } });
    return res.json({ success: true, submission });
  } catch (error) {
    return res.status(error.status || (error.name === 'DocumentNotFoundError' ? 409 : 500)).json({ success: false, message: error.status ? error.message : 'Could not save the recording reference. Refresh and try again.' });
  }
}
