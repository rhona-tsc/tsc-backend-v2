import mongoose from "mongoose";
import {installBookingCalendarSyncHooks} from '../services/bookingCalendarSyncState.js';
import {installNewBookingClientPreparationHooks} from '../utils/newBookingClientPreparation.js';

const EmailSchema = new mongoose.Schema(
  {
    label: { type: String }, // e.g. "Bride", "Planner"
    email: { type: String, required: true },
    role: {
      type: String,
      enum: ["", "direct_client", "agent", "end_client_via_agent"],
      default: "",
    },
  },
  { _id: false },
);

const AllocationSchema = new mongoose.Schema(
  {
    status: {
      type: String,
      enum: ["not_started", "in_progress", "fully_allocated", "gap"],
      default: "not_started",
    },
    lastCheckedAt: { type: Date },
    paAllocationStartedAt: { type: Date },
    notes: { type: String },
    // optional: who/role gaps you still need
    gaps: [{ instrument: String, needed: Number }],
    managerApprovalRequired: { type: Boolean, default: false },
    managerApprovalReason: { type: String, default: "" },
    managerApprovalRequestedAt: { type: Date, default: null },
    managerApprovalNotifiedAt: { type: Date, default: null },
  },
  { _id: false },
);

const ReviewSchema = new mongoose.Schema(
  {
    reviewId: { type: String, default: "" },
    requestedCount: { type: Number, default: 0 },
    lastRequestedAt: { type: Date },
    received: { type: Boolean, default: false },
    doNotRequest: { type: Boolean, default: false, index: true },
    doNotRequestReason: { type: String, default: "" },
    link: { type: String }, // internal review URL or Trustpilot/Google
    source: {
      type: String,
      enum: ["internal", "google", "trustpilot", "other"],
      default: "internal",
    },
    clientFirstName: { type: String, default: "" },
    clientLastName: { type: String, default: "" },
    clientEmail: { type: String, default: "" },
    rating: { type: Number, min: 1, max: 5 },
    comment: { type: String, default: "" },
    eventType: { type: String, default: "" },
    eventLocation: { type: String, default: "" },
    eventDate: { type: Date },
    eventMedia: [{ type: String }],
    verified: { type: Boolean, default: false },
    receivedAt: { type: Date },
    nonGoogleReceivedAt: { type: Date },
    googleReceivedAt: { type: Date },
    googleReviewLink: { type: String, default: "" },
    linkedActId: { type: mongoose.Schema.Types.ObjectId },
    linkedMusicianIds: [{ type: mongoose.Schema.Types.ObjectId }],
  },
  { _id: false },
);

const PaymentsSchema = new mongoose.Schema(
  {
    performanceFundsReceived: { type: Boolean, default: false },
    performanceFundsReceivedAt: Date,
    performanceFundsReceiptReference: String,
    performanceFundsReceiptRecordedBy: String,
    performanceFundsReceiptHistory: { type: [mongoose.Schema.Types.Mixed], default: [] },
    balanceInvoiceUrl: { type: String }, // Stripe hosted invoice link
    balancePaymentReceived: { type: Boolean, default: false },
    depositAmount: { type: Number }, // £ deposit expected (from Stripe/cart)
    depositChargedAmount: { type: Number }, // £ actually charged on Stripe
    bandPaymentsSent: { type: Boolean, default: false },
    boardInvoicePdfUrl: { type: String, default: "" },
    boardInvoiceCreatedAt: { type: Date },
    balanceInvoiceId: { type: String, default: "" },
    invoicePaid: { type: Boolean, default: false },
    receiptPdfUrl: { type: String, default: "" },
    receiptCreatedAt: { type: Date },
    paidAt: { type: Date },
    extrasInvoiceUrl: { type: String, default: "" },
    extrasInvoiceId: { type: String, default: "" },
    extrasInvoicePdfUrl: { type: String, default: "" },
    extrasInvoiceCreatedAt: { type: Date },
    extrasPaymentReceived: { type: Boolean, default: false },
    extrasInvoicePaid: { type: Boolean, default: false },
    extrasReceiptPdfUrl: { type: String, default: "" },
    extrasReceiptCreatedAt: { type: Date },
    extrasPaidAt: { type: Date },
    bandPayments: [
      {
        musicianId: mongoose.Types.ObjectId,
        amount: Number,
        sentAt: Date,
        method: {
          type: String,
          enum: ["bacs", "manual", "stripe_connect", "telleroo", "starling", "other"],
        },
        transactionId: String,
        providerStatus: String,
        status: String,
        bankReference: String,
      },
    ],
  },
  { _id: false },
);

