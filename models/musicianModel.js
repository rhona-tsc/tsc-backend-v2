import mongoose from "mongoose";
import { cleanAudioTitle } from '../services/musicianAudioTitles.js';

const videoModerationFlagSchema = new mongoose.Schema(
  {
    type: { type: String, default: "" },
    label: { type: String, default: "" },
    evidence: { type: String, default: "" },
    severity: { type: String, enum: ["info", "warning", "high"], default: "warning" },
  },
  { _id: false },
);

const videoLinkSchema = new mongoose.Schema({
  title: { type: String, default: "" },
  url: { type: String, default: "" },
  thumbnailUrl: { type: String, default: "" },
  provider: { type: String, default: "unknown" },
  accessStatus: { type: String, default: "unchecked" },
  moderationStatus: { type: String, default: "not_started" },
  moderationReason: { type: String, default: "" },
  moderationFlags: { type: [videoModerationFlagSchema], default: [] },
  azureVideoId: { type: String, default: "" },
  azureState: { type: String, default: "" },
  azureProcessedAt: { type: Date, default: null },
  lastModerationAttemptAt: { type: Date, default: null },
  manuallyReviewedAt: { type: Date, default: null },
});

const normE164 = (raw = "") => {
  let v = String(raw || "").trim().replace(/^whatsapp:/i, "").replace(/\s+/g, "");
  if (!v) return "";
  if (v.startsWith("+")) return v;
  if (/^44\d+$/.test(v)) return `+${v}`;
  if (/^0\d{10}$/.test(v)) return `+44${v.slice(1)}`;
  if (/^\d{10,13}$/.test(v)) return v.startsWith("44") ? `+${v}` : `+44${v.replace(/^0?/, "")}`;
  return v;
};

const slugifySegment = (raw = "") =>
  String(raw || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-+/g, "-");

const getFirstUsableInstrument = (instrumentation = []) => {
  if (!Array.isArray(instrumentation)) return "";
  const first = instrumentation.find((item) => item?.instrument)?.instrument || "";
  return slugifySegment(first)
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
};

const buildMusicianSlugBase = ({ firstName = "", lastName = "", instrumentation = [] }) => {
  const first = slugifySegment(firstName);
  const lastInitial = slugifySegment(lastName).charAt(0);
  const instrument = getFirstUsableInstrument(instrumentation);

  const base = [first, lastInitial].filter(Boolean).join("-");
  if (!base) return "";

  return { base, instrument };
};

