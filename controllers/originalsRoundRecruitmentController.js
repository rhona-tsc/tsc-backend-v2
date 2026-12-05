import Round from '../models/originalRoundModel.js';
import { requireOriginalProjectManager } from '../services/originalsAccessService.js';
import { queueOriginalRoundInvitations } from '../services/originalsRoundRecruitmentService.js';

export async function announceCurrentOriginalRound(req, res) {
  try {
    let round = await Round.findById(req.params.roundId).lean();
    if (!round) return res.status(404).json({ success: false, message: 'Recording round not found' });
    const project = await requireOriginalProjectManager(req, res, round.projectId);
    if (!project) return;
    const now = new Date();
    if (round.applicationsClosedAt || project.moderation?.status !== 'approved' || !['live','foundation_open','role_round_open'].includes(project.state) || String(project.currentRoundId) !== String(round._id) || round.type !== 'instrument' || !['open','reopened'].includes(round.state) || (round.closesAt && new Date(round.closesAt) <= now)) return res.status(409).json({ success: false, message: 'Only the current open instrument round can be announced.' });
    // The same round can only request this campaign once, whether selected at
    // opening or later. A pending marker is recovered by the notification worker.
    if (!round.recruitmentEmailRequestedAt) {
      const claimed = await Round.findOneAndUpdate({ _id: round._id, state: { $in: ['open','reopened'] }, recruitmentEmailRequestedAt: null }, { $set: { recruitmentEmailRequestedAt: now, recruitmentEmailPending: true } }, { new: true }).lean();
      round = claimed || await Round.findById(round._id).lean();
    }
    let invitationEmails = { requested: true, totalQueued: round.recruitmentEmailCount || 0, alreadyRequested: true };
    if (round.recruitmentEmailPending) {
      try { invitationEmails = await queueOriginalRoundInvitations({ round, project, now }); }
      catch (error) { invitationEmails = { requested: true, pending: true }; console.error('Current round invitation queue will retry:', error.message); }
    }
    return res.json({ success: true, invitationEmails });
  } catch (error) {
    return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : 'Could not request the round invitations. Refresh and try again.' });
  }
}
