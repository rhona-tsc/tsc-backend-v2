import Project from '../models/originalProjectModel.js';
import Round from '../models/originalRoundModel.js';
import Asset from '../models/originalAssetModel.js';
import { OriginalRoundStory, OriginalStorySettings } from '../models/originalRoundStoryModel.js';
import { StorySettings } from '../models/bookingStoryModel.js';
import { publisherConnection, publishStoryDestination } from './bookingStoryPublisher.js';
import { renderOriginalRoundStory } from './originalRoundStoryRenderer.js';
import { isOriginalsEnabled } from './originalsPolicyService.js';

export function eligibleOriginalRoundStory(project, round, now = new Date()) {
  return Boolean(project && round && !round.applicationsClosedAt && project.moderation?.status === 'approved' && ['live','foundation_open','role_round_open'].includes(project.state)
    && String(project.currentRoundId) === String(round._id) && round.type === 'instrument' && ['open','reopened'].includes(round.state)
    && (!round.closesAt || new Date(round.closesAt) > now));
}

export async function processOriginalRoundStory(job, { project, round, guide, connection, render = renderOriginalRoundStory, publish = publishStoryDestination, beforePublish = async () => true, now = new Date() }) {
  if (['published','needs_check','skipped'].includes(job.status)) return;
  if (!eligibleOriginalRoundStory(project, round, now)) { job.status = 'skipped'; await job.save(); return; }
  if (['publishing','uploading'].includes(job.instagram.state)) {
    job.instagram.state = 'needs_check'; job.instagram.error = 'Interrupted provider request. Verify in Instagram before retrying.';
    job.status = 'needs_check'; await job.save(); return;
  }
  if (!connection.ready) { job.lastError = connection.reason; await job.save(); return; }
  if (!job.mediaUrl) {
    if (!guide) { job.lastError = 'Waiting for an audio guide.'; await job.save(); return; }
    if (job.guideAssetId && String(job.guideAssetId) !== String(guide._id)) {
      job.render = {}; // No provider container exists yet: rebuild from the latest guide.
    }
    job.guideAssetId = guide._id;
    const mediaUrl = await render(job, guide);
    if (!mediaUrl) { job.status = 'processing'; job.lastError = 'Preparing the story video in the background.'; await job.save(); return; }
    job.mediaUrl = mediaUrl; await job.save();
  }
  // A previously prepared story must not publish a superseded guide.
  if (job.guideAssetId && String(job.guideAssetId) !== String(guide?._id)) {
    job.status = 'needs_check'; job.lastError = 'The guide changed while preparing this story. Review before posting.'; await job.save(); return;
  }
  if (!await beforePublish()) { job.status = 'needs_check'; job.lastError = 'Project, round or guide changed before publishing. Review the story.'; await job.save(); return; }
  await publish(job, 'instagram', connection);
  job.status = job.instagram.state === 'published' ? 'published' : job.instagram.state === 'needs_check' ? 'needs_check' : 'processing';
  if (job.status === 'published') job.publishedAt = now;
  job.lastError = job.instagram.error || ''; await job.save();
}

export async function runOriginalRoundStories({ now = new Date() } = {}) {
  if (!isOriginalsEnabled()) return;
  const settings = await OriginalStorySettings.findById('original-rounds').lean();
  if (!settings?.enabled || settings.audience !== 'public' || !settings.projectIds?.length) return;
  await OriginalRoundStory.init();
  const projects = await Project.find({ _id: { $in: settings.projectIds }, 'moderation.status': 'approved' }).lean();
  for (const project of projects) {
    const round = await Round.findById(project.currentRoundId).lean();
    if (!eligibleOriginalRoundStory(project, round, now) || !round.openedAt || new Date(round.openedAt) < new Date(settings.activationDate)) continue;
    await OriginalRoundStory.updateOne({ roundId: round._id }, { $setOnInsert: { projectId: project._id, title: project.title, roleName: round.roleName, audience: 'public', status: 'queued' } }, { upsert: true }).catch(e => { if (e.code !== 11000) throw e; });
  }
  const publisherSettings = await StorySettings.findById('booking-stories').lean();
  if (!publisherSettings) return;
  const connection = await publisherConnection(publisherSettings, { revealToken: true });
  // One job per pass, claimed atomically across web processes. Provider final
  // requests are never automatically repeated after an ambiguous interruption.
  const job = await OriginalRoundStory.findOneAndUpdate({ projectId: { $in: settings.projectIds }, status: { $in: ['queued','processing'] }, leaseUntil: { $lte: now } }, { $set: { leaseUntil: new Date(now.getTime() + 10 * 60000) } }, { new: true, sort: { updatedAt: 1, createdAt: 1 } });
  if (!job) return;
  try {
    const [project, round, guide] = await Promise.all([Project.findById(job.projectId).lean(), Round.findById(job.roundId).lean(), Asset.findOne({ projectId: job.projectId, kind: 'guide_track', state: 'active', mimeType: /^audio\// }).sort({ createdAt: -1 }).lean()]);
    await processOriginalRoundStory(job, { project, round, guide, connection, now, beforePublish: async () => {
      const [freshProject, freshRound, freshGuide, freshSettings] = await Promise.all([Project.findById(job.projectId).lean(), Round.findById(job.roundId).lean(), Asset.findOne({ projectId: job.projectId, kind: 'guide_track', state: 'active', mimeType: /^audio\// }).sort({ createdAt: -1 }).lean(), OriginalStorySettings.findById('original-rounds').lean()]);
      return freshSettings?.enabled && freshSettings.audience === 'public' && freshSettings.projectIds.some(id => String(id) === String(job.projectId)) && eligibleOriginalRoundStory(freshProject, freshRound) && String(freshGuide?._id) === String(job.guideAssetId);
    } });
  } catch (error) { job.lastError = error.message; if (error.code === 'STORY_RENDER_TIMEOUT') job.status = 'needs_check'; await job.save(); }
  finally { await OriginalRoundStory.updateOne({ _id: job._id }, { $set: { leaseUntil: new Date(0) } }); }
}
