import mongoose from 'mongoose';
import Asset from '../models/originalAssetModel.js';
import Project from '../models/originalProjectModel.js';
import Event from '../models/originalEventModel.js';
import { canManageOriginalProject, getOriginalsUserId } from './originalsPolicyService.js';

export const replaceableGuideKinds = new Set(['guide_track', 'demo', 'voice_note', 'video_submission']);
export function validateGuideReplacement(asset, projectId, kind) {
  if (!asset || asset.state !== 'active' || String(asset.projectId) !== String(projectId)) throw Object.assign(new Error('The current guide is no longer available. Refresh the project.'), { status: 409 });
  if (!replaceableGuideKinds.has(asset.kind) || asset.reservationId || asset.kind !== kind) throw Object.assign(new Error('Only a project guide can be replaced here, using the same reference type.'), { status: 400 });
}
export async function saveOriginalGuideReplacement({ assetId, projectId, data, user }) {
  const session = await mongoose.startSession();
  let replacement;
  try {
    await session.withTransaction(async () => {
      const previous = await Asset.findById(assetId).session(session);
      validateGuideReplacement(previous, projectId, data.kind);
      const project = await Project.findById(projectId).session(session);
      if (!project || !canManageOriginalProject(project, user)) throw Object.assign(new Error('Only the project owner or TSC can replace the guide.'), { status: 403 });
      [replacement] = await Asset.create([{ ...data, state: 'active', finalEligible: false, reservationId: null }], { session });
      const result = await Asset.updateOne({ _id: previous._id, state: 'active' }, { $set: { state: 'hidden' } }, { session });
      if (result.matchedCount !== 1) throw Object.assign(new Error('This guide has already changed. Refresh and try again.'), { status: 409 });
      project.initialAssetIds = [...(project.initialAssetIds || []).filter(id => String(id) !== String(previous._id)), replacement._id];
      if (data.songwritingClaim === true) project.ownerSongwritingClaim = true;
      await project.save({ session });
      await Event.create([{ projectId, actorId: getOriginalsUserId(user), type: 'project_guide_replaced', metadata: { previousAssetId: String(previous._id), assetId: String(replacement._id), originalName: data.originalName } }], { session });
    });
    return replacement;
  } finally { await session.endSession(); }
}
