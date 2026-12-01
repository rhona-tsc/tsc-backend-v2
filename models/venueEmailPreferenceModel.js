import mongoose from 'mongoose';
const schema = new mongoose.Schema({
  emailHash: { type: String, required: true, unique: true, index: true },
  recommendedSupplier: { type: Boolean, default: true },
  venueUpdates: { type: Boolean, default: true },
}, { timestamps: true });
export default mongoose.models.VenueEmailPreference || mongoose.model('VenueEmailPreference', schema);
