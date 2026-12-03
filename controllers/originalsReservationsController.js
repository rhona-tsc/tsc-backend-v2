import { getOriginalAgreement, recordOriginalAgreement } from "../services/originalsAgreementService.js";
import { activateOriginalRoleReservations, createOriginalRecordingReservation } from "../services/originalsReservationService.js";
import Project from '../models/originalProjectModel.js';
import Round from '../models/originalRoundModel.js';
import Reservation from '../models/originalReservationModel.js';
import Future from '../models/originalRoleReservationModel.js';
import Notification from '../models/originalNotificationModel.js';
import { canManageOriginalProject, getOriginalsUserId } from '../services/originalsPolicyService.js';
import { roleKey, eligibleRoundRoles } from '../services/originalsReservationService.js';
import { releaseUnsignedOriginalAdvancePlaces } from '../services/originalsAdvanceAgreementService.js';
export async function reserveFutureOriginalRole(req, res) {
  try {
    const project = await Project.findById(req.params.id).lean();
    if (!project || !['live','foundation_open','role_round_open','owner_review'].includes(project.state)) return res.status(409).json({ success: false, message: 'This project is not accepting advance reservations' });
    const role = (project.requestedRoles || []).find(item => roleKey(item.name) === roleKey(req.body.roleName));
    if (!role || req.originalMembership?.blockedRoles.includes(roleKey(role.name))) return res.status(403).json({ success: false, message: 'This role is not available to reserve' });
    const round = project.currentRoundId ? await Round.findById(project.currentRoundId).lean() : null;
    if (round && eligibleRoundRoles(round).some(name => roleKey(name) === roleKey(role.name)) && ['open','reopened','review'].includes(round.state)) return res.status(409).json({ success: false, message: 'This role is already in the current round. Use the current round reservation.' });
    const { default: Submission } = await import('../models/originalSubmissionModel.js');
    if (await Submission.exists({ projectId: project._id, roleName: role.name, state: 'accepted' })) return res.status(409).json({ success: false, message: 'This role already has an approved recording' });
    const musicianId = getOriginalsUserId(req.user);
    await releaseUnsignedOriginalAdvancePlaces(project._id);
    const existing = await Future.findOne({ projectId: project._id, musicianId, roleKey: roleKey(role.name), state: 'waiting' }).lean();
    if (existing) return res.status(409).json({ success: false, message: 'You already have an advance place for this role.' });
    const anonymous = req.body.anonymous === true, creditName = String(req.body.creditName || '').trim();
    if (anonymous && !creditName) return res.status(400).json({ success: false, message: 'Enter an artistic name for anonymous credits' });
    const agreement = await recordOriginalAgreement({ input: req.body.agreement, projectId: project._id, projectTitle: project.title, musicianId, roleName: role.name });
    for (let seatNumber = 1; seatNumber <= 3; seatNumber++) {
      try {
        const reservation = await Future.create({ projectId: project._id, musicianId, roleName: role.name, roleKey: roleKey(role.name), seatNumber, anonymous, creditName, agreementAcceptanceId: agreement._id, agreementVersion: agreement.version, agreementTextHash: agreement.textHash });
        // Share the plan version with role edits: either this hold protects
        // the role from removal, or a concurrent removal cancels this hold.
        const plan = await Project.updateOne({ _id: project._id, currentRoundId: project.currentRoundId, state: project.state, 'requestedRoles.name': role.name }, { $inc: { __v: 1 } });
        if (!plan.matchedCount) {
          await Future.updateOne({ _id: reservation._id, state: 'waiting' }, { $set: { state: 'cancelled' } });
          return res.status(409).json({ success: false, message: 'The project round or parts have changed. Refresh before reserving.' });
        }
        return res.status(201).json({ success: true, reservation });
      } catch (error) { if (error.code !== 11000) throw error; }
    }
    return res.status(409).json({ success: false, message: 'All three advance places for this role are reserved' });
  } catch (error) { if (error.status) return res.status(error.status).json({ success: false, message: error.message, code: error.code }); console.error('Advance reservation failed:', error); return res.status(500).json({ success: false, message: 'Could not reserve this future role' }); }
}

export async function releaseFutureOriginalRole(req, res) {
  try {
  const musicianId = getOriginalsUserId(req.user);
  const pendingStates = { $in: ['waiting', 'awaiting_agreement'] };
  const own = await Future.findOne({ _id: req.params.futureId, projectId: req.params.id, musicianId, state: pendingStates }).lean();
  const project = !own && await Project.findById(req.params.id).lean();
  const permission = own ? { musicianId } : project && canManageOriginalProject(project, req.user) ? { assignedByOwner: true } : { musicianId };
  const reservation = await Future.findOneAndUpdate({ _id: req.params.futureId, projectId: req.params.id, ...permission, state: pendingStates }, { $set: { state: 'released' } }, { new: true }).lean();
  if (!reservation) return res.status(409).json({ success: false, message: 'This reservation is no longer waiting. Refresh the project; if its round has opened, release the recording reservation instead.' });
  return res.json({ success: true, reservation });
  } catch { return res.status(500).json({ success: false, message: "Could not release this advance place" }); }
}

