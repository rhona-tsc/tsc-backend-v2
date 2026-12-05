import mongoose from 'mongoose';
import Project from '../models/originalProjectModel.js';
import Round from '../models/originalRoundModel.js';
import Reservation from '../models/originalReservationModel.js';
import Submission from '../models/originalSubmissionModel.js';
import { originalOwnerDisplayName, isOriginalsEnabled, isOriginalRoundExpired } from '../services/originalsPolicyService.js';

const states = ['live', 'foundation_open', 'role_round_open', 'owner_review', 'arrangement_locked', 'mix_open', 'mix_review', 'master_open', 'master_review', 'credits_confirmation', 'approved_master'];
export const publicOriginalProject = (project, { round, reservations = [], submissions = [] } = {}) => {
  const accepted = new Set(submissions.filter(s => s.state === 'accepted').map(s => s.roleName?.trim().toLowerCase()));
  const failed = new Set(submissions.filter(s => ['rejected','withdrawn','retracted'].includes(s.state)).map(s => String(s.reservationId)));
  const occupied = reservations.filter(r => r.slotHeld !== false && !failed.has(String(r._id)) && (r.state === 'submitted' || r.state === 'active' && new Date(r.expiresAt) > new Date())).length;
  const open = round && !round.applicationsClosedAt && ['open','reopened'].includes(round.state) && !isOriginalRoundExpired(round);
  return {
    _id: project._id, title: project.title, description: project.description, genres: project.genres || [],
    ownerName: originalOwnerDisplayName(project), state: project.state,
    roles: (project.requestedRoles || []).map(role => {
      const complete = accepted.has(role.name.trim().toLowerCase());
      const current = round?.type === 'foundation' ? round.eligibleRoles?.includes(role.name) : round?.roleName === role.name;
      return { name: role.name, recordingOrder: role.recordingOrder ?? null, status: complete ? 'Recording approved' : current && open ? 'Recording round open' : current ? 'Awaiting review' : 'Upcoming part', availablePlaces: !complete && current && open ? Math.max(0, (round.slotLimit || 3) - occupied) : null };
    }),
  };
};
export async function listPublicOriginals(_req, res) {
  try {
  if (!isOriginalsEnabled()) return res.status(404).json({ success: false, message: 'Originals is unavailable' });
  const projects = await Project.find({ 'moderation.status': 'approved', state: { $in: states } }).sort({ publishedAt: -1 }).select('title description genres ownerName ownerAnonymous ownerCreditName state requestedRoles').lean();
  res.set('Cache-Control', 'no-store');
  return res.json({ success: true, projects: projects.map(p => publicOriginalProject(p)) });
  } catch { return res.status(500).json({ success: false, message: 'Could not load Originals projects' }); }
}
export async function getPublicOriginal(req, res) {
  try {
  if (!isOriginalsEnabled() || !mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ success: false, message: 'Project not available' });
  const project = await Project.findOne({ _id: req.params.id, 'moderation.status': 'approved', state: { $in: states } }).lean();
  if (!project) return res.status(404).json({ success: false, message: 'Project not available' });
  const [round, reservations, submissions] = await Promise.all([
    project.currentRoundId ? Round.findById(project.currentRoundId).lean() : null,
    Reservation.find({ roundId: project.currentRoundId }).select('_id state slotHeld expiresAt').lean(),
    Submission.find({ projectId: project._id }).select('roleName state reservationId').lean(),
  ]);
  res.set('Cache-Control', 'no-store');
  return res.json({ success: true, project: publicOriginalProject(project, { round, reservations, submissions }) });
  } catch { return res.status(500).json({ success: false, message: 'Could not load this project' }); }
}
