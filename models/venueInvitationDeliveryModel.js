import mongoose from 'mongoose';
const schema = new mongoose.Schema({
  campaignId: { type: String, required: true },
  emailHash: { type: String, required: true },
  contactEmail: { type: String, required: true },
  venueId: { type: mongoose.Schema.Types.ObjectId, ref: 'Venue', required: true },
  claimId: { type: mongoose.Schema.Types.ObjectId, ref: 'VenueClaim' },
  state: { type: String, enum: ['sending', 'sent', 'failed', 'uncertain'], required: true },
  messageId: { type: String, default: '' },
  lastError: { type: String, default: '' },
  sentAt: Date,
}, { timestamps: true });
schema.index({ campaignId: 1, emailHash: 1 }, { unique: true });
export default mongoose.models.VenueInvitationDelivery || mongoose.model('VenueInvitationDelivery', schema);
