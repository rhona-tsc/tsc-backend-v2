// models/EnquiryMessage.js
import mongoose from "mongoose";

const enquiryMessageSchema = new mongoose.Schema(
  {
    actId:      { type: mongoose.Schema.Types.ObjectId, ref: "Act", required: true },
    lineupId:   { type: mongoose.Schema.Types.ObjectId, ref: "Lineup", default: null },
    musicianId: { type: mongoose.Schema.Types.ObjectId, ref: "Musician", required: true },

    enquiryId:  { type: String, index: true }, // correlation id used in payloads
    bookingRef: { type: String, default: "", index: true },
    bookingBoardItemId: { type: mongoose.Schema.Types.ObjectId, ref: "BookingBoardItem", default: null, index: true },
    roleSlotId: { type: String, default: "", index: true },
    originalBandMemberId: { type: mongoose.Schema.Types.ObjectId, default: null },
    candidateSource: { type: String, default: "" },

    phone:            { type: String, required: true },
    duties:           { type: String },
    fee:              { type: String },
    formattedDate:    { type: String },
    formattedAddress: { type: String },

    // Twilio message SID for the outbound template
    messageSid: { type: String, index: true }, // index only once (avoid dup-index elsewhere)

    /**
     * ✅ NEW: Transport status is separate from the musician reply.
     * Keep this purely for Twilio delivery/lifecycle.
     */
    deliveryStatus: {
      type: String,
      enum: ["queued", "pending", "sent", "delivered", "read", "undelivered", "failed"],
      default: "queued",
      index: true,
    },
    deliveryErrorCode: { type: String, default: "" },
    deliveryErrorMessage: { type: String, default: "" },

    /**
     * (Optional legacy) If other code still writes/reads `status`,
     * keep it but prefer `deliveryStatus` going forward.
     */
    status: {
      type: String,
      enum: ["queued", "sent", "delivered", "read", "undelivered", "failed", "yes", "no", "unavailable"],
      default: "queued",
    },

    // Musician’s semantic reply
    reply: {
      type: String,
      enum: ["yes", "no", "unavailable"],
    },
    repliedAt: { type: Date },
chaseSentAt: { type: Date, default: null },
secondChaseSentAt: { type: Date, default: null },
autoEscalatedAt: { type: Date, default: null },
reconciledFromAllocationAt: { type: Date, default: null },
    urgentReminderSentAt: { type: Date, default: null },
    reminderPausedAt: { type: Date, default: null },
    reminderPausedReason: { type: String, default: "" },
    // Delivery review keeps the offer reserved. It must not look like an
    // expired/declined PA allocation to the separate deputy routing process.
    bookingReminderPausedAt: { type: Date, default: null },
    bookingReminderPausedReason: { type: String, default: "" },
    finalChaseSentAt: { type: Date, default: null },
    bookingReminderSid: { type: String, default: "", index: true },
    bookingReminderSids: { type: [String], default: [], index: true },
    bookingReminderAttemptId: { type: String, default: "" },
    bookingReminderAttemptStatus: { type: String, default: "" },
    bookingReminderAttemptAt: { type: Date, default: null },
    replyEvidence: { type: mongoose.Schema.Types.Mixed, default: null },
    // Metadata for matching / diagnostics
    meta: {
      allocationHoldReply: Boolean,
      paDutyTransferOnly: Boolean,
      urgentSearchJobId: { type: mongoose.Schema.Types.ObjectId },
      directOfferJobId: { type: mongoose.Schema.Types.ObjectId },
      actName: String,
      MetaActId: String,
      MetaISODate: String,   // yyyy-mm-dd
      MetaAddress: String,
      kind: String,
      bookingRef: String,
      role: String,
    },

    // 🗓️ Google Calendar integration
    calendar: {
      eventId:        { type: String, index: true }, // Google event.id
      attendeeEmail:  { type: String },
      calendarStatus: {
        type: String,
        enum: ["needsAction", "accepted", "declined", "tentative", "cancelled"],
        default: "needsAction",
      },
      inviteSentAt:     { type: Date },
      declinedAt:       { type: Date },
      // Optional mirrors so UI can show current event state without refetch
      summary:          { type: String }, // e.g. "TSC: Enquiry" / "TSC: Confirmed Booking"
      description:      { type: String },
      confirmedBooking: { type: Boolean, default: false },
    },
  },
  { timestamps: true }
);

const EnquiryMessage = mongoose.model("EnquiryMessage", enquiryMessageSchema);
export default EnquiryMessage;
