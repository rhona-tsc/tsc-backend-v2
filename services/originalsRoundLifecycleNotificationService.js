import crypto from 'node:crypto';
import Round from '../models/originalRoundModel.js';
import Reservation from '../models/originalReservationModel.js';
import Invitation from '../models/originalInvitationModel.js';
import Project from '../models/originalProjectModel.js';
import Musician from '../models/musicianModel.js';
import Notification from '../models/originalNotificationModel.js';
import Submission from '../models/originalSubmissionModel.js';
import { isOriginalsEnabled, isOriginalRoundExpired } from './originalsPolicyService.js';
import { eligibleRoundRoles, roleKey } from './originalsReservationService.js';
import { loadOriginalMembership, originalParticipation } from './originalsMembershipService.js';
import sendEmail from '../utils/sendEmail.js';
import { buildOriginalsEmail } from '../utils/originalsEmailTemplate.js';

const invitationMonitorEmail = 'hello@thesupremecollective.co.uk';

export const buildOriginalRoundClosedEmail = ({ project, roleNames, firstName = 'there' }) => buildOriginalsEmail({
  subject: `Thank you for being part of ${project.title}`, heading: 'Thank you for being part of this round', firstName,
  paragraphs: [`Thank you for the time, care and interest you’ve put into the ${roleNames.join(', ')} round for “${project.title}”. We know recording takes effort, and we really appreciate you giving this project your time.`, 'The owner has chosen another contribution for this stage and the project is moving to its next round. Your place in this recording round is now complete.', 'Your unselected recordings remain yours and won’t be used in the project. Any contribution already accepted, or another role you still hold, is unaffected. If you don’t have another place or accepted contribution in this project, access to its workspace and chat ends with this round.', 'We’d love you to keep an eye on the other Originals projects and join another collaboration that feels like a good fit. Thank you again for being part of it.'],
  buttonUrl: 'https://musicians.thesupremecollective.co.uk/originals', buttonLabel: 'Explore other Originals projects',
});
export const buildOriginalSubmissionNotSelectedEmail = ({ project, submission, firstName = 'there' }) => buildOriginalsEmail({
  subject: `Thank you for your ${submission.roleName} recording — ${project.title}`, heading: 'Thank you for sharing your recording', firstName,
  paragraphs: [`Thank you for the time and creativity you put into your ${submission.roleName} recording for “${project.title}”. We really appreciate you getting involved and sharing your take with the project.`, 'The owner hasn’t selected this submission for the song. We know that can be disappointing after putting time into a recording, and we’re grateful for the work you’ve shared.', ...(submission.decisionNote ? [`A note from the project owner:\n${submission.decisionNote}`] : []), 'Your unselected recordings remain yours and won’t be used in the project. Any other contribution already accepted, or another role you hold, is unaffected.', 'We’d love to see you involved in another Originals collaboration. You can explore the current projects below, and thank you again for taking part.'],
  buttonUrl: 'https://musicians.thesupremecollective.co.uk/originals', buttonLabel: 'Explore other Originals projects',
});
export const buildOriginalPrivateInvitationEmail = ({ project, invitation, firstName = 'there' }) => {
  const url = `${String(process.env.ADMIN_FRONTEND_URL || 'https://admin.thesupremecollective.co.uk').replace(/\/$/, '')}/originals/${encodeURIComponent(String(project._id))}#project-roles`;
  return buildOriginalsEmail({
    subject: `You are invited for ${invitation.roleName}: ${project.title}`, heading: 'You’re invited to join a project', firstName,
    paragraphs: [`You have been invited for ${invitation.roleName} on “${project.title}”.`, 'Read the guidance and accept the contributor agreement to reserve an available recording place. An invitation alone does not reserve a slot.', ...(invitation.message ? [`A message for you:\n${invitation.message}`] : [])],
    buttonUrl: url,
  });
};

async function queue(record, now) {
  try { await Notification.updateOne({ recipientMusicianId: record.recipientMusicianId, eventKey: record.eventKey }, { $setOnInsert: { ...record, channels: ['email'], state: 'queued', sendAfter: now } }, { upsert: true }); }
  catch (error) { if (error.code !== 11000) throw error; }
}