const BookingExtraSchema = new mongoose.Schema(
  {
    id: { type: String },
    key: { type: String, default: "" },
    name: { type: String, default: "" },
    addsMusician: { type: Boolean, default: false },
    musicianRole: { type: String, default: "" },
    quantity: { type: Number, default: 1 },
    price: { type: Number, default: 0 },
    passThroughGross: { type: Number, default: 0 },
    managementGross: { type: Number, default: 0 },
    paidAmount: { type: Number, default: 0, min: 0 },
    paidAt: { type: Date, default: null },
    refundableDeposit: { type: Boolean, default: false },
    arrivalTime: { type: String, default: "" },
    finishTime: { type: String, default: "" },
    category: { type: String, default: "" },
    pricingMode: { type: String, default: "flat" },
    appliedMinutes: { type: Number, default: 0 },
    billableMemberCount: { type: Number, default: 0 },
    payoutMemberIds: [{ type: mongoose.Schema.Types.ObjectId }],
    payoutMemberNames: [{ type: String }],
    paLateStay: { type: mongoose.Schema.Types.Mixed, default: null },
    includeOnMainInvoice: { type: Boolean, default: true },
    includeOnExtrasInvoice: { type: Boolean, default: true },
  },
  { _id: false },
);

const ManualAdjustmentSchema = new mongoose.Schema(
  {
    label: { type: String, default: "" },
    amount: { type: Number, default: 0 },
  },
  { _id: false },
);

const AssignedMusicianSchema = new mongoose.Schema(
  {
    musicianId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      index: true,
    },
    name: { type: String, default: "" },
    firstName: { type: String, default: "" },
    lastName: { type: String, default: "" },
    email: { type: String, default: "", lowercase: true, trim: true, index: true },
    phone: { type: String, default: "" },
    dietaryRequirements: { type: String, default: "" },
    role: { type: String, default: "" },
    instrument: { type: String, default: "" },
    duties: [{ type: String, trim: true }],
    status: {
      type: String,
      enum: [
        "unfilled",
        "selected",
        "offered",
        "accepted",
        "provisional",
        "proposed",
        "confirmed",
        "declined",
        "unavailable",
        "cancelled",
        "withdrawn",
        "replaced",
        "deputies_exhausted",
        "posted_to_job_board",
      ],
      default: "selected",
    },
    roleSlotId: { type: String, default: "", index: true },
    originalBandMemberId: { type: mongoose.Schema.Types.ObjectId, default: null },
    candidateSource: {
      type: String,
      enum: ["", "primary", "act_deputy", "search", "job_board", "manual"],
      default: "",
    },
    offerRequestId: { type: String, default: "", index: true },
    offeredAt: { type: Date, default: null },
    respondedAt: { type: Date, default: null },
    acceptedAt: { type: Date, default: null },
    declinedAt: { type: Date, default: null },
    withdrawnAt: { type: Date, default: null },
    withdrawalReason: { type: String, default: "" },
    withdrawalSource: { type: String, default: "" },
    calendarInviteSentAt: { type: Date, default: null },
    deputyJobId: { type: mongoose.Schema.Types.ObjectId, ref: "deputyjob", default: null },
    fee: { type: Number, default: 0 },
    currency: { type: String, default: "GBP", trim: true, uppercase: true },
    travelFee: { type: Number, default: 0 },
    totalFee: { type: Number, default: 0 },
    earlyArrivalMinutes: { type: Number, default: 0, min: 0 },
    earlyArrivalTime: { type: String, default: "" },
    paymentStatus: {
      type: String,
      enum: ["not_due", "pending", "paid", "held", "cancelled"],
      default: "not_due",
    },
    notes: { type: String, default: "" },
    source: { type: String, default: "manual" },
    taggedAt: { type: Date, default: Date.now },
  },
  { _id: false },
);

