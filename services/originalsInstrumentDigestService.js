import Project from '../models/originalProjectModel.js';
import Round from '../models/originalRoundModel.js';
import Musician from '../models/musicianModel.js';
import Preferences from '../models/musicianEmailPreferenceModel.js';
import Email from '../models/originalProjectEmailModel.js';
import Asset from '../models/originalAssetModel.js';
import { instrumentMatchPattern } from './instrumentMatching.js';
import { originalInstrumentFilter } from './originalsMusicianDirectoryService.js';
import { loadOriginalMembership, originalParticipation } from './originalsMembershipService.js';
import { originalRoleInvitationEligible } from './originalsRoleInvitationService.js';
import { planOriginalsLaunchAudience } from './originalsLaunchAudienceService.js';
import { musicianEmailHash } from '../utils/musicianEmailPreferences.js';
import { buildOriginalsEmail, originalsEmailParagraph } from '../utils/originalsEmailTemplate.js';
import { escapeEmailHtml } from '../utils/tscEmailBranding.js';
import { createOriginalsEmailPlaybackToken, originalsEmailPlaybackUrls } from './originalsEmailPlaybackService.js';

export function canonicalOriginalRecruitmentRole(role) {
  const value = String(role || '').trim();
  for (const [label, aliases] of [['Guitar',['Guitar','Classical Guitar']],['Bass',['Bass','Upright Bass','Synth Bass']],['Keys',['Keys']],['Drums',['Drums']]]) {
    if (aliases.some(alias => instrumentMatchPattern(alias).test(value))) return label;
  }
  return value.toLowerCase().replace(/\s+/g,' ');
}
export function buildOriginalInstrumentDigest({ role, firstName, opportunities }) {
  const intro = `Fancy adding ${role.toLowerCase()} to an original song? Here ${opportunities.length === 1 ? 'is a project' : 'are the projects'} looking for your instrument this week.`;
  const text = [intro], html = [originalsEmailParagraph(intro)];
  for (const { project, round, playback } of opportunities) {
    const url = `https://musicians.thesupremecollective.co.uk/originals/${encodeURIComponent(String(project._id))}`;
    const brief = String(project.description || '').slice(0, 500);
    text.push(`${project.title}\nPart: ${round.roleName}\n${brief}\nExplore & join: ${url}${playback ? `\nPlay the guide: ${playback.listenUrl}` : ''}`);
    html.push(`<h2 style="margin:28px 0 10px;font-size:22px;">${escapeEmailHtml(project.title)}</h2>${originalsEmailParagraph(`Part: ${round.roleName}`)}${originalsEmailParagraph(brief)}${playback ? `<audio controls preload="none" src="${escapeEmailHtml(playback.audioUrl)}"></audio><p><a href="${escapeEmailHtml(playback.listenUrl)}">▶ Play the guide</a></p>` : ''}<p><a style="display:inline-block;background:#ff6667;color:#111;padding:12px 18px;border-radius:8px;text-decoration:none;font-weight:bold;" href="${escapeEmailHtml(url)}">Explore this project &amp; take part</a></p>`);
  }
  const outro = 'Have a listen and reserve a place when you’re ready. A recording place normally gives you 24 hours once reserved. This is a collaboration rather than a paid session; accepted contributions receive royalty shares under the project agreements. Sign in or create a musician account to take part.';
  text.push(outro); html.push(originalsEmailParagraph(outro));
  return buildOriginalsEmail({ subject: `${role} wanted — this week’s TSC Originals`, heading: 'Fancy playing on one of these?', firstName, bodyText: text.join('\n\n'), bodyHtml: html.join('\n'), buttonUrl: 'https://musicians.thesupremecollective.co.uk/originals', buttonLabel: 'Explore all Originals projects' });
}

