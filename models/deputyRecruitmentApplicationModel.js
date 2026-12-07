import mongoose from 'mongoose';
const schema = new mongoose.Schema({
  campaignKey: { type: String, required: true }, actId: { type: mongoose.Schema.Types.ObjectId, required: true },
  firstName: String, lastName: String, email: { type: String, required: true }, phone: String,
  roles: [String], base: String, experience: String, transport: String, languages: String,
  videoUrl: { type: String, required: true }, photoUrl: { type: String, required: true }, photoPublicId: String,
  source: String, consentAt: { type: Date, required: true },
  suggestedMusicianId: { type: mongoose.Schema.Types.ObjectId, ref: 'musician', default: null },
  ambiguousProfileMatch: { type: Boolean, default: false },
  identityVerified: { type: Boolean, default: false },
  status: { type: String, enum: ['new', 'shortlisted', 'dismissed'], default: 'new' },
  reviewNotes: { type: String, default: '' }, reviewedAt: Date,
}, { timestamps: true });
schema.index({ campaignKey: 1, email: 1 }, { unique: true });
export default mongoose.models.DeputyRecruitmentApplication || mongoose.model('DeputyRecruitmentApplication', schema);