export async function releaseOriginalReservation(req, res) {
  try {
    const reservation = await Reservation.findOneAndUpdate({ _id: req.params.reservationId, musicianId: getOriginalsUserId(req.user), state: 'active' }, { $set: { state: 'released', slotHeld: false, extensionRequest: null } }, { new: true }).lean();
    if (!reservation) return res.status(409).json({ success: false, message: 'Only your own unsubmitted recording reservation can be released' });
    await Notification.updateMany({ projectId: reservation.projectId, recipientMusicianId: reservation.musicianId, template: 'originals_reserved_round_open', 'payload.reservationId': String(reservation._id), state: 'queued' }, { $set: { state: 'cancelled' } }).catch(error => console.error('Released reservation email cancellation will be rechecked at delivery:', error));
    return res.json({ success: true, reservation });
  } catch (error) { console.error('Release reservation failed:', error); return res.status(500).json({ success: false, message: 'Could not release this reservation' }); }
}

// The same protected project scope applies to invited participants and preview users.
export function getOriginalReservationAgreements(_req, res) {
  res.set('Cache-Control', 'no-store');
  return res.json({ success: true, agreements: ['contributor', 'mix', 'master'].map(type => getOriginalAgreement(type)) });
}

export async function renewFutureOriginalAgreement(req, res) {
  try {
    const musicianId = getOriginalsUserId(req.user);
    const existing = await Future.findOne({ _id: req.params.futureId, projectId: req.params.id, musicianId, state: { $in: ['waiting', 'awaiting_agreement'] } }).lean();
    if (!existing) return res.status(409).json({ success: false, message: 'This advance place is no longer waiting. Refresh the project.' });
    const project = await Project.findById(req.params.id).lean();
    if (!project || !['live','foundation_open','role_round_open','owner_review'].includes(project.state) || !(project.requestedRoles || []).some(role => roleKey(role.name) === roleKey(existing.roleName)) || req.originalMembership?.blockedRoles.includes(roleKey(existing.roleName))) return res.status(409).json({ success: false, message: 'This part is no longer available to reserve.' });
    const { default: Submission } = await import('../models/originalSubmissionModel.js');
    if (await Submission.exists({ projectId: project._id, roleName: existing.roleName, state: 'accepted' })) return res.status(409).json({ success: false, message: 'This part already has an approved recording.' });
    await releaseUnsignedOriginalAdvancePlaces(project._id);
    const agreement = await recordOriginalAgreement({ input: req.body.agreement, projectId: req.params.id, projectTitle: project?.title || '', musicianId, roleName: existing.roleName });
    const round = project.currentRoundId ? await Round.findById(project.currentRoundId).lean() : null;
    if (round && eligibleRoundRoles(round).some(role => roleKey(role) === roleKey(existing.roleName))) {
      // Claim against a simultaneous withdrawal before allocating a real seat.
      const claimed = await Future.findOneAndUpdate({ _id: existing._id, musicianId, state: { $in: ['waiting', 'awaiting_agreement'] } }, { $set: { state: 'activated', agreementAcceptanceId: agreement._id, agreementVersion: agreement.version, agreementTextHash: agreement.textHash } }, { new: true }).lean();
      if (!claimed) return res.status(409).json({ success: false, message: 'This interest has changed. Refresh before requesting a place.' });
      try {
        const { reservation: recording } = await createOriginalRecordingReservation({ round, musicianId, roleName: existing.roleName, anonymous: existing.anonymous, creditName: existing.creditName, agreementAcceptanceId: agreement._id, futureReservationId: existing._id });
        await Future.updateOne({ _id: existing._id, state: 'activated', activeReservationId: null }, { $set: { activeReservationId: recording._id } });
        return res.json({ success: true, reservation: { ...claimed, activeReservationId: recording._id }, recordingReservation: recording });
      } catch (error) {
        await Future.updateOne({ _id: existing._id, state: 'activated', activeReservationId: null }, { $set: { state: 'awaiting_agreement' } });
        throw error;
      }
    }
    // Retain the old acceptance in the append-only evidence collection.
    let reservation;
    for (let seatNumber = 1; seatNumber <= 3; seatNumber++) {
      try {
        reservation = await Future.findOneAndUpdate({ _id: existing._id, musicianId, state: { $in: ['waiting', 'awaiting_agreement'] } }, { $set: { state: 'waiting', seatNumber, agreementAcceptanceId: agreement._id, agreementVersion: agreement.version, agreementTextHash: agreement.textHash } }, { new: true }).lean();
        break;
      } catch (error) { if (error.code !== 11000) throw error; }
    }
    if (!reservation) return res.status(409).json({ success: false, message: 'No advance place is available, or this interest has changed. Refresh to check the current places.' });
    if (!reservation) return res.status(409).json({ success: false, message: 'This place has changed. Refresh the project.' });
    if (project && round) await activateOriginalRoleReservations({ project, round });
    return res.json({ success: true, reservation });
  } catch (error) { return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : 'Could not save agreement acceptance', code: error.code }); }
}
