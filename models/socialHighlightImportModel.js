import mongoose from "mongoose";
const schema = new mongoose.Schema(
  {
    musicianId: { type: mongoose.Schema.Types.ObjectId, required: true },
    postId: { type: mongoose.Schema.Types.ObjectId, required: true },
    sourceUrl: { type: String, required: true },
    sourceKey: { type: String, required: true },
    status: {
      type: String,
      enum: ["queued", "processing", "ready", "needs_file", "superseded"],
      default: "queued",
    },
    leaseId: String,
    leaseUntil: Date,
    attempts: { type: Number, default: 0 },
    lastError: String,
    finishedAt: Date,
  },
  { timestamps: true },
);
schema.index({ musicianId: 1, postId: 1, sourceKey: 1 }, { unique: true });
schema.index({ status: 1, createdAt: 1 });
export default mongoose.models.SocialHighlightImport ||
  mongoose.model("SocialHighlightImport", schema);
