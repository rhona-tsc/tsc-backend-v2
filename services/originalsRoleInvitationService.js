import Round from '../models/originalRoundModel.js';
import Reservation from '../models/originalReservationModel.js';
import Submission from '../models/originalSubmissionModel.js';
import { originalInstrumentFilter } from './originalsMusicianDirectoryService.js';
import { planOriginalsLaunchAudience } from './originalsLaunchAudienceService.js';
import { loadOriginalMembership, originalParticipation } from './originalsMembershipService.js';

export async function originalRoleInvitationEligible({ job, project, musicianRepository, now }) {
  if (!project || !['live','foundation_open','role_round_open'].includes(project.state) || String(project.currentRoundId) !== String(job.roundId)) return false;
  const [round, musician] = await Promise.all([
    Round.findById(job.roundId).lean(),
    musicianRepository.findOne({ _id: job.musicianId, ...originalInstrumentFilter(job.roleName) }).select('_id email firstName role status profileDeletedAt privateTestProfile').lean(),
  ]);
  if (!round || round.applicationsClosedAt || !['open','reopened'].includes(round.state) || round.roleName !== job.roleName || (round.closesAt && new Date(round.closesAt) <= now) || !musician || !planOriginalsLaunchAudience([musician]).recipients.some(m => m.email === job.to)) return false;
  const snapshot = await loadOriginalMembership(project);
  if (originalParticipation(snapshot, job.musicianId, now).blockedRoles.includes(job.roleName.toLowerCase())) return false;
  if (snapshot.reservations.some(r => String(r.roundId) === String(round._id) && String(r.musicianId) === String(job.musicianId) && (r.state === 'submitted' || r.state === 'active' && new Date(r.expiresAt) > now))) return false;
  if (snapshot.submissions.some(s => String(s.musicianId) === String(job.musicianId) && s.roleName?.toLowerCase() === job.roleName.toLowerCase() && ['accepted','submitted'].includes(s.state))) return false;
  const [reservations, failed] = await Promise.all([
    Reservation.find({ roundId: round._id, slotHeld: { $ne: false }, $or: [{ state: 'active', expiresAt: { $gt: now } }, { state: 'submitted' }] }).lean(),
    Submission.find({ roundId: round._id, state: { $in: ['rejected','withdrawn','retracted'] } }).select('reservationId').lean(),
  ]);
  return reservations.filter(r => !failed.some(s => String(s.reservationId) === String(r._id))).length < round.slotLimit;
}
