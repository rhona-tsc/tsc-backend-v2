import mongoose from 'mongoose';

const destination = new mongoose.Schema({ state: { type: String, default: 'pending' }, containerId: String, mediaId: String, publishedAt: Date, error: String }, { _id: false });
export const OriginalRoundStory = mongoose.models.OriginalRoundStory || mongoose.model('OriginalRoundStory', new mongoose.Schema({
  roundId: { type: mongoose.Schema.Types.ObjectId, required: true, unique: true },
  projectId: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  title: String, roleName: String, guideAssetId: mongoose.Schema.Types.ObjectId,
  audience: { type: String, enum: ['public'], default: 'public' },
  mediaUrl: String, status: { type: String, default: 'queued', index: true },
  render: {
    posterPublicId: String, audioTransformation: mongoose.Schema.Types.Mixed,
    audioRequestedAt: Date, audioPublicId: String,
    videoRequestedAt: Date, videoUrl: String,
  },
  instagram: { type: destination, default: () => ({}) },
  leaseUntil: { type: Date, default: () => new Date(0) }, lastError: String, publishedAt: Date,
}, { timestamps: true }));

export const OriginalStorySettings = mongoose.models.OriginalStorySettings || mongoose.model('OriginalStorySettings', new mongoose.Schema({
  _id: { type: String, default: 'original-rounds' }, enabled: { type: Boolean, default: false },
  audience: { type: String, enum: ['public'], default: 'public' },
  projectIds: [{ type: mongoose.Schema.Types.ObjectId }], activationDate: { type: Date, required: true },
}, { timestamps: true }));