const BookingDetailsSchema = new mongoose.Schema(
  {
    eventType: { type: String }, // Wedding, Corporate, etc.
    ceremony: { start: String, end: String, notes: String },
    afternoon: { start: String, end: String, notes: String },
    evening: {
      arrivalTime: String,
      finishTime: String,
      sets: [{ start: String, end: String, length: String }], // e.g. 2x60
      notes: String,
    },
    djServicesBooked: { type: Boolean, default: false },
    playlistService: {
      type: String,
      enum: ["", "spotify_playlist", "manned_playlist", "pro_dj"],
      default: "",
    },
    extras: [BookingExtraSchema],
    assignedMusicians: [AssignedMusicianSchema],
    manualAdjustment: ManualAdjustmentSchema,
  },
  { _id: false },
);

const AccountingSchema = new mongoose.Schema(
  {
    invoiceCompany: {
      type: String,
      enum: ["TSC", "BMM"],
      default: "BMM",
    },
    paymentStage: { type: String, default: "" },
    vatRate: { type: Number, default: 0.2 },
    commissionGross: { type: Number, default: 0 },
    commissionVat: { type: Number, default: 0 },
    commissionNet: { type: Number, default: 0 },
    passThroughGross: { type: Number, default: 0 },
    currency: { type: String, default: "GBP" },
  },
  { _id: false },
);

const ExtrasAccountingSchema = new mongoose.Schema(
  {
    invoiceCompany: {
      type: String,
      enum: ["TSC", "BMM"],
      default: "BMM",
    },
    invoiceType: { type: String, default: "extras" },
    paymentStage: { type: String, default: "extras" },
    vatRate: { type: Number, default: 0.2 },
    commissionGross: { type: Number, default: 0 },
    commissionVat: { type: Number, default: 0 },
    commissionNet: { type: Number, default: 0 },
    passThroughGross: { type: Number, default: 0 },
    managementGross: { type: Number, default: 0 },
    managementNet: { type: Number, default: 0 },
    managementVat: { type: Number, default: 0 },
    refundableDepositGross: { type: Number, default: 0 },
    extrasTotal: { type: Number, default: 0 },
    gross: { type: Number, default: 0 },
    paidAmount: { type: Number, default: 0 },
    amountDue: { type: Number, default: 0 },
    currency: { type: String, default: "GBP" },
  },
  { _id: false },
);