const musicianSchema = new mongoose.Schema(
  {
    role: {
      type: String,
      enum: ["musician", "agent"],
      default: "musician",
    },
    musicianId: { type: mongoose.Schema.Types.ObjectId, index: true },
    musicianSlug: { type: String, unique: true, sparse: true, index: true },
    mergedIntoMusicianId: { type: mongoose.Schema.Types.ObjectId, ref: 'musician', index: true },
    mergedAt: { type: Date },
    mergedProfileIds: { type: [String], default: undefined },
    mergedProfileSlugs: { type: [String], default: undefined, index: true },
    mergedProfileEmails: { type: [String], default: undefined },
    mergedProfileContacts: { type: [mongoose.Schema.Types.Mixed], default: undefined },

    tagLine: { type: String, maxlength: 160 },
    tagLineSource: {
      type: String,
      enum: ["", "manual", "ai"],
      default: "",
      index: true,
    },
    aiTaglineReviewRequired: { type: Boolean, default: false, index: true },
    aiTaglineGeneratedAt: { type: Date, default: null },
    aiTaglineReviewedAt: { type: Date, default: null },
    aiTaglineSourceHash: { type: String, default: "" },
    aiTaglineModel: { type: String, default: "" },
    aiTaglineGenerationError: { type: String, default: "" },
    tscApprovedBio: { type: String },
    approvedBioSource: {
      type: String,
      enum: ["", "manual", "ai"],
      default: "",
      index: true,
    },
    aiBioReviewRequired: { type: Boolean, default: false, index: true },
    aiBioGeneratedAt: { type: Date, default: null },
    aiBioReviewedAt: { type: Date, default: null },
    aiBioSourceHash: { type: String, default: "" },
    aiBioModel: { type: String, default: "" },
    aiBioGenerationError: { type: String, default: "" },
    bio: { type: String },
    actPreSubmissionImports: {
      type: [new mongoose.Schema({
        submissionId: mongoose.Schema.Types.ObjectId,
        sourceHash: String,
        actName: String,
        notes: String,
        videoLinks: [String],
        submittedBy: String,
        submittedEmail: String,
        bandLeaderName: String,
        bandLeaderEmail: String,
        submittedAt: Date,
        importedAt: Date,
      }, { _id: false })],
      default: undefined,
      select: false,
    },
 // ✅ recommended: normalize in controllers, but adding index helps
    email: { type: String, index: true },
        firstName: { type: String },
    lastName: { type: String },
    phone: { type: String, index: true },
    phoneNormalized: { type: String, index: true },
    dietaryRequirements: { type: String, default: "" },
    whatsappOptIn: { type: Boolean, default: false },
    countyTravelFees: { type: Map, of: Number, default: undefined },
    password: { type: String },
    profilePhoto: { type: String, default: null },
    profileDeletedAt: { type: Date, default: null, index: true },
    privateTestProfile: { type: Boolean, default: false, immutable: true },
    coverHeroImage: { type: String, default: null },

     // ----------------------------
    // ✅ NEW: Invite + Reset fields
    // ----------------------------

    // Invite / first-time set password
    inviteTokenHash: { type: String, default: null, index: true },
    inviteTokenExpires: { type: Date, default: null, index: true },

    // Forgot password reset
    resetTokenHash: { type: String, default: null, index: true },
    resetTokenExpires: { type: Date, default: null, index: true },

    // Force redirect to Security / force reset on next login
    mustChangePassword: { type: Boolean, default: false },

    // Helpful flags for UX / dashboards
    hasSetPassword: { type: Boolean, default: false },
    passwordLastChangedAt: { type: Date, default: null },

    // ----------------------------
    // ✅ NEW: Onboarding / chase tracking
    // Onboarding complete when:
    // - hasSetPassword === true
    // - repertoire.length >= 30
    // - bio is non-empty
    // ----------------------------
    onboardingStatus: {
      type: String,
      enum: ["not_started", "invited", "in_progress", "completed"],
      default: "not_started",
      index: true,
    },

onboardingInvitedAt: { type: Date, default: null, index: true },
lastLoginAt: { type: Date, default: null, index: true },
    onboardingCompletedAt: { type: Date, default: null, index: true },
    onboardingReminderCount: { type: Number, default: 0 },
    onboardingLastRemindedAt: { type: Date, default: null, index: true },

    basicInfo: {
      firstName: { type: String },
      lastName: { type: String },
      phone: { type: String },
      email: { type: String },
    },

    functionBandVideoLinks: [videoLinkSchema],
    originalBandVideoLinks: [videoLinkSchema],
    primaryVideoUrl: { type: String, default: "" },
    socialHighlightPostLinks: [
      {
        title: { type: String, default: "" },
        // The original platform URL is retained for syncing/moderation, but is
        // never rendered on the public profile.
        url: { type: String, default: "" },
        providerMediaId: { type: String, default: "" },
        importStatus: { type: String, enum: ["", "queued", "processing", "ready", "needs_file"], default: "" },
        importError: { type: String, default: "" },
        // Private review evidence; the public serializer explicitly omits it.
        vetting: { type: mongoose.Schema.Types.Mixed, default: null },
        mediaUrl: { type: String, default: "" },
        thumbnailUrl: { type: String, default: "" },
        mediaType: {
          type: String,
          enum: ["image", "video", "embed", "carousel", "unknown"],
          default: "unknown",
        },
        platform: { type: String, default: "" },
        tag: { type: String, maxlength: 60, default: "" },
        visible: { type: Boolean, default: true },
        importedAt: { type: Date, default: null },
        moderationStatus: {
          type: String,
          enum: ["pending", "approved", "rejected"],
          default: "pending",
        },
        moderatedAt: { type: Date, default: null },
      },
    ],
    socialFeedConnectionPreference: {
      type: String,
      enum: ["undecided", "interested", "not_now", "connected"],
      default: "undecided",
    },
    socialFeedPreferenceUpdatedAt: { type: Date, default: null },
    socialConnections: {
      meta: {
        connected: { type: Boolean, default: false },
        accountId: { type: String, default: "" },
        pageId: { type: String, default: "" },
        accessTokenEncrypted: { type: String, default: "", select: false },
        refreshTokenEncrypted: { type: String, default: "", select: false },
        scopes: [{ type: String }],
        expiresAt: { type: Date, default: null },
        connectedAt: { type: Date, default: null },
        lastSyncedAt: { type: Date, default: null },
        lastSyncError: { type: String, default: "" },
      },
      tiktok: {
        connected: { type: Boolean, default: false },
        accountId: { type: String, default: "" },
        accessTokenEncrypted: { type: String, default: "", select: false },
        refreshTokenEncrypted: { type: String, default: "", select: false },
        scopes: [{ type: String }],
        expiresAt: { type: Date, default: null },
        refreshExpiresAt: { type: Date, default: null },
        connectedAt: { type: Date, default: null },
        lastSyncedAt: { type: Date, default: null },
        lastSyncError: { type: String, default: "" },
      },
    },
    tscApprovedFunctionBandVideoLinks: [videoLinkSchema],
    tscApprovedOriginalBandVideoLinks: [videoLinkSchema],
    reviews: [
      {
        reviewId: { type: String, index: true },
        clientFirstName: { type: String, default: "" },
        clientLastName: { type: String, default: "" },
        clientEmail: { type: String, default: "" },
        clientProfilePhoto: { type: String, default: "" },
        eventType: { type: String, default: "" },
        eventLocation: { type: String, default: "" },
        eventDate: { type: Date },
        rating: { type: Number, min: 1, max: 5 },
        comment: { type: String, required: true },
        verified: { type: Boolean, default: false },
        eventMedia: [{ type: String }],
        source: {
          type: String,
          enum: ["musician", "booking", "admin", "imported"],
          default: "musician",
        },
        bookingBoardItemId: { type: mongoose.Schema.Types.ObjectId },
        bookingId: { type: mongoose.Schema.Types.ObjectId },
        actId: { type: mongoose.Schema.Types.ObjectId },
        createdAt: { type: Date, default: Date.now },
      },
    ],

    agreementCheckboxes: [
      {
        termsAndConditions: { type: Boolean, default: false },
        privacyPolicy: { type: Boolean, default: false },
      },
    ],

    transport: {
      canDrive: { type: Boolean, default: undefined },
      hasCar: { type: Boolean, default: undefined },
      londonBased: { type: Boolean, default: undefined },
      confirmedAt: Date,
      confirmationSource: String,
    },

    address: {
      line1: { type: String, default: "" },
      line2: { type: String, default: "" },
      town: { type: String, default: "" },
      county: { type: String, default: "" },
      postcode: { type: String, default: "" },
      country: { type: String, default: "" },
    },

    status: {
      type: String,
      enum: ["pending", "approved", "rejected", "Approved, changes pending"],
      default: "pending",
      set: (v) => (v === "" ? null : v),
    },

    academic_credentials: [
      {
        course: { type: String, default: "" },
        institution: { type: String, default: "" },
        years: { type: String, default: "" },
        education_level: { type: String, default: "" },
      },
    ],

    awards: [
      {
        description: { type: String, default: "" },
        years: { type: String, default: "" },
      },
    ],

    function_bands_performed_with: [
      { function_band_name: String, function_band_leader_email: String },
    ],
    original_bands_performed_with: [
      { original_band_name: String, original_band_leader_email: String },
    ],

    sessions: [
      {
        artist: { type: String, default: "" },
        session_type: { type: String, default: "" },
      },
    ],

    social_media_links: [
      {
        platform: { type: String, default: "" },
        url: { type: String, default: "" },
      },
    ],

    instrumentation: [
      {
        instrument: { type: String, default: "" },
        skill_level: {
          type: String,
          enum: ["Expert", "Intermediate", "Advanced"],
          default: null,
          required: false,
          set: (v) => (v === "" ? null : v),
        },
      },
    ],

    vocals: {

        type: {
  type: [
    {
      type: String,
      enum: [
        "Lead Vocalist",
        "Backing Vocalist",
        "I don't sing",
        "Backing Vocalist-Instrumentalist",
        "Lead Vocalist-Instrumentalist",
      ],
    },
  ],
  default: [],
  required: false,
  set: (v) => {
    if (v === "" || v == null) return [];
    const arr = Array.isArray(v) ? v : [v];
    return arr.map((item) => String(item || "").trim()).filter(Boolean);
  },
},

      gender: {
        type: String,
        enum: ["Male", "Female", "Other", "Non-Binary",""],
        default: "",
      },
      range: {
  type: String,
  enum: [
    "Soprano",
    "Mezzo-Soprano",
    "Alto",
    "Tenor",
    "Baritone",
    "Bass",
    "Not sure",
    "",
  ],
  default: "",
},

      rap: {
        type: String,
        default: "",
        required: false,
      },

      genres: {
        type: [String],
        default: [],
        required: false,
        set: (v) => (Array.isArray(v) ? v : []),
      },
    },

    other_skills: { type: [String], default: [] },
    logistics: { type: [String], default: [] },

    // Structured matching flags. Keep other_skills during the transition so
    // existing profiles continue to match.
    capabilities: {
      soundEngineering: { type: Boolean, default: false, index: true },
      paProvision: { type: Boolean, default: false, index: true },
      lightingProvision: { type: Boolean, default: false, index: true },
      lightingProvisionNeedsCheck: {
        type: Boolean,
        default: false,
        index: true,
      },
    },

    legacyImport: {
      source: { type: String, default: "" },
      mailchimpTags: { type: [String], default: [] },
      importedAt: { type: Date, default: null },
    },

    vocalMics: {
      wireless_vocal_mics: { type: String, default: null, set: (v) => (v === "" ? null : v) },
      wired_vocal_mics: { type: String, default: null, set: (v) => (v === "" ? null : v) },
      wireless_vocal_adapters: { type: String, default: null, set: (v) => (v === "" ? null : v) },
    },

    inEarMonitoring: {
      wired_in_ear_packs: { type: String, default: null, set: (v) => (v === "" ? null : v) },
      wireless_in_ear_packs: { type: String, default: null, set: (v) => (v === "" ? null : v) },
      in_ear_monitors: { type: String, default: null, set: (v) => (v === "" ? null : v) },
    },

    instrumentMics: {
      extra_wired_instrument_mics: { type: String, default: null, set: (v) => (v === "" ? null : v) },
      wireless_horn_mics: { type: String, default: null, set: (v) => (v === "" ? null : v) },
      drum_mic_kit: { type: String, default: null, set: (v) => (v === "" ? null : v) },
    },

    speechMics: {
      wireless_speech_mic: { type: String, default: null, set: (v) => (v === "" ? null : v) },
      wired_speech_mic: { type: String, default: null, set: (v) => (v === "" ? null : v) },
    },

    paSpeakerSpecs: [
      {
        name: { type: String, default: "" },
        quantity: { type: String, default: null, set: (v) => (v === "" ? null : v) },
        wattage: { type: Number, default: 0 },
      },
    ],

    mixingDesk: [{ name: { type: String, default: "" }, quantity: { type: String, default: null, set: (v) => (v === "" ? null : v) }, wattage: { type: Number, default: 0 } }],
    floorMonitorSpecs: [{ name: { type: String, default: "" }, quantity: { type: String, default: null, set: (v) => (v === "" ? null : v) }, wattage: { type: Number, default: 0 } }],

    backline: [{ name: { type: String, default: "" }, quantity: { type: String, default: null, set: (v) => (v === "" ? null : v) }, wattage: { type: Number, default: 0 } }],
    djGearRequired: [{ name: { type: String, default: "" }, quantity: { type: String, default: null, set: (v) => (v === "" ? null : v) }, wattage: { type: Number, default: 0 } }],
    instrumentSpecs: [{ name: { type: String, default: "" }, wattage: { type: Number, default: 0 } }],
    djEquipment: [{ name: { type: String, default: "" }, quantity: { type: String, default: null, set: (v) => (v === "" ? null : v) }, wattage: { type: Number, default: 0 } }],

    cableLogistics: [{ length: { type: String, default: "" }, quantity: { type: String, default: "" } }],
    extensionCableLogistics: [{ length: { type: String, default: "" }, quantity: { type: String, default: "" } }],

    uplights: [{ quantity: { type: String, default: null, set: (v) => (v === "" ? null : v) }, wattage: { type: Number, default: 0 } }],
    tbars: [{ quantity: { type: String, default: null, set: (v) => (v === "" ? null : v) }, wattage: { type: Number, default: 0 } }],
    lightBars: [{ quantity: { type: String, default: null, set: (v) => (v === "" ? null : v) }, wattage: { type: Number, default: 0 } }],
    discoBall: [{ quantity: { type: String, default: null, set: (v) => (v === "" ? null : v) }, wattage: { type: Number, default: 0 } }],
    otherLighting: [{ name: { type: String, default: "" }, quantity: { type: String, default: null, set: (v) => (v === "" ? null : v) }, wattage: { type: Number, default: 0 } }],

    djEquipmentCategories: [
      {
        hasDjTable: { type: Boolean, default: false },
        hasDjBooth: { type: Boolean, default: false },
        hasMixingConsole: { type: Boolean, default: false },
        hasCdjs: { type: Boolean, default: false },
        hasVinylDecks: { type: Boolean, default: false },
      },
    ],

    additionalEquipment: {
      mic_stands: { type: String, default: null, set: (v) => (v === "" ? null : v) },
      di_boxes: { type: String, default: null, set: (v) => (v === "" ? null : v) },
      wireless_guitar_jacks: { type: String, default: null, set: (v) => (v === "" ? null : v) },
    },

    digitalWardrobeBlackTie: { type: [String], default: [] },
    digitalWardrobeFormal: { type: [String], default: [] },
    digitalWardrobeSmartCasual: { type: [String], default: [] },
    digitalWardrobeSessionAllBlack: { type: [String], default: [] },
    additionalImages: { type: [String], default: [] },

    coverMp3s: { type: [{ title: String, url: String }], default: [] },
    originalMp3s: { type: [{ title: String, url: String }], default: [] },
    // Private identity variants used only to clean public audio titles.
    audioTitlePrivacyAliases: { type: [String], default: [] },

    customRepertoire: { type: String, default: "" },
    selectedSongs: [
      {
        title: { type: String, default: "" },
        artist: { type: String, default: "" },
        genre: { type: String, default: "" },
        year: { type: String, default: null, set: (v) => (v === "" ? null : v) },
      },
    ],

    // ✅ Deputy / musician repertoire (used by moderation append route)
    // Stored as plain objects; year is numeric for consistent dedupe + sorting.
    repertoire: [
      {
        title: { type: String, default: "" },
        artist: { type: String, default: "" },
        genre: { type: String, default: "" },
        year: {
          type: Number,
          default: null,
          set: (v) => (v === "" || v == null ? null : Number(v)),
        },
      },
    ],

    deputy_contract_signed: { type: String, default: null, set: (v) => (v === "" ? null : v) },
   bank_account: {
      sort_code: {
        type: String,
        select: false,
        default: "",
        set: (v) => (v ?? "").toString().replace(/\D/g, ""),
      },
      account_number: {
        type: String,
        select: false,
        default: "",
        set: (v) => (v ?? "").toString().replace(/\D/g, ""),
      },
      account_name: { type: String, select: false, default: "" },
      account_type: {
        type: String,
        select: false,
        enum: ["Personal", "Business", ""],
        default: "",
      },
    },
resetTokens: [
  {
    hash: String,
    expires: Date,
    createdAt: Date,
  },
],
    stripeConnect: {
      accountId: { type: String, default: "" },
      onboardingComplete: { type: Boolean, default: false },
      chargesEnabled: { type: Boolean, default: false },
      payoutsEnabled: { type: Boolean, default: false },
      detailsSubmitted: { type: Boolean, default: false },
    },
    stripeConnectHistory: [
      {
        accountId: { type: String, required: true },
        resetAt: { type: Date, default: Date.now },
        reason: { type: String, default: "user_requested_reset" },
      },
    ],

    dateRegistered: { type: Date, default: Date.now },
    profileLastEditedAt: { type: Date, default: null },
profileLastReviewedAt: { type: Date, default: null },
profileUpdatedByUser: { type: Boolean, default: false },
  },
  { minimize: false, strict: true },
  { timestamps: true }
);

