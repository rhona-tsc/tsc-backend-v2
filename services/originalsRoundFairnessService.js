import mongoose from 'mongoose';
import Round from '../models/originalRoundModel.js';
import Project from '../models/originalProjectModel.js';
import Reservation from '../models/originalReservationModel.js';
import Submission from '../models/originalSubmissionModel.js';

const conflict = message => Object.assign(new Error(message), { status: 409 });
export function originalRecordingWindows(reservations = [], submissions = [], now = new Date()) {
  return [...reservations.filter(r => r.slotHeld !== false && r.state === 'active' && new Date(r.expiresAt) > now).map(r => ({ expiresAt: r.expiresAt })),
    ...submissions.filter(s => s.state === 'submitted' && s.revisionSession?.status === 'editing' && new Date(s.revisionSession.expiresAt) > now).map(s => ({ expiresAt: s.revisionSession.expiresAt }))];
}
export async function requireOriginalRecordingWindowsComplete(roundId, { session, now = new Date() } = {}) {
  const [reservations, submissions] = await Promise.all([
    Reservation.find({ roundId, slotHeld: { $ne: false }, state: 'active', expiresAt: { $gt: now } }).session(session || null).lean(),
    Submission.find({ roundId, state: 'submitted', 'revisionSession.status': 'editing', 'revisionSession.expiresAt': { $gt: now } }).session(session || null).lean(),
  ]);
  if (originalRecordingWindows(reservations, submissions, now).length) throw conflict('A musician still has an active recording slot in this round. Wait until everyone has submitted, released their place or reached their recording deadline before accepting a stem or opening the next round.');
}

export async function acceptAfterOriginalRecordingWindows({ roundId, now = new Date(), commit }) {
  const session = await mongoose.startSession();
  try { await session.withTransaction(async () => {
    const round = await Round.findById(roundId).session(session);
    const project = round && await Project.findOne({ _id: round.projectId, currentRoundId: round._id }).session(session);
    if (!project || !['open','reopened','review'].includes(round.state)) throw conflict('Only a submission in the current recording round can be accepted.');
    // Reservations, revisions, extensions, selection and advancement all write
    // this document, so concurrent actions cannot bypass the recording window.
    await Round.updateOne({ _id: round._id }, { $inc: { submissionSerial: 1 }, $set: { applicationsClosedAt: round.applicationsClosedAt || now, selectionSealedAt: now } }, { session });
    await requireOriginalRecordingWindowsComplete(roundId, { session, now });
    await commit(session);
  }); } finally { await session.endSession(); }
}

export async function extendOriginalRecordingWindow({ reservationId, hours, now = new Date() }) {
  const session = await mongoose.startSession(); let result;
  try { await session.withTransaction(async () => {
    const reservation = await Reservation.findById(reservationId).session(session);
    if (!reservation || reservation.extensionRequest?.status !== 'pending' || reservation.slotHeld === false || !['active','submitted'].includes(reservation.state)) throw conflict('This recording place is no longer available for an extension.');
    const round = await Round.findById(reservation.roundId).session(session);
    const project = round && await Project.findOne({ _id: round.projectId, currentRoundId: round._id }).session(session);
    if (!project || round.selectionSealedAt || !['open','reopened','review'].includes(round.state)) throw conflict('Selection has started or this round has closed. Reopen the round before granting another recording window.');
    await Round.updateOne({ _id: round._id }, { $inc: { submissionSerial: 1 } }, { session });
    reservation.extensionRequest.status = 'approved'; reservation.extensionRequest.decidedAt = now; reservation.extensionRequest.hours = hours;
    reservation.extensionCount = (reservation.extensionCount || 0) + 1;
    reservation.expiresAt = new Date(new Date(reservation.expiresAt).getTime() + hours * 3600000);
    await reservation.save({ session }); result = reservation;
  }); return result; } finally { await session.endSession(); }
}