const BookingBoardItemSchema = new mongoose.Schema(
  {
    // link to core booking if exists
    bookingId: { type: mongoose.Types.ObjectId, ref: "Booking" },
    actId: { type: mongoose.Types.ObjectId, ref: "Act" },
    actsSummary: { type: [mongoose.Schema.Types.Mixed], default: [] },

    // visible columns
    bookerName: { type: String },
    clientFirstNames: { type: String },
    clientLastName: { type: String, default: "" },
    bookingRef: { type: String, index: true, unique: false },
    eventSheetLink: { type: String },
    draftSetlistLink: { type: String, default: "", trim: true },
    whatsappGroupLink: { type: String, default: "", trim: true },
    whatsappGroupSetUp: { type: Boolean, default: false },
    whatsappGroupInviteSentAt: { type: Date, default: null },
    whatsappGroupInviteDelivery: { type: mongoose.Schema.Types.Mixed, default: {} },
    whatsappHandovers: {type: [mongoose.Schema.Types.Mixed], default: []},
    contractUrl: { type: String }, // link to generated contract PDF/HTML
    eventDateISO: { type: String, index: true }, // "2025-09-20"
    enquiryDateISO: { type: String }, // "yyyy-mm-dd" — first contact
    bookingDateISO: { type: String }, // "yyyy-mm-dd" — when confirmed/paid
    invoiceDateISO: { type: String }, // when invoice was generated
    songSuggestionsDueDateISO: { type: String }, // authoritative song/request deadline

    paymentTermsVersion: { type: String, default: undefined },
    musicianPaymentAgreement: { type: mongoose.Schema.Types.Mixed, default: undefined },
    clientPaymentAgreement: { type: mongoose.Schema.Types.Mixed, default: undefined },
    starlingLegacyClearances: { type: mongoose.Schema.Types.Mixed, default: undefined },
    agreedClientPaymentDateISO: { type: String, default: undefined },
    paymentExpectation: {
      source: { type: String, enum: ['client', 'agent'] },
      from: String,
      by: String,
      note: String,
      recordedAt: Date,
      recordedBy: String,
    },
    invoiceDueDateISO: { type: String }, // payment due date
    originalBookingTotal: { type: Number, default: undefined },
    grossValue: { type: Number, default: 0 },
    netCommission: { type: Number, default: 0 }, // agency commission amount £
    musicianCancellationPolicy: {
      summary: { type: String, default: "", maxlength: 4000 },
      paymentBasis: { type: String, enum: ["existing_terms", "receipts_share"], default: "existing_terms" },
      version: { type: String, default: "" },
    },
    agent: { type: String }, // e.g. "Encore", "TSC Direct", "Other Agent"
    contactRole: {
      type: String,
      enum: ["direct_client", "agent", "end_client_via_agent"],
      default: "direct_client",
      index: true,
    },
    clientEmails: [EmailSchema],
    clientEmail: { type: String },
    automationCcEmails: { type: [String], default: [] },
    clientPhone: { type: String, default: "" },
    clientAddress: { type: String, default: "" },
    // Optional payer details used only for extras invoices and receipts.
    // Empty values fall back to the main client billing details.
    extrasBillingName: { type: String, default: "", trim: true },
    extrasBillingEmail: {
      type: String,
      default: "",
      trim: true,
      lowercase: true,
    },
    extrasBillingAddress: { type: String, default: "", trim: true },
    eventType: { type: String },
    actName: { type: String },
    actTscName: { type: String },
    address: { type: String },
    county: { type: String },
    payments: PaymentsSchema,
    invoiceUrl: { type: String, default: "" },
    invoicePdfUrl: { type: String, default: "" },
    receiptUrl: { type: String, default: "" },
    receiptPdfUrl: { type: String, default: "" },
    receiptCreatedAt: { type: Date },
    balancePaid: { type: Boolean, default: false },
    balanceStatus: { type: String, default: "" },
    paidAt: { type: Date },
    extrasInvoiceDateISO: { type: String, default: "" },
    extrasInvoiceDueDateISO: { type: String, default: "" },
    extrasInvoiceUrl: { type: String, default: "" },
    extrasInvoicePdfUrl: { type: String, default: "" },
    extrasReceiptUrl: { type: String, default: "" },
    extrasReceiptPdfUrl: { type: String, default: "" },
    extrasReceiptCreatedAt: { type: Date },
    extrasStatus: { type: String, default: "" },
    extrasPaid: { type: Boolean, default: false },
    extrasPaidAt: { type: Date },
    bandSize: { type: Number, default: 0 }, // excluding manager
    lineupSelected: { type: String }, // human label e.g. "6-Piece (2xVoc, Sax, Gtr, Bass, Drums)"
    lineupId: { type: String, default: "" },
    lineupMode: { type: String, default: "standard" },
    lineupSlots: { type: [{ role: String, excluded: Boolean, _id: false }], default: [] },
    lineupComposition: [{ type: String }], // e.g. ["Lead Vocal","Guitar","Bass","Drums"]
    assignedMusicians: [AssignedMusicianSchema],
    bookingMusicians: [AssignedMusicianSchema],
    bandLineup: [AssignedMusicianSchema],
    arrivalTime: { type: String }, // “17:30”
    startTime: { type: String }, // contracted performance start
    finishTime: { type: String }, // “23:30”
    performancePlan: { type: String, default: "" },
    performanceArea: { type: String, default: "" },
    setupTime: { type: String, default: "" },
    changeTime: { type: String, default: "" },
    paymentInstructions: { type: mongoose.Schema.Types.Mixed, default: {} },
    depositInvoice: { type: mongoose.Schema.Types.Mixed, default: {} },
    clientDeadlinePolicy:String,
    clientDeadlineISO:String,
    secureClientUploads:Boolean,
    importMetadata: { type: mongoose.Schema.Types.Mixed, default: {} },
    sourceBookingId: { type: mongoose.Types.ObjectId, ref: "Booking" },
    source: { type: String, default: "" },
    sessionId: { type: String },
    accounting: AccountingSchema,
    extrasAccounting: ExtrasAccountingSchema,
    bookingDetails: BookingDetailsSchema,
    extras: [BookingExtraSchema],
    manualAdjustment: ManualAdjustmentSchema,
    manualAdjustmentLabel: { type: String, default: "" },
    manualAdjustmentAmount: { type: Number, default: 0 },
    mainInvoiceIncludesExtras: { type: Boolean, default: false },
    allocation: AllocationSchema,
    calendarSync: {type: mongoose.Schema.Types.Mixed, default: undefined},
    allocationPoolOverrides: [{
      _id: false, roleSlotId: {type:String,required:true},
      regions: [{type:String,enum:['south','north','scotland']}],
      reason: {type:String,required:true}, approvedBy:String, approvedAt:Date,
    }],
    allocationHolds: [{
      _id: false, roleSlotId: {type:String,required:true}, role:String,
      active: {type:Boolean,default:true}, reason:String, until:Date,
      heldAt:Date, heldBy:String, releasedAt:Date, releasedBy:String,
    }],
    review: ReviewSchema,
    reviewRequestPlan: {
      type: new mongoose.Schema({
        enabled: { type: Boolean, default: false },
        exclusive: { type: Boolean, default: true },
        configuredAt: Date,
        items: [{
          _id: false,
          automationNumber: { type: Number, enum: [3, 13, 15, 41], required: true },
          offsetDays: { type: Number, min: 1, max: 90, required: true },
          subject: String,
          body: String,
        }],
      }, { _id: false }),
      default: undefined,
    },
    clientDocumentPreparation: {
      type: new mongoose.Schema({state:String,nextAttemptAt:Date,completedAt:Date,result:String,lastError:String},{_id:false}),
      default: undefined,
    },
    referralDiscountCode: {
      type: String,
      default: undefined,
      trim: true,
      uppercase: true,
    },
    // Booking-level kill switch for the client email automations managed by
    // this site. Legacy rows without the field remain eligible; only an
    // explicit false suppresses them.
    siteAutomationsEnabled: { type: Boolean, default: true, index: true },
    bookingStatus: {
      type: String,
      enum: ["", "active", "cancelled"],
      default: "active",
      index: true,
    },
    cancellation: {
      cancelledAt: { type: Date, default: null },
      cancelledBy: { type: String, default: "" },
      reason: { type: String, default: "" },
      cancellationFeeAmount: { type: Number, default: 0 },
      calendarCancelledAt: { type: Date, default: null },
      musiciansNotifiedAt: { type: Date, default: null },
      notifiedMusicians: [{
        name: { type: String, default: "" },
        email: { type: String, default: "", lowercase: true, trim: true },
        phone: { type: String, default: "", trim: true },
        channel: { type: String, enum: ["email", "whatsapp"], default: "whatsapp" },
        messageId: { type: String, default: "" },
        status: { type: String, enum: ["sent", "failed"], default: "sent" },
        error: { type: String, default: "" },
      }],
    },
    introEmailSentAt: { type: Date, default: null },
    introEmailSentTo: { type: String, default: "" },
    introEmailMessageId: { type: String, default: "" },

    // access control helpers
    actOwnerMusicianId: { type: mongoose.Types.ObjectId }, // so act owners see only their rows
    visibility: {
      grossAndCommissionVisibleToAdminOnly: { type: Boolean, default: true },
    },
  },
  { timestamps: true },
);

installBookingCalendarSyncHooks(BookingBoardItemSchema);
installNewBookingClientPreparationHooks(BookingBoardItemSchema);
BookingBoardItemSchema.index({'clientDocumentPreparation.state':1,'clientDocumentPreparation.nextAttemptAt':1});
BookingBoardItemSchema.index({'calendarSync.state': 1, 'calendarSync.nextAttemptAt': 1});
BookingBoardItemSchema.index({ "assignedMusicians.musicianId": 1, eventDateISO: 1 });
BookingBoardItemSchema.index({ "assignedMusicians.email": 1, eventDateISO: 1 });
BookingBoardItemSchema.index({ "bookingMusicians.musicianId": 1, eventDateISO: 1 });
BookingBoardItemSchema.index({ "bookingMusicians.email": 1, eventDateISO: 1 });
BookingBoardItemSchema.index({ "bandLineup.musicianId": 1, eventDateISO: 1 });
BookingBoardItemSchema.index({ "bandLineup.email": 1, eventDateISO: 1 });
BookingBoardItemSchema.index(
  { referralDiscountCode: 1 },
  { unique: true, sparse: true },
);

export default mongoose.model("BookingBoardItem", BookingBoardItemSchema);