// Delivery rebuilds a digest from only the projects still suitable for this
// recipient. A filled/closed anchor project cannot cancel the other projects.
export async function prepareOriginalInstrumentDigest(job, { projectRepository = Project, musicianRepository = Musician, preferenceRepository = Preferences, assetRepository = Asset, eligible = originalRoleInvitationEligible, now = new Date(), playbackFor = (project, guide) => originalsEmailPlaybackUrls(createOriginalsEmailPlaybackToken({ projectId: project._id, assetId: guide._id, musicianId: job.musicianId })) } = {}) {
  const [musician, preferences] = await Promise.all([musicianRepository.findById(job.musicianId).select('_id email firstName role status profileDeletedAt privateTestProfile').lean(), preferenceRepository.find({}).lean()]);
  if (!musician || !planOriginalsLaunchAudience([musician], preferences).recipients.some(r => r.email === job.to)) return null;
  const opportunities = [];
  for (const item of job.digestProjects || []) {
    const project = await projectRepository.findById(item.projectId).lean();
    if (!project || project.moderation?.status !== 'approved' || String(project.ownerId) === String(job.musicianId)) continue;
    if (!await eligible({ job: { ...job, projectId: item.projectId, roundId: item.roundId, roleName: item.roleName }, project, musicianRepository, now })) continue;
    const guide = await assetRepository.findOne({ projectId: project._id, state: 'active', kind: 'guide_track', mimeType: /^audio\// }).sort({ createdAt: -1 }).lean();
    opportunities.push({ project, round: { _id: item.roundId, roleName: item.roleName }, playback: guide ? playbackFor(project, guide) : null });
  }
  return opportunities.length ? buildOriginalInstrumentDigest({ role: job.roleName, firstName: musician.firstName || 'there', opportunities }) : null;
}

export async function queueOriginalInstrumentDigests({ week, queue = false, now = new Date(), projectRepository = Project, roundRepository = Round, musicianRepository = Musician, preferenceRepository = Preferences, emailRepository = Email, eligible, membershipLoader = loadOriginalMembership } = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(week || '') || new Date(`${week}T12:00:00Z`).getUTCDay() !== 2) throw new Error('Choose the Tuesday date for this weekly batch.');
  const [projects, musicians, preferences] = await Promise.all([
    projectRepository.find({ 'moderation.status': 'approved', state: { $in: ['live','foundation_open','role_round_open'] } }).lean(),
    musicianRepository.find({ profileDeletedAt: null, privateTestProfile: { $ne: true } }).select('_id email firstName role status profileDeletedAt privateTestProfile instrument instruments instrumentation vocals').lean(),
    preferenceRepository.find({}).lean(),
  ]);
  const groups = new Map();
  for (const project of projects) {
    const round = await roundRepository.findById(project.currentRoundId).lean();
    if (!round || round.type !== 'instrument' || round.applicationsClosedAt || !['open','reopened'].includes(round.state) || round.closesAt && new Date(round.closesAt) <= now) continue;
    const snapshot = eligible ? null : await membershipLoader(project);
    const failed = new Set((snapshot?.submissions || []).filter(s=>['rejected','withdrawn','retracted'].includes(s.state)).map(s=>String(s.reservationId)));
    const occupied = (snapshot?.reservations || []).filter(r=>String(r.roundId)===String(round._id) && r.slotHeld!==false && !failed.has(String(r._id)) && (r.state==='submitted' || r.state==='active' && new Date(r.expiresAt)>now));
    if (snapshot && occupied.length >= round.slotLimit) continue;
    const matchingProfiles = await musicianRepository.find(originalInstrumentFilter(round.roleName)).select('_id').lean();
    const matchingIds = new Set(matchingProfiles.map(m=>String(m._id)));
    const role = canonicalOriginalRecruitmentRole(round.roleName);
    if (!groups.has(role)) groups.set(role, []);
    groups.get(role).push({ project, round, snapshot, occupied, matchingIds });
  }
  const audience = planOriginalsLaunchAudience(musicians, preferences).recipients;
  const report = [];
  for (const [role, opportunities] of groups) {
    let recipients = 0, queued = 0;
    const campaignKey = `originals-instrument-digest:${week}:${role.toLowerCase()}`;
    for (const recipient of audience) {
      const matched = [];
      for (const item of opportunities) {
        if (String(item.project.ownerId) === recipient.musicianId || !item.matchingIds.has(recipient.musicianId)) continue;
        const roleKey = item.round.roleName.toLowerCase();
        if (item.snapshot && (item.occupied.some(r=>String(r.musicianId)===recipient.musicianId)
          || originalParticipation(item.snapshot, recipient.musicianId, now).blockedRoles.includes(roleKey)
          || item.snapshot.submissions.some(s=>String(s.musicianId)===recipient.musicianId && s.roleName?.toLowerCase()===roleKey && ['accepted','submitted'].includes(s.state)))) continue;
        if (eligible && !await eligible({ job: { musicianId: recipient.musicianId, to: recipient.email, roundId: item.round._id, roleName: item.round.roleName }, project: item.project, musicianRepository, now })) continue;
        matched.push(item);
      }
      if (!matched.length) continue;
      recipients++;
      if (!queue) continue;
      const eventKey = `${campaignKey}:${musicianEmailHash(recipient.email)}`;
      try {
        const result = await emailRepository.updateOne({ eventKey }, { $setOnInsert: { eventKey, campaignKey, kind: 'role_digest', projectId: matched[0].project._id, roleName: role, musicianId: recipient.musicianId, to: recipient.email, digestProjects: matched.map(({project,round}) => ({ projectId: project._id, roundId: round._id, roleName: round.roleName })), ...buildOriginalInstrumentDigest({ role, firstName: recipient.firstName, opportunities: matched }), state: 'queued', sendAfter: now } }, { upsert: true });
        queued += result.upsertedCount || 0;
      } catch (error) { if (error.code !== 11000) throw error; }
    }
    report.push({ role, projects: opportunities.map(o=>o.project.title), eligibleRecipients: recipients, queued });
  }
  return { week, preview: !queue, groups: report };
}
