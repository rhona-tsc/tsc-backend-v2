import mongoose from 'mongoose';
const schema = new mongoose.Schema({
  venueId: { type: mongoose.Schema.Types.ObjectId, ref: 'Venue', required: true },
  bookingId: { type: String, required: true },
  emailHash: { type: String, required: true },
  state: { type: String, enum: ['sending', 'sent', 'failed', 'uncertain', 'suppressed'], required: true },
  sentAt: Date,
  reason: { type: String, default: '' },
}, { timestamps: true });
schema.index({ venueId: 1, bookingId: 1 }, { unique: true });
export default mongoose.models.VenuePostGigDelivery || mongoose.model('VenuePostGigDelivery', schema);
