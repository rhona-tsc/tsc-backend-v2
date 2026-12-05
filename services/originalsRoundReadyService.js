import { createHash } from 'node:crypto';
import Round from '../models/originalRoundModel.js';
import Project from '../models/originalProjectModel.js';
import Reservation from '../models/originalReservationModel.js';
import Submission from '../models/originalSubmissionModel.js';
import Musician from '../models/musicianModel.js';
import Email from '../models/originalProjectEmailModel.js';
import { originalRecordingWindows } from './originalsRoundFairnessService.js';
import { buildOriginalsEmail } from '../utils/originalsEmailTemplate.js';
import { isOriginalsEnabled } from './originalsPolicyService.js';

export const originalRoundReadyKey = (roundId, reservations, submissions = []) => createHash('sha256').update(JSON.stringify([String(roundId), reservations.map(r => [String(r._id), String(r.expiresAt)]).sort(), submissions.filter(s => s.revisionSession?.id).map(s => [String(s._id), s.revisionSession.id]).sort()])).digest('hex');
export function buildOriginalRoundReadyEmail({ project, round, count, firstName }) {
  return buildOriginalsEmail({ subject: `${round.roleName || 'Recording'} windows finished — ${project.title}`, heading: 'Everyone’s recording window has finished', firstName,
    paragraphs: [`Everyone holding a recording place in the ${round.roleName || 'current'} round for “${project.title}” has now submitted, released their place or reached their deadline.`, `${count} submission${count === 1 ? ' is' : 's are'} available to review. ${count ? 'You can now listen to the options and choose the musical direction you would like to take.' : 'You can invite more musicians or reopen applications if you would like another take.'}`, round.applicationsClosedAt ? 'Applications are closed, so no new recording places will be added unless you reopen them.' : 'Applications are still open. You can close them to new applicants before making your selection.'],
    buttonUrl: `https://musicians.thesupremecollective.co.uk/originals/${project._id}#project-review`, buttonLabel: 'Review the round' });
}
export async function originalRoundReadyEligible(job, project, now = new Date()) {
  if (!project || String(project.ownerId) !== String(job.ownerId) || String(project.currentRoundId) !== String(job.roundId)) return false;
  const [round, reservations, submissions] = await Promise.all([Round.findById(job.roundId).lean(), Reservation.find({ roundId: job.roundId }).lean(), Submission.find({ roundId: job.roundId }).lean()]);
  return Boolean(round && ['open','reopened','review'].includes(round.state) && !round.selectionSealedAt && reservations.length && !originalRecordingWindows(reservations, submissions, now).length && originalRoundReadyKey(round._id, reservations, submissions) === job.campaignKey);
}
export async function queueOriginalRoundsReady({ now = new Date() } = {}) {
  if (!isOriginalsEnabled()) return;
  const rounds = await Round.find({ state: { $in: ['open','reopened','review'] }, selectionSealedAt: null }).lean();
  for (const round of rounds) {
    const project = await Project.findOne({ _id: round.projectId, currentRoundId: round._id, 'moderation.status': 'approved', state: { $nin: ['paused','cancelled','archived','approved_master'] } }).lean();
    if (!project) continue;
    const [reservations, submissions] = await Promise.all([Reservation.find({ roundId: round._id }).lean(), Submission.find({ roundId: round._id }).lean()]);
    if (!reservations.length || originalRecordingWindows(reservations, submissions, now).length) continue;
    const owner = await Musician.findById(project.ownerId).select('email firstName').lean();
    const to = owner?.email || project.ownerEmail;
    if (!to) continue;
    const stamp = originalRoundReadyKey(round._id, reservations, submissions);
    try { await Email.updateOne({ eventKey: `round-ready:${round._id}:${stamp}` }, { $setOnInsert: { projectId: project._id, roundId: round._id, ownerId: project.ownerId, kind: 'round_ready', campaignKey: stamp, to, state: 'queued', sendAfter: now, ...buildOriginalRoundReadyEmail({ project, round, firstName: owner?.firstName, count: submissions.filter(s => s.state === 'submitted').length }) } }, { upsert: true }); }
    catch (error) { if (error.code !== 11000) throw error; }
  }
}