export async function deliverOriginalRoundLifecycleNotifications({ emailSender = sendEmail, now = new Date(), limit = 50, env = process.env } = {}) {
  if (!isOriginalsEnabled(env)) return;
  const closed = await Round.find({ closureNotificationsPending: true }).limit(limit).lean();
  for (const round of closed) {
    if (round.state === 'closed' && round.closeReason === 'next_round_opened') {
      const reservations = await Reservation.find({ roundId: round._id, endedByRoundAdvance: true, roundAdvanceClosedAt: round.closedAt }).lean();
      const recipients = new Map();
      for (const reservation of reservations) {
        const id = String(reservation.musicianId);
        recipients.set(id, [...new Set([...(recipients.get(id) || []), reservation.roleName])]);
      }
      for (const [id, roleNames] of recipients) await queue({ projectId: round.projectId, recipientMusicianId: id,
        eventKey: `round-closed:${round._id}:${new Date(round.closedAt).toISOString()}`, template: 'originals_round_closed', payload: { roundId: String(round._id), closedAt: new Date(round.closedAt).toISOString(), roleNames } }, now);
    }
    await Round.updateOne({ _id: round._id, closedAt: round.closedAt }, { $set: { closureNotificationsPending: false } });
  }
  const invitations = await Invitation.find({ emailPending: true }).limit(limit).lean();
  for (const invitation of invitations) {
    await queue({ projectId: invitation.projectId, recipientMusicianId: invitation.invitedMusicianId,
      eventKey: `invitation:${invitation._id}:created`, template: 'originals_private_invitation', payload: { invitationId: String(invitation._id), roundId: String(invitation.roundId) } }, now);
    await Invitation.updateOne({ _id: invitation._id }, { $set: { emailPending: false } });
  }
  for (let index = 0; index < limit; index++) {
    const leaseToken = crypto.randomUUID();
    const job = await Notification.findOneAndUpdate({ template: { $in: ['originals_round_closed', 'originals_private_invitation', 'originals_submission_not_selected'] }, $or: [{ state: 'queued', sendAfter: { $lte: now } }, { state: 'sending', leaseExpiresAt: { $lte: now } }] }, { $set: { state: 'sending', leaseToken, leaseExpiresAt: new Date(now.getTime() + 300000) }, $inc: { attempts: 1 } }, { new: true }).lean();
    if (!job) break;
    const filter = { _id: job._id, state: 'sending', leaseToken };
    try {
      const project = await Project.findById(job.projectId).lean();
      const recipient = await Musician.findById(job.recipientMusicianId).select('email firstName').lean();
      let round = job.payload.roundId ? await Round.findById(job.payload.roundId).lean() : null;
      let eligible = project && recipient?.email && !['cancelled', 'archived'].includes(project.state);
      let message;
      if (job.template === 'originals_submission_not_selected') {
        const submission = await Submission.findById(job.payload.submissionId).lean();
        eligible = eligible && submission && String(submission.projectId) === String(project._id) && String(submission.musicianId) === String(job.recipientMusicianId) && submission.state === 'rejected' && Number(submission.revision || 1) === Number(job.payload.revision);
        if (eligible) message = buildOriginalSubmissionNotSelectedEmail({ project, submission, firstName: recipient.firstName });
      } else if (job.template === 'originals_round_closed') {
        eligible = eligible && round && round.state === 'closed' && round.closeReason === 'next_round_opened' && new Date(round.closedAt).toISOString() === job.payload.closedAt && String(project.currentRoundId) !== String(round._id)
          && await Reservation.exists({ roundId: round._id, musicianId: job.recipientMusicianId, endedByRoundAdvance: true, roundAdvanceClosedAt: round.closedAt });
        if (eligible) message = buildOriginalRoundClosedEmail({ project, roleNames: job.payload.roleNames, firstName: recipient.firstName });
      } else {
        const invitation = await Invitation.findById(job.payload.invitationId).lean();
        // Older queued invitation records did not include roundId in their payload.
        if (invitation && !round) round = await Round.findById(invitation.roundId).lean();
        eligible = eligible && invitation && String(invitation.projectId) === String(project._id) && String(invitation.invitedMusicianId) === String(job.recipientMusicianId)
          && ['pending', 'accepted'].includes(invitation.state) && round && !round.applicationsClosedAt && String(project.currentRoundId) === String(round._id) && ['open', 'reopened'].includes(round.state)
          && (!invitation.expiresAt || new Date(invitation.expiresAt) > now) && !isOriginalRoundExpired(round, now)
          && eligibleRoundRoles(round).some(role => roleKey(role) === roleKey(invitation.roleName));
        if (eligible) eligible = originalParticipation(await loadOriginalMembership(project), job.recipientMusicianId, now).canAccess;
        if (eligible) message = buildOriginalPrivateInvitationEmail({ project, invitation, firstName: recipient.firstName });
      }
      if (!eligible) { await Notification.updateOne(filter, { $set: { state: 'cancelled', leaseExpiresAt: null } }); continue; }
      const bccEnabled = job.template === 'originals_private_invitation' && String(env.ORIGINALS_INVITATION_BCC_ENABLED ?? 'true').trim().toLowerCase() !== 'false';
      const bcc = bccEnabled && recipient.email.trim().toLowerCase() !== invitationMonitorEmail ? invitationMonitorEmail : undefined;
      const result = await emailSender({ musicianPreferences: true, ...(job.template === 'originals_private_invitation' ? { opportunityCategory: 'originals' } : {}), to: recipient.email, ...(bcc ? { bcc } : {}), ...message });
      if (!result?.ok) throw new Error(result?.error || 'Email was not accepted');
      await Notification.updateOne(filter, { $set: { state: result.skipped ? 'cancelled' : 'sent', leaseExpiresAt: null, lastError: '' } });
    } catch (error) {
      await Notification.updateOne(filter, { $set: { state: job.attempts >= 5 ? 'failed' : 'queued', leaseExpiresAt: null, sendAfter: new Date(now.getTime() + 300000), lastError: String(error.message).slice(0, 500) } });
    }
  }
}