musicianSchema.pre("validate", async function (next) {
  try {
    for (const field of ['coverMp3s', 'originalMp3s']) {
      for (const [index, track] of (this[field] || []).entries()) {
        track.title = cleanAudioTitle(track.title, this, {category: field === 'originalMp3s' ? 'original' : 'cover', index});
      }
    }
    if (!this.musicianId) this.musicianId = this._id;

    if (this.phone) {
      const n = normE164(this.phone);
      if (!this.phoneNormalized || this.phoneNormalized !== n) this.phoneNormalized = n;
    }

    if (!this.basicInfo) this.basicInfo = {};
    if (!this.basicInfo.firstName) this.basicInfo.firstName = this.firstName || "";
    if (!this.basicInfo.lastName) this.basicInfo.lastName = this.lastName || "";
    if (!this.basicInfo.phone) this.basicInfo.phone = this.phone || "";
    if (!this.basicInfo.email) this.basicInfo.email = this.email || "";

    const shouldRefreshSlug =
      !this.musicianSlug ||
      this.isModified("firstName") ||
      this.isModified("lastName") ||
      this.isModified("basicInfo.firstName") ||
      this.isModified("basicInfo.lastName") ||
      this.isModified("instrumentation");

    if (shouldRefreshSlug) {
      const nameSource = {
        firstName: this.firstName || this.basicInfo?.firstName || "",
        lastName: this.lastName || this.basicInfo?.lastName || "",
        instrumentation: this.instrumentation || [],
      };

      const built = buildMusicianSlugBase(nameSource);
      if (built?.base) {
        const candidates = [
          built.base,
          built.instrument ? `${built.base}-${built.instrument}` : "",
          built.instrument
            ? `${built.base}-${built.instrument}-${String(this._id).slice(-6).toLowerCase()}`
            : `${built.base}-${String(this._id).slice(-6).toLowerCase()}`,
        ].filter(Boolean);

        const Musician = this.constructor;
        let chosenSlug = candidates[candidates.length - 1];

        for (const candidate of candidates) {
          const existing = await Musician.findOne({
            musicianSlug: candidate,
            _id: { $ne: this._id },
          })
            .select("_id musicianSlug")
            .lean();

          if (!existing) {
            chosenSlug = candidate;
            break;
          }
        }

        this.musicianSlug = chosenSlug;
      }
    }

    // ✅ Auto-compute onboarding status (Option B logic)
    const bioText = String(this.bio || "").trim();
    const repCount = Array.isArray(this.repertoire) ? this.repertoire.length : 0;
    const hasPw = this.hasSetPassword === true;

    const onboardingComplete = hasPw && repCount >= 30 && bioText.length > 0;

    if (onboardingComplete) {
      this.onboardingStatus = "completed";
      if (!this.onboardingCompletedAt) this.onboardingCompletedAt = new Date();
    } else {
      // invited = invitedAt exists AND lastLoginAt is null
      if (this.onboardingInvitedAt && !this.lastLoginAt) {
        this.onboardingStatus = "invited";
      }
      // in_progress = they've logged in at least once but aren't complete
      else if (this.lastLoginAt) {
        this.onboardingStatus = "in_progress";
      } else {
        this.onboardingStatus = "not_started";
      }

      // if requirements no longer met, clear completedAt
      if (this.onboardingCompletedAt) this.onboardingCompletedAt = null;
    }

    next();
  } catch (err) {
    next(err);
  }
});

musicianSchema.index({ status: 1 });
musicianSchema.index({ "instrumentation.instrument": 1 });
musicianSchema.index({ other_skills: 1 });
musicianSchema.index({ musicianSlug: 1 }, { unique: true, sparse: true });

const musicianModel =
  mongoose.models.musician || mongoose.model("musician", musicianSchema);

export default musicianModel;
