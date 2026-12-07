import mongoose from 'mongoose';

// Separate from participant notifications: moderation mail goes to the TSC inbox,
// even when that address does not have a musician account.
const schema = new mongoose.Schema({
  projectId: { type: mongoose.Schema.Types.ObjectId, ref: 'originalproject', required: true },
  eventKey: { type: String, required: true, unique: true },
  kind: { type: String, enum: ['moderation', 'launch', 'role_invitation', 'submission', 'submission_confirmation', 'revision', 'project_update', 'round_ready', 'role_digest'], required: true },
  roundId: { type: mongoose.Schema.Types.ObjectId, ref: 'originalround', default: null },
  roleName: String,
  digestProjects: { type: [{ projectId: mongoose.Schema.Types.ObjectId, roundId: mongoose.Schema.Types.ObjectId, roleName: String }], default: undefined },
  campaignKey: String,
  updateBatchId: String,
  updateBefore: { type: mongoose.Schema.Types.Mixed },
  revisionEventId: String,
  revisionAction: String,
  submissionId: { type: mongoose.Schema.Types.ObjectId, ref: 'originalsubmission', default: null },
  revision: { type: Number, default: null },
  ownerId: { type: mongoose.Schema.Types.ObjectId, ref: 'musician', default: null },
  musicianId: { type: mongoose.Schema.Types.ObjectId, ref: 'musician', default: null },
  submittedAt: { type: Date, default: null },
  to: { type: String, required: true },
  subject: { type: String, required: true },
  text: { type: String, required: true },
  html: { type: String, required: true },
  state: { type: String, enum: ['queued', 'sending', 'sent', 'failed', 'cancelled'], default: 'queued' },
  attempts: { type: Number, default: 0 },
  messageId: { type: String, default: '' },
  sentAt: { type: Date, default: null },
  sendAfter: { type: Date, default: Date.now },
  leaseToken: { type: String, default: '' },
  leaseExpiresAt: { type: Date, default: null },
  lastError: { type: String, default: '' },
}, { timestamps: true });
schema.index({ state: 1, sendAfter: 1, leaseExpiresAt: 1 });
export default mongoose.models.originalprojectemail || mongoose.model('originalprojectemail', schema);
