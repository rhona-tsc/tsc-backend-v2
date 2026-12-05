import Round from '../models/originalRoundModel.js';
import Project from '../models/originalProjectModel.js';
import Musician from '../models/musicianModel.js';
import Preferences from '../models/musicianEmailPreferenceModel.js';
import Email from '../models/originalProjectEmailModel.js';
import Asset from '../models/originalAssetModel.js';
import { originalInstrumentFilter } from './originalsMusicianDirectoryService.js';
import { planOriginalsLaunchAudience } from './originalsLaunchAudienceService.js';
import { loadOriginalMembership, originalParticipation } from './originalsMembershipService.js';
import { musicianEmailHash } from '../utils/musicianEmailPreferences.js';
import { buildOriginalsEmail } from '../utils/originalsEmailTemplate.js';
import { isOriginalsEnabled } from './originalsPolicyService.js';

export function buildOriginalRoundInvitation({ project, round, firstName, hasGuide }) {
  const url = `https://musicians.thesupremecollective.co.uk/originals/${encodeURIComponent(String(project._id))}`;
  const paragraphs = [`Fancy adding ${round.roleName} to “${project.title}”? This recording round is now open.`, project.description || '', 'Have a listen, check the brief and grab an available place if it feels like your thing. A recording place normally gives you 24 hours once reserved. Sign in or create an account to take part.'];
  const mail = buildOriginalsEmail({ subject: `${round.roleName} wanted — ${project.title}`, heading: 'Fancy playing on this one?', firstName, paragraphs: paragraphs.filter(Boolean), buttonUrl: url, buttonLabel: 'Explore the project & take part' });
  if (hasGuide) {
    const player = '<p style="font-size:16px;line-height:26px;"><strong>Have a listen to the guide</strong></p><audio controls preload="none" src="ORIGINALS_INVITATION_AUDIO_URL"><a href="ORIGINALS_INVITATION_LISTEN_URL">Play the guide</a></audio><p><a href="ORIGINALS_INVITATION_LISTEN_URL" style="color:#111111;">▶ Play the guide in your browser</a></p>';
    // Insert before the project CTA; all project/profile text was escaped by
    // the shared template. The production sender signs the placeholders.
    mail.html = mail.html.replace('<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0;">', `${player}<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0;">`);
    mail.text += '\n\nPlay the guide: ORIGINALS_INVITATION_LISTEN_URL';
  }
  return mail;
}

// A request marker is committed with the new round. Queue writes are idempotent,
// so an interrupted request is repaired by the worker without resending mail.
export async function queueOriginalRoundInvitations({ round, project, now = new Date(), musicianRepository = Musician, preferenceRepository = Preferences, emailRepository = Email, roundRepository = Round, assetRepository = Asset, membershipLoader = loadOriginalMembership }) {
  if (!round.recruitmentEmailPending) return { requested: false, queued: 0 };
  const finish = async count => roundRepository.updateOne({ _id: round._id, recruitmentEmailPending: true }, { $set: { recruitmentEmailPending: false, recruitmentEmailQueuedAt: now, recruitmentEmailCount: count } });
  if (round.applicationsClosedAt || !project || project.moderation?.status !== 'approved' || !['live','foundation_open','role_round_open'].includes(project.state) || String(project.currentRoundId) !== String(round._id) || round.type !== 'instrument' || !['open','reopened'].includes(round.state) || (round.closesAt && new Date(round.closesAt) <= now)) { await finish(0); return { requested: true, queued: 0 }; }
  const snapshot = await membershipLoader(project);
  const failed = new Set(snapshot.submissions.filter(s => ['rejected','withdrawn','retracted'].includes(s.state)).map(s => String(s.reservationId)));
  const occupied = snapshot.reservations.filter(r => String(r.roundId) === String(round._id) && r.slotHeld !== false && !failed.has(String(r._id)) && (r.state === 'submitted' || r.state === 'active' && new Date(r.expiresAt) > now));
  if (occupied.length >= round.slotLimit) { await finish(0); return { requested: true, queued: 0 }; }
  const [musicians, preferences, previous, guide] = await Promise.all([
    musicianRepository.find(originalInstrumentFilter(round.roleName)).select('_id email firstName role status profileDeletedAt privateTestProfile').lean(),
    preferenceRepository.find({}).lean(),
    emailRepository.find({ roundId: round._id, kind: 'role_invitation', state: { $in: ['queued','sending','sent'] } }).select('to eventKey').lean(),
    assetRepository.findOne({ projectId: project._id, kind: 'guide_track', state: 'active', mimeType: /^audio\// }).sort({ createdAt: -1 }).lean(),
  ]);
  const previousEmails = new Set(previous.map(mail => String(mail.to).trim().toLowerCase()));
  const campaignKey = `originals-round-open:${round._id}`;
  let queued = 0;
  for (const recipient of planOriginalsLaunchAudience(musicians, preferences).recipients) {
    if (String(project.ownerId) === recipient.musicianId || previousEmails.has(recipient.email) || occupied.some(r => String(r.musicianId) === recipient.musicianId)
      || snapshot.invitations.some(invite => String(invite.invitedMusicianId) === recipient.musicianId && String(invite.roundId) === String(round._id) && ['pending','accepted'].includes(invite.state) && (!invite.expiresAt || new Date(invite.expiresAt) > now))
      || originalParticipation(snapshot, recipient.musicianId, now).blockedRoles.includes(round.roleName.toLowerCase())
      || snapshot.submissions.some(s => String(s.musicianId) === recipient.musicianId && s.roleName?.toLowerCase() === round.roleName.toLowerCase() && ['accepted','submitted'].includes(s.state))) continue;
    const eventKey = `${campaignKey}:${musicianEmailHash(recipient.email)}`;
    try {
      const result = await emailRepository.updateOne({ eventKey }, { $setOnInsert: { eventKey, campaignKey, kind: 'role_invitation', projectId: project._id, roundId: round._id, roleName: round.roleName, musicianId: recipient.musicianId, to: recipient.email, ...buildOriginalRoundInvitation({ project, round, firstName: recipient.firstName, hasGuide: Boolean(guide) }), state: 'queued', sendAfter: now } }, { upsert: true });
      queued += result?.upsertedCount || 0;
    } catch (error) { if (error.code !== 11000) throw error; }
  }
  const count = await emailRepository.countDocuments({ campaignKey });
  await finish(count);
  return { requested: true, queued, totalQueued: count };
}
export async function reconcileOriginalRoundInvitations() {
  if (!isOriginalsEnabled()) return;
  for (const round of await Round.find({ recruitmentEmailPending: true }).limit(5).lean()) {
    try { await queueOriginalRoundInvitations({ round, project: await Project.findById(round.projectId).lean() }); }
    catch (error) { console.error('Originals round invitation queue will retry:', round._id, error.message); }
  }
}
