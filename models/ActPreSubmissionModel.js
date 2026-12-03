import mongoose from "mongoose";

const ActPreSubmissionSchema = new mongoose.Schema({
  musicianId: { type: mongoose.Schema.Types.ObjectId, ref: "Musician", required: true },
  musicianName: String,
  musicianEmail: String,

  actName: String,
  videoLink1: String,
  videoLink2: String,
  videoLink3: String,

  videoRevision: {
    type: new mongoose.Schema({
      status: { type: String, enum: ['none', 'awaiting', 'received'], default: 'none' },
      deliveryState: { type: String, enum: ['sending', 'sent', 'failed'] },
      requestId: String,
      recipient: String,
      note: String,
      requestedAt: Date,
      receivedAt: Date,
      requestCount: { type: Number, default: 0 },
      lastError: String,
      tokenHash: { type: String, select: false, index: true },
      expiresAt: { type: Date, select: false },
    }, { _id: false }),
    default: undefined,
  },
  videoLinkHistory: [{ _id: false, links: [String], replacedAt: Date, requestId: String }],
  musicianTransfer: {
    musicianId: mongoose.Schema.Types.ObjectId,
    checkedAt: Date,
    sourceHash: String,
    addedVideoCount: Number,
    biographyCopied: Boolean,
  },
  extraInfo: String,  // renamed from “why is your act…”
  isBandLeader: Boolean,
  bandLeaderName: String,
  bandLeaderEmail: String,

  status: { type: String, default: "pending" }, // pending / approved / rejected
  inviteCode: { type: String, default: null },
inviteCodeHash: { type: String, index: true, unique: true, sparse: true },
inviteCodeUsed: { type: Boolean, default: false },
  approvalEmailAttemptedAt: { type: Date, default: null },
  approvalEmailSentAt: { type: Date, default: null },
  approvalEmailLastError: { type: String, default: "" },
  createdAt: { type: Date, default: Date.now }
});

export default mongoose.model("ActPreSubmission", ActPreSubmissionSchema);
