import { enqueueHighlightVetting } from '../services/socialHighlightVettingWorker.js';
import { mergeSocialHighlightSubmissions } from '../services/socialHighlightSubmission.js';
import { enqueueSocialHighlight } from '../services/socialHighlightImportWorker.js';
import { hostedSocialVideo } from '../services/socialHighlightVideoDownload.js';
import { cleanMusicianAudioLists } from '../services/musicianAudioTitles.js';
import { getMusicianConnections } from '../services/musicianConnectionsService.js';
import { musicianDirectoryVisibility, canSeeMusicianInDirectory } from '../services/musicianDirectoryVisibility.js';
import { findMusicianByIdOrSlug } from '../services/musicianIdentityService.js';
import express from "express";
import Stripe from "stripe";
import multer from "multer";
import mongoose from "mongoose";
import nodemailer from "nodemailer";
import { autosaveMusicianMedia, emailContract } from "../controllers/musicianController.js";
import upload from "../middleware/multer.js";
import receiveMusicianVideo from '../middleware/musicianVideoUpload.js';
import agentAuth from "../middleware/agentAuth.js";
import verifyToken from "../middleware/musicianAuth.js";
import requireStaffAuth from "../middleware/requireStaffAuth.js";
import cloudinary from "../config/cloudinary.js";
import { saveInstagramHighlightImage } from "../services/socialHighlightImageService.js";
import musicianModel from "../models/musicianModel.js";
import actModel from "../models/actModel.js";
import PendingSong from "../models/pendingSongModel.js";
import {
  appendDeputyRepertoire,
  suggestDeputies,
  createStripeConnectOnboardingLink,
} from "../controllers/musicianController.js";
import {
  addAct, listActs, removeAct, singleAct, updateActStatus, loginMusician, saveActDraft, saveAmendmentDraft,
  approveAmendment, registerDeputy, listPendingDeputies, approveDeputy,
  rejectDeputy, updateAct, rejectAct, refreshAccessToken, logoutMusician, getDeputyById
} from "../controllers/musicianController.js";
import bookingModel from "../models/bookingModel.js";
import { autosaveMusicianForm, listAutosaveHistory } from "../controllers/musicianAutosave.controller.js";
import bcrypt from "bcryptjs";
import { getStripeConnectPayoutStatus } from "../controllers/deputyJobController.js";
import { resetStripeConnectAccount } from "../controllers/account.js";
import { generateAndPublishMusicianBio } from "../services/musicianBioService.js";
import {
  getLatestMusicianBioBackfillJob,
  getMusicianBioBackfillJob,
  startMusicianBioBackfill,
} from "../services/musicianBioBackfillService.js";
import {
  listMyMusicianVideos,
  refreshMusicianVideoSubmission,
  setPreferredMusicianVideo,
  uploadMusicianVideo,
  authoriseMusicianVideoUpload,
  getMusicianVideoThumbnail,
  uploadMusicianVideoThumbnail,
  reviewMusicianVideoThumbnail,
} from "../controllers/musicianVideoSubmissionController.js";

const router = express.Router();

const stripeSecretKey = process.env.STRIPE_SECRET_KEY || "";

const stripe = stripeSecretKey
  ? new Stripe(stripeSecretKey, { apiVersion: "2024-06-20" })
  : null;

router.post("/:id/video-submissions", verifyToken, authoriseMusicianVideoUpload, receiveMusicianVideo, uploadMusicianVideo);
router.get("/:id/video-submissions", verifyToken, listMyMusicianVideos);
router.post("/:id/video-submissions/:submissionId/refresh", verifyToken, refreshMusicianVideoSubmission);
router.patch("/:id/video-submissions/:submissionId/preferred", verifyToken, setPreferredMusicianVideo);
const thumbnailUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } });
router.get("/:id/video-submissions/:submissionId/thumbnail", verifyToken, getMusicianVideoThumbnail);
router.post("/:id/video-submissions/:submissionId/thumbnail", verifyToken, (req, res, next) => {
  thumbnailUpload.single("thumbnail")(req, res, error => error
    ? res.status(error.code === "LIMIT_FILE_SIZE" ? 413 : 400).json({ success: false, message: "Choose one JPG, PNG or WebP thumbnail, up to 5 MB" })
    : next());
}, uploadMusicianVideoThumbnail);
router.patch("/:id/video-submissions/:submissionId/thumbnail/review", verifyToken, reviewMusicianVideoThumbnail);

if (!stripeSecretKey) {
  console.warn("⚠️ STRIPE_SECRET_KEY missing — Stripe routes will be limited/disabled.");
}

const isObjectIdLike = (value = "") => mongoose.Types.ObjectId.isValid(String(value || ""));

const sanitizePublicMusician = (doc) => {
  if (!doc || doc.privateTestProfile || doc.profileDeletedAt) return null;
  const publicFields = [
    "_id",
    "musicianId",
    "musicianSlug",
    "firstName",
    "lastName",
    "name",
    "role",
    "status",
    "bio",
    "tscApprovedBio",
    "tagLine",
    "profilePhoto",
    "coverHeroImage",
    "additionalImages",
    "digitalWardrobeBlackTie",
    "digitalWardrobeFormal",
    "digitalWardrobeSmartCasual",
    "digitalWardrobeSessionAllBlack",
    "instrumentation",
    "vocals",
    "other_skills",
    "logistics",
    "functionBandVideoLinks",
    "originalBandVideoLinks",
    "primaryVideoUrl",
    "tscApprovedFunctionBandVideoLinks",
    "tscApprovedOriginalBandVideoLinks",
    "socialHighlightPostLinks",
    "coverMp3s",
    "originalMp3s",
    "selectedSongs",
    "repertoire",
    "academic_credentials",
    "awards",
    "function_bands_performed_with",
    "original_bands_performed_with",
    "sessions",
    "reviews",
  ];

  const sanitized = {};
  for (const field of publicFields) {
    if (doc[field] !== undefined) sanitized[field] = doc[field];
  }

  sanitized.reviews = (Array.isArray(doc.reviews) ? doc.reviews : []).map(
    (review) => {
      const publicReview = { ...review };
      delete publicReview.clientEmail;
      return publicReview;
    },
  );

  const instagramSnapshotUrl = (value) => {
    try {
      const parsed = new URL(String(value || ""));
      if (!/(^|\.)instagram\.com$/i.test(parsed.hostname)) return "";
      const shortcode = parsed.pathname.match(/^\/(?:p|reel|tv)\/([A-Za-z0-9_-]+)/i)?.[1];
      return shortcode ? `https://www.instagram.com/p/${shortcode}/media/?size=l` : "";
    } catch {
      return "";
    }
  };

  sanitized.socialHighlightPostLinks = (
    Array.isArray(doc.socialHighlightPostLinks)
      ? doc.socialHighlightPostLinks
      : []
  )
    .filter(
      (post) =>
        post?.visible !== false &&
        post?.moderationStatus === "approved" &&
        (post?.mediaUrl || post?.thumbnailUrl),
    )
    .map((post) => ({
      _id: post?._id,
      title: post?.title || "",
      mediaUrl: post?.mediaUrl || post?.thumbnailUrl,
      thumbnailUrl: post?.thumbnailUrl || post?.mediaUrl,
      mediaType: post?.mediaType === "unknown" ? "image" : post?.mediaType || "image",
      platform: post?.platform || (instagramSnapshotUrl(post?.url) ? "instagram" : ""),
      tag: post?.tag || "",
    }));

  // Also protect historical/imported records and direct database updates.
  Object.assign(sanitized, cleanMusicianAudioLists(doc));
  return sanitized;
};

const resolveMusicianObjectId = async (value) => {
  const doc = await findMusicianByIdOrSlug(value);
  return doc?._id ? String(doc._id) : null;
};

const canUserAccessAct = ({ user, act }) => {
  if (!user || !act) return false;

  const userRole = String(user.role || "").trim().toLowerCase();
  if (userRole === "agent") return true;

  const userId = String(
    user.id || user._id || user.userId || user.musicianId || ""
  ).trim();

  if (!userId) return false;

  const candidateIds = [
    act.createdBy,
    act.owner,
    act.ownerId,
    act.registeredBy,
    act.userId,
    act.musicianId,
  ]
    .flatMap((value) => {
      if (Array.isArray(value)) return value;
      return value ? [value] : [];
    })
    .map((value) => {
      if (!value) return "";
      if (typeof value === "string") return value.trim();
      if (typeof value === "object" && value?._id) return String(value._id).trim();
      return String(value).trim();
    })
    .filter(Boolean);

  return candidateIds.includes(userId);
};

// ⚠️ removed the router.use(...) CORS shim – global CORS in server.js handles it

const uploadFields = upload.fields([
  { name: "images", maxCount: 30 },
  { name: "pliFile", maxCount: 1 },
  { name: "patFile", maxCount: 1 },
  { name: "riskAssessment", maxCount: 1 },
  { name: "videos", maxCount: 30 },
  { name: "mp3s", maxCount: 20 },
  { name: "coverMp3s", maxCount: 20 },
  { name: "originalMp3s", maxCount: 20 },
  { name: "profilePicture", maxCount: 1 },
  { name: "coverHeroImage", maxCount: 1 },
  { name: "digitalWardrobeBlackTie", maxCount: 30 },
  { name: "digitalWardrobeFormal", maxCount: 30 },
  { name: "digitalWardrobeSmartCasual", maxCount: 30 },
  { name: "digitalWardrobeSessionAllBlack", maxCount: 30 },
  { name: "additionalImages", maxCount: 50 },
]);

/* ---------------- AUTH (musician) ---------------- */
router.post("/auth/register", uploadFields, registerDeputy);
router.post("/auth/login", loginMusician);
router.post("/auth/refresh", refreshAccessToken);
router.post("/auth/logout", logoutMusician);

/* ---------------- Account (musician) ---------------- */
// Base: /api/musician/account/*

const getAuthUserId = (req) =>
  req.user?.id || req.user?._id || req.user?.userId || req.user?.musicianId;

const ownBankAccount = (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  const id = getAuthUserId(req);
  if (!['musician', 'deputy'].includes(req.user?.role) || !mongoose.isValidObjectId(id)) {
    return res.status(403).json({ message: 'Sign in to your musician account.' });
  }
  req.bankAccountOwner = { _id: id, mergedIntoMusicianId: null, profileDeletedAt: null };
  next();
};

router.get('/account/bank-details', verifyToken, ownBankAccount, async (req, res) => {
  try {
    const doc = await musicianModel.findOne(req.bankAccountOwner).select('bank_account').lean();
    if (!doc) return res.status(404).json({ message: 'Musician account not found.' });
    const bank = doc.bank_account;
    const complete = Boolean(bank?.account_name?.trim() && /^\d{6}$/.test(bank.sort_code) && /^\d{8}$/.test(bank.account_number));
    return res.json({ complete, ending: complete ? bank.account_number.slice(-4) : '' });
  } catch {
    return res.status(500).json({ message: 'Could not load your bank details status.' });
  }
});

router.put('/account/bank-details', verifyToken, ownBankAccount, async (req, res) => {
  const { accountName, accountType, sortCode, accountNumber, currentPassword } = req.body || {};
  const sort = typeof sortCode === 'string' ? sortCode.replace(/[\s-]/g, '') : '';
  const number = typeof accountNumber === 'string' ? accountNumber.replace(/\s/g, '') : '';
  const name = typeof accountName === 'string' ? accountName.trim() : '';
  if (!name || name.length > 150 || /^\s*[=+@-]/.test(name) || /[\u0000-\u001f\u007f]/.test(name) || !['Personal', 'Business'].includes(accountType) || !/^\d{6}$/.test(sort) || !/^\d{8}$/.test(number)) {
    return res.status(400).json({ message: 'Enter the exact account name, account type, six-digit sort code and eight-digit account number.' });
  }
  if (typeof currentPassword !== 'string' || !currentPassword || currentPassword.length > 256) {
    return res.status(400).json({ message: 'Enter your current password to confirm the change.' });
  }
  try {
    const doc = await musicianModel.findOne(req.bankAccountOwner).select('+password').lean();
    if (!doc) return res.status(404).json({ message: 'Musician account not found.' });
    if (!doc.password || !await bcrypt.compare(currentPassword, doc.password)) {
      return res.status(403).json({ message: 'Current password is incorrect.' });
    }
    const result = await musicianModel.updateOne({ ...req.bankAccountOwner, password: doc.password }, { $set: {
      bank_account: { account_name: name, account_type: accountType, sort_code: sort, account_number: number },
    } }, { runValidators: true });
    if (!result.matchedCount) return res.status(409).json({ message: 'Your account changed. Sign in again and retry.' });
    return res.json({ complete: true, ending: number.slice(-4) });
  } catch {
    return res.status(500).json({ message: 'Could not save your bank details. Please try again.' });
  }
});

const hashPassword = async (pw) => {
  const salt = await bcrypt.genSalt(10);
  return bcrypt.hash(String(pw), salt);
};

// POST /api/musician/account/change-password
router.post("/account/change-password", verifyToken, async (req, res) => {
  try {
    const userId = getAuthUserId(req);
    const currentPassword = String(req.body?.currentPassword || "");
    const newPassword = String(req.body?.newPassword || "");

    if (!userId) return res.status(401).json({ success: false, message: "Unauthorised." });
    if (!currentPassword || !newPassword) {
      return res.status(400).json({ success: false, message: "currentPassword and newPassword are required." });
    }
    if (newPassword.length < 8) {
      return res.status(422).json({ success: false, message: "New password must be at least 8 characters." });
    }

    const user = await musicianModel.findById(userId);
    if (!user) return res.status(404).json({ success: false, message: "User not found" });

    if (!user.password) {
      return res.status(400).json({
        success: false,
        message: "No password set yet. Please use the reset/set password flow.",
      });
    }

    const ok = await bcrypt.compare(currentPassword, user.password);
    if (!ok) return res.status(401).json({ success: false, message: "Current password is incorrect." });

    user.password = await hashPassword(newPassword);
    user.mustChangePassword = false;
    user.hasSetPassword = true;
    user.passwordLastChangedAt = new Date();
    await user.save();

    return res.json({ success: true });
  } catch (err) {
    console.error("❌ /account/change-password failed:", err);
    return res.status(500).json({ success: false, message: "Password update failed." });
  }
});

// POST /api/musician/account/change-email
router.post("/account/change-email", verifyToken, async (req, res) => {
  try {
    const userId = getAuthUserId(req);
    const newEmail = String(req.body?.newEmail || "").trim().toLowerCase();
    const currentPassword = String(req.body?.currentPassword || "");

    if (!userId) return res.status(401).json({ success: false, message: "Unauthorised." });
    if (!newEmail || !currentPassword) {
      return res.status(400).json({ success: false, message: "newEmail and currentPassword are required." });
    }
    if (!/.+@.+\..+/.test(newEmail)) {
      return res.status(422).json({ success: false, message: "Please enter a valid email address." });
    }

    const user = await musicianModel.findById(userId);
    if (!user) return res.status(404).json({ success: false, message: "User not found" });

    const ok = await bcrypt.compare(currentPassword, user.password || "");
    if (!ok) return res.status(401).json({ success: false, message: "Current password is incorrect." });

    const existing = await musicianModel.findOne({ email: newEmail, _id: { $ne: user._id } });
    if (existing) return res.status(409).json({ success: false, message: "That email is already in use." });

    user.email = newEmail;
    if (!user.basicInfo) user.basicInfo = {};
    user.basicInfo.email = newEmail;

    await user.save();
    return res.json({ success: true, email: newEmail });
  } catch (err) {
    console.error("❌ /account/change-email failed:", err);
    return res.status(500).json({ success: false, message: "Email update failed." });
  }
});

// POST /api/musician/account/change-phone
router.post("/account/change-phone", verifyToken, async (req, res) => {
  try {
    const userId = getAuthUserId(req);
    const newPhone = String(req.body?.newPhone || "").trim();
    const currentPassword = String(req.body?.currentPassword || "");

    if (!userId) return res.status(401).json({ success: false, message: "Unauthorised." });
    if (!newPhone || !currentPassword) {
      return res.status(400).json({ success: false, message: "newPhone and currentPassword are required." });
    }

    const user = await musicianModel.findById(userId);
    if (!user) return res.status(404).json({ success: false, message: "User not found" });

    const ok = await bcrypt.compare(currentPassword, user.password || "");
    if (!ok) return res.status(401).json({ success: false, message: "Current password is incorrect." });

    user.phone = newPhone;
    if (!user.basicInfo) user.basicInfo = {};
    user.basicInfo.phone = newPhone;

    await user.save(); // your pre('validate') will update phoneNormalized
    return res.json({ success: true, phone: newPhone });
  } catch (err) {
    console.error("❌ /account/change-phone failed:", err);
    return res.status(500).json({ success: false, message: "Phone update failed." });
  }
});

// GET /api/musician/account/stripe-connect/status
router.get("/account/stripe-connect/status", verifyToken, async (req, res) => {
  try {
    const userId = getAuthUserId(req);
    if (!userId) {
      return res.status(401).json({ success: false, message: "Unauthorised." });
    }

    const user = await musicianModel.findById(userId);
    if (!user) {
      return res.status(404).json({ success: false, message: "User not found" });
    }

    let stripeConnect = user.stripeConnect || {
      accountId: "",
      onboardingComplete: false,
      chargesEnabled: false,
      payoutsEnabled: false,
      detailsSubmitted: false,
    };

    const accountId = String(stripeConnect.accountId || "").trim();

    if (accountId && stripe) {
      try {
        const account = await stripe.accounts.retrieve(accountId);

        const refreshedStripeConnect = {
          ...stripeConnect,
          accountId,
          onboardingComplete: Boolean(account.details_submitted && account.payouts_enabled),
          chargesEnabled: Boolean(account.charges_enabled),
          payoutsEnabled: Boolean(account.payouts_enabled),
          detailsSubmitted: Boolean(account.details_submitted),
        };

        const hasChanged =
          Boolean(user.stripeConnect?.onboardingComplete) !== Boolean(refreshedStripeConnect.onboardingComplete) ||
          Boolean(user.stripeConnect?.chargesEnabled) !== Boolean(refreshedStripeConnect.chargesEnabled) ||
          Boolean(user.stripeConnect?.payoutsEnabled) !== Boolean(refreshedStripeConnect.payoutsEnabled) ||
          Boolean(user.stripeConnect?.detailsSubmitted) !== Boolean(refreshedStripeConnect.detailsSubmitted);

        if (hasChanged) {
          user.stripeConnect = refreshedStripeConnect;
          user.markModified("stripeConnect");
          await user.save();
        }

        stripeConnect = refreshedStripeConnect;
      } catch (stripeErr) {
        console.error("❌ Failed to refresh Stripe Connect status from Stripe:", stripeErr);
      }
    }

    return res.json({
      success: true,
      stripeConnect,
    });
  } catch (err) {
    console.error("❌ /account/stripe-connect/status failed:", err);
    return res.status(500).json({ success: false, message: "Failed to fetch Stripe Connect status." });
  }
});

// POST /api/musician/account/stripe-connect/onboarding-link
router.post(
  "/account/stripe-connect/onboarding-link",
  verifyToken,
  createStripeConnectOnboardingLink
);

router.post(
  "/account/stripe-connect/reset",
  verifyToken,
  resetStripeConnectAccount
);

router.get(
  "/account/payout-status",
  verifyToken,
  getStripeConnectPayoutStatus
);

router.post(
  "/autosave/media",
  verifyToken,
  uploadFields,
  autosaveMusicianMedia
);
/* ---------------- Deputy registration ---------------- */
router.post("/moderation/register-deputy", uploadFields, registerDeputy);

router.post("/moderation/deputy/:id/social-highlights/:postId/import", requireStaffAuth, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id) || !mongoose.isValidObjectId(req.params.postId)) return res.status(404).json({ success: false, message: "Highlight not found" });
    const musician = await musicianModel.findById(req.params.id).select("socialHighlightPostLinks");
    const post = musician?.socialHighlightPostLinks?.id(req.params.postId);
    if (!post) return res.status(404).json({ success: false, message: "Highlight not found" });
    const job = await enqueueSocialHighlight(musician._id, post, { retry: true });
    if (!job) return res.status(400).json({ success: false, message: "Use a supported video link that is visible and has not been rejected." });
    return res.json({ success: true, status: job.status });
  } catch (error) { return res.status(400).json({ success: false, message: error.message }); }
});

router.post("/moderation/deputy/:id/social-highlights/:postId/vet", requireStaffAuth, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id) || !mongoose.isValidObjectId(req.params.postId)) return res.status(404).json({ success: false, message: "Highlight not found" });
    const musician = await musicianModel.findById(req.params.id).select("socialHighlightPostLinks profileDeletedAt privateTestProfile");
    if (!musician || musician.profileDeletedAt || musician.privateTestProfile) return res.status(404).json({ success: false, message: "Highlight not found" });
    const post = musician.socialHighlightPostLinks.id(req.params.postId);
    const job = await enqueueHighlightVetting(musician._id, post, { retry: true });
    if (!job) return res.status(400).json({ success: false, message: "Only visible, pending hosted videos can be automatically checked." });
    return res.json({ success: true, status: job.status });
  } catch (error) { return res.status(400).json({ success: false, message: error.message }); }
});

router.post("/moderation/deputy/:id/social-highlights/:postId/approve", requireStaffAuth, async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id) || !mongoose.isValidObjectId(req.params.postId)) return res.status(404).json({ success: false, message: "Highlight not found" });
    const musician = await musicianModel.findById(req.params.id).select("socialHighlightPostLinks");
    const post = musician?.socialHighlightPostLinks?.id(req.params.postId);
    if (!post) return res.status(404).json({ success: false, message: "Highlight not found" });
    const sourceUrl = post.url;
    const saved = hostedSocialVideo(post)
      ? { moderationStatus: "approved", moderatedAt: new Date() }
      : await saveInstagramHighlightImage(post, {
      musicianId: musician._id,
      upload: (bytes, options) => new Promise((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream(options, (error, result) => error ? reject(error) : resolve(result));
        stream.end(bytes);
      }),
    });
    const fields = Object.fromEntries(Object.entries(saved).map(([key, value]) => [`socialHighlightPostLinks.$[post].${key}`, value]));
    const result = await musicianModel.updateOne({ _id: musician._id }, { $set: fields }, { arrayFilters: [{ "post._id": post._id, "post.url": sourceUrl }] });
    if (!result.modifiedCount) return res.status(409).json({ success: false, message: "This highlight changed. Refresh and review it again." });
    return res.json({ success: true, post: { ...post.toObject(), ...saved } });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message || "Could not save the highlight image." });
  }
});

// Save updates to an existing deputy during moderation (no signature required)
router.patch("/moderation/deputy/:id/save", verifyToken, async (req, res) => {
  try {
    const { id } = req.params;
    const stripBlankSubdocumentIds = (value) => {
      if (Array.isArray(value)) return value.map(stripBlankSubdocumentIds);
      if (!value || typeof value !== "object") return value;
      return Object.fromEntries(
        Object.entries(value)
          .filter(([key, item]) => !(key === "_id" && String(item || "").trim() === ""))
          .map(([key, item]) => [key, stripBlankSubdocumentIds(item)]),
      );
    };
    const updates = stripBlankSubdocumentIds(req.body || {});

    const doc = await musicianModel.findById(id);
    if (!doc) return res.status(404).json({ success: false, message: "Musician not found" });

    // --- normalize band refs (same logic as registerDeputy) ---
    const normalizeBandRefs = (arr, nameKey, emailKey) =>
      (Array.isArray(arr) ? arr : [])
        .map((x) => ({
          [nameKey]: String(x?.[nameKey] || "").trim(),
          [emailKey]: String(x?.[emailKey] || "").trim().toLowerCase(),
        }))
        .filter((x) => x[nameKey] || x[emailKey]);

    if ("function_bands_performed_with" in updates) {
      updates.function_bands_performed_with = normalizeBandRefs(
        updates.function_bands_performed_with,
        "function_band_name",
        "function_band_leader_email"
      );
    }

    if ("original_bands_performed_with" in updates) {
      updates.original_bands_performed_with = normalizeBandRefs(
        updates.original_bands_performed_with,
        "original_band_name",
        "original_band_leader_email"
      );
    }

    if (Object.prototype.hasOwnProperty.call(updates, "tscApprovedBio")) {
      updates.approvedBioSource = "manual";
      updates.aiBioReviewRequired = false;
      updates.aiBioReviewedAt = new Date();
      updates.aiBioGenerationError = "";
    }
    if (Object.prototype.hasOwnProperty.call(updates, "tagLine")) {
      updates.tagLineSource = "manual";
      updates.aiTaglineReviewRequired = false;
      updates.aiTaglineReviewedAt = new Date();
      updates.aiTaglineGenerationError = "";
    }

    if (Array.isArray(updates.socialHighlightPostLinks)) {
      updates.socialHighlightPostLinks = mergeSocialHighlightSubmissions(updates.socialHighlightPostLinks, doc.socialHighlightPostLinks || []);
    }
    // ✅ Use mongoose setter (casts + marks modified properly)
    doc.set(updates);

    // Some imported legacy video rows contain `_id: ""`. Rebuild those
    // subdocuments so Mongoose assigns valid IDs instead of blocking any
    // otherwise unrelated moderation save.
    [
      "functionBandVideoLinks",
      "originalBandVideoLinks",
      "tscApprovedFunctionBandVideoLinks",
      "tscApprovedOriginalBandVideoLinks",
    ].forEach((field) => {
      if (!Array.isArray(doc[field])) return;
      doc[field] = doc[field].map((item) => {
        const plain = typeof item?.toObject === "function"
          ? item.toObject({ depopulate: true })
          : { ...(item || {}) };
        if (!mongoose.isValidObjectId(plain?._id)) delete plain._id;
        return plain;
      });
      doc.markModified(field);
    });

    // (extra safety for nested arrays/subdocs)
    if ("function_bands_performed_with" in updates) doc.markModified("function_bands_performed_with");
    if ("original_bands_performed_with" in updates) doc.markModified("original_bands_performed_with");

    // Status tweak
    if ((doc.status || "").toLowerCase() === "approved") {
      doc.status = "Approved, changes pending";
    }

    await doc.save();

    console.log("PATCH keys:", Object.keys(req.body || {}));
console.log("PATCH function_bands_performed_with:", req.body?.function_bands_performed_with);
console.log("PATCH original_bands_performed_with:", req.body?.original_bands_performed_with);

    return res.json({
      success: true,
      message: "Deputy changes saved",
      deputy: { _id: doc._id, email: doc.email, status: doc.status },
    });
  } catch (err) {
    console.error("❌ save deputy (moderation) failed:", err);
    return res.status(500).json({ success: false, message: "Failed to save deputy" });
  }
});

router.post(
  "/moderation/deputy/:id/request-video-resubmission",
  verifyToken,
  agentAuth,
  async (req, res) => {
    try {
      const musician = await musicianModel.findById(req.params.id).lean();
      if (!musician) {
        return res.status(404).json({ success: false, message: "Musician not found" });
      }

      const email = String(musician.email || musician?.basicInfo?.email || "").trim();
      if (!email) {
        return res.status(400).json({ success: false, message: "This musician has no email address" });
      }

      const firstName = String(musician.firstName || musician?.basicInfo?.firstName || "there").trim();
      const category = req.body?.category === "original" ? "original" : "function";
      const submittedUrl = String(req.body?.url || "").trim();
      const suppliedReason = String(req.body?.reason || "").trim().slice(0, 800);
      const reason = suppliedReason || "The supplied link is not a clean, directly playable profile video.";
      const portalUrl = `${String(process.env.ADMIN_FRONTEND_URL || "https://admin.thesupremecollective.co.uk").replace(/\/$/, "")}/edit-deputy/${musician._id}`;
      const smtpPort = Number(process.env.SMTP_PORT || 587);
      const smtpUser = process.env.SMTP_USER || process.env.GMAIL_USER;
      const smtpPass = process.env.SMTP_PASS || process.env.GMAIL_PASS;
      if (!smtpUser || !smtpPass) throw new Error("Email service is not configured");

      const transporter = nodemailer.createTransport(
        process.env.SMTP_HOST
          ? {
              host: process.env.SMTP_HOST,
              port: smtpPort,
              secure: smtpPort === 465,
              auth: { user: smtpUser, pass: smtpPass },
            }
          : { service: "gmail", auth: { user: smtpUser, pass: smtpPass } },
      );

      const fromAddress = process.env.EMAIL_FROM_ADDRESS || process.env.EMAIL_FROM || smtpUser;
      const adminEmail = process.env.AGENT_EMAIL || "hello@thesupremecollective.co.uk";
      const typeLabel = category === "original" ? "original music" : "function-band";
      const escapeHtml = (value) =>
        String(value || "").replace(/[&<>"']/g, (character) => ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[character]);
      const safeFirstName = escapeHtml(firstName);
      const safeSubmittedUrl = escapeHtml(submittedUrl);
      const safeReason = escapeHtml(reason);

      await transporter.sendMail({
        from: `"The Supreme Collective" <${fromAddress}>`,
        to: email,
        bcc: adminEmail,
        replyTo: process.env.SMTP_REPLY_TO || adminEmail,
        subject: "Please resubmit your profile video",
        text: `Hi ${firstName},\n\nThanks for submitting your ${typeLabel} video. We cannot approve this version for your profile for the following reason:\n\n${reason}\n\nPlease sign in and replace it with a clean, directly playable YouTube or Vimeo video link, or upload the original video file.\n\nUpdate your profile: ${portalUrl}\n\nProfile videos must be unbranded and must not show contact details, social handles, website addresses or a performer's full name.\n\nThank you,\nThe Supreme Collective`,
        html: `
          <div style="font-family:Arial,sans-serif;color:#1f2937;line-height:1.6;max-width:640px;margin:auto">
            <h2 style="color:#111827">A quick update to your profile video</h2>
            <p>Hi ${safeFirstName},</p>
            <p>Thanks for submitting your ${typeLabel} video. We cannot approve this version for your profile for the following reason:</p>
            <p style="background:#fef2f2;border-left:4px solid #dc2626;padding:12px"><strong>${safeReason}</strong></p>
            <p>Please replace it with a clean, directly playable <strong>YouTube or Vimeo video link</strong>, or upload the original video file.</p>
            <p><a href="${portalUrl}" style="display:inline-block;background:#ff6667;color:#fff;text-decoration:none;padding:12px 18px;border-radius:8px;font-weight:bold">Update my profile video</a></p>
            <p>Profile videos must be unbranded and must not show contact details, social handles, website addresses or a performer's full name.</p>
            ${submittedUrl ? `<p style="font-size:12px;color:#6b7280">Link that needs replacing: ${safeSubmittedUrl}</p>` : ""}
            <p>Thank you,<br>The Supreme Collective</p>
          </div>`,
      });

      return res.json({ success: true, message: `Request sent to ${email}` });
    } catch (error) {
      console.error("❌ video resubmission request failed:", error);
      return res.status(500).json({ success: false, message: error?.message || "Could not send request" });
    }
  },
);

router.get(
  "/moderation/video-resubmission-capabilities",
  verifyToken,
  agentAuth,
  (_req, res) => res.json({ customReason: true, version: 2 }),
);

router.post("/moderation/bios/backfill/start", verifyToken, async (req, res) => {
  try {
    const role = String(req.user?.role || "").toLowerCase();
    if (role !== "agent") {
      return res.status(403).json({ success: false, message: "Admin access required" });
    }
    if (!process.env.OPENAI_API_KEY) {
      return res.status(503).json({
        success: false,
        message: "AI biography generation is not configured. Add OPENAI_API_KEY to the backend environment and redeploy.",
      });
    }
    const job = await startMusicianBioBackfill({ createdBy: req.user?._id || null });
    return res.status(202).json({ success: true, job });
  } catch (error) {
    console.error("❌ failed to start musician bio backfill:", error);
    return res.status(500).json({ success: false, message: error?.message || "Failed to start biography backfill" });
  }
});

router.get("/moderation/bios/backfill/latest", verifyToken, async (req, res) => {
  const role = String(req.user?.role || "").toLowerCase();
  if (role !== "agent") return res.status(403).json({ success: false, message: "Admin access required" });
  const job = await getLatestMusicianBioBackfillJob();
  return res.json({ success: true, job });
});

router.get("/moderation/bios/backfill/:jobId", verifyToken, async (req, res) => {
  const role = String(req.user?.role || "").toLowerCase();
  if (role !== "agent") return res.status(403).json({ success: false, message: "Admin access required" });
  const job = await getMusicianBioBackfillJob(req.params.jobId);
  if (!job) return res.status(404).json({ success: false, message: "Biography job not found" });
  return res.json({ success: true, job });
});

router.post("/moderation/bios/backfill", verifyToken, async (req, res) => {
  try {
    const role = String(req.user?.role || "").toLowerCase();
    if (role !== "agent") {
      return res.status(403).json({ success: false, message: "Admin access required" });
    }
    if (!process.env.OPENAI_API_KEY) {
      return res.status(503).json({
        success: false,
        code: "OPENAI_API_KEY_MISSING",
        message: "AI biography generation is not configured. Add OPENAI_API_KEY to the backend environment and redeploy.",
      });
    }

    const limit = Math.min(Math.max(Number(req.body?.limit || 5), 1), 10);
    const cursor = String(req.body?.cursor || "").trim();
    const query = {
      $and: [
        {
          $or: [
            { role: "musician" },
            { role: "deputy" },
            { role: { $exists: false } },
            { isDeputy: true },
          ],
        },
        {
          $or: [
            {
              $or: [
                { tscApprovedBio: { $exists: false } },
                { tscApprovedBio: null },
                { tscApprovedBio: "" },
              ],
            },
            {
              $or: [
                { tagLine: { $exists: false } },
                { tagLine: null },
                { tagLine: "" },
              ],
            },
          ],
        },
        {
          $or: [
            { bio: { $type: "string", $regex: /.{40}/s } },
            { "selectedSongs.2": { $exists: true } },
            { "instrumentation.0": { $exists: true } },
          ],
        },
        ...(cursor && mongoose.isValidObjectId(cursor)
          ? [{ _id: { $gt: new mongoose.Types.ObjectId(cursor) } }]
          : []),
      ],
    };

    const musicians = await musicianModel
      .find(query)
      .select("_id firstName lastName email")
      .sort({ _id: 1 })
      .limit(limit)
      .lean();

    const results = [];
    for (const musician of musicians) {
      const result = await generateAndPublishMusicianBio(musician._id);
      results.push({
        musicianId: musician._id,
        name: [musician.firstName, musician.lastName].filter(Boolean).join(" ") || musician.email || "Musician",
        generated: Boolean(result?.generated),
        reason: result?.reason || "",
        error: result?.error || "",
      });
    }

    const generationFailure = results.find(
      (item) => item.reason === "generation_failed" || item.reason === "ai_not_configured",
    );
    if (generationFailure) {
      return res.status(502).json({
        success: false,
        code: "AI_BIO_GENERATION_FAILED",
        message: generationFailure.error || "OpenAI could not generate biographies. Check the backend AI configuration and billing.",
        processed: results.length,
        generated: results.filter((item) => item.generated).length,
        results,
      });
    }

    const nextCursor = musicians.length
      ? String(musicians[musicians.length - 1]._id)
      : cursor;
    const hasMore = musicians.length === limit && Boolean(
      await musicianModel.exists({
        ...query,
        _id: { $gt: new mongoose.Types.ObjectId(nextCursor) },
      }),
    );

    return res.json({
      success: true,
      processed: results.length,
      generated: results.filter((item) => item.generated).length,
      skipped: results.filter((item) => !item.generated).length,
      reasons: results.reduce((summary, item) => {
        if (!item.generated) {
          const reason = item.reason || "unknown";
          summary[reason] = (summary[reason] || 0) + 1;
        }
        return summary;
      }, {}),
      nextCursor,
      hasMore,
      results,
    });
  } catch (error) {
    console.error("❌ musician bio backfill failed:", error);
    return res.status(500).json({ success: false, message: error?.message || "Failed to backfill musician bios" });
  }
});

router.post("/moderation/deputy/:id/generate-bio", verifyToken, async (req, res) => {
  try {
    const role = String(req.user?.role || "").toLowerCase();
    if (role !== "agent") {
      return res.status(403).json({ success: false, message: "Admin access required" });
    }

    const result = await generateAndPublishMusicianBio(req.params.id, { forceBio: true });
    if (!result.generated) {
      return res.status(422).json({ success: false, message: result.error || result.reason || "Bio could not be generated" });
    }

    return res.json({
      success: true,
      message: result.taglineGenerated
        ? "AI biography and tagline generated and flagged for review"
        : "AI biography generated and flagged for review",
      biography: result.biography,
      tagline: result.tagline,
    });
  } catch (error) {
    console.error("❌ generate musician bio failed:", error);
    return res.status(500).json({ success: false, message: "Failed to generate musician bio" });
  }
});

router.get("/moderation/deputy/:id", verifyToken, getDeputyById);
router.get("/pending-deputies", verifyToken, listPendingDeputies);
router.post("/approve-deputy", verifyToken, approveDeputy);
router.post("/reject-deputy", verifyToken, rejectDeputy);
router.post("/email-contract", emailContract);


/* ---------------- Autosave ---------------- */
router.post("/autosave", verifyToken, autosaveMusicianForm);
router.get("/autosave/history/:musicianId", verifyToken, listAutosaveHistory);

/* ---------------- Musician profile & listing (READ-ONLY) ---------------- */
// GET /api/musician/search?query=...
router.get("/search", verifyToken, async (req, res) => {
  try {
    const query = String(req.query?.query || req.query?.q || "").trim();
    const limit = Math.min(Math.max(Number(req.query?.limit || 12), 1), 30);

    if (!query || query.length < 2) {
      return res.json({ success: true, musicians: [] });
    }

    const escapedQuery = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const regex = new RegExp(escapedQuery, "i");

    const orFilters = [
      { firstName: regex },
      { lastName: regex },
      { email: regex },
      { phone: regex },
      { phoneNumber: regex },
      { musicianSlug: regex },
      { "basicInfo.firstName": regex },
      { "basicInfo.lastName": regex },
      { "basicInfo.email": regex },
      { "basicInfo.phone": regex },
      { "instrumentation.instrument": regex },
      { other_skills: regex },
    ];

    const musicians = await musicianModel
      .find({
        ...musicianDirectoryVisibility(req.user),
        $and: [
          {
            $or: [
              { role: "musician" },
              { role: "deputy" },
              { role: { $exists: false } },
              { isDeputy: true },
            ],
          },
          { $or: orFilters },
        ],
      })
      .select(
        "firstName lastName email phone phoneNumber musicianSlug profilePhoto profilePicture profileImage profilePic profile_picture additionalImages instrumentation other_skills status basicInfo address"
      )
      .limit(limit)
      .lean();

    const formatted = musicians.map((musician) => {
      const firstName =
        musician.firstName ||
        musician.firstname ||
        musician.basicInfo?.firstName ||
        "";
      const lastName =
        musician.lastName ||
        musician.lastname ||
        musician.basicInfo?.lastName ||
        "";
      const email = musician.email || musician.basicInfo?.email || "";
      const phone =
        musician.phone ||
        musician.phoneNumber ||
        musician.basicInfo?.phone ||
        "";

      return {
        _id: musician._id,
        musicianId: musician._id,
        firstName,
        lastName,
        name: [firstName, lastName].filter(Boolean).join(" ").trim(),
        email,
        phone,
        musicianSlug: musician.musicianSlug || "",
        profileImage:
          musician.profilePhoto ||
          musician.profilePicture ||
          musician.profileImage ||
          musician.profilePic ||
          musician.profile_picture ||
          "",
        photoUrl:
          musician.profilePhoto ||
          musician.profilePicture ||
          musician.profileImage ||
          musician.profilePic ||
          musician.profile_picture ||
          "",
        additionalImages: musician.additionalImages || [],
        instrumentation: Array.isArray(musician.instrumentation)
          ? musician.instrumentation
          : [],
        skills: Array.isArray(musician.other_skills)
          ? musician.other_skills
          : [],
        postcode: musician.address?.postcode || musician.postcode || "",
        status: musician.status || "",
      };
    });

    return res.json({ success: true, musicians: formatted });
  } catch (err) {
    console.error("❌ Error searching musicians:", err);
    return res.status(500).json({ success: false, message: "Failed to search musicians" });
  }
});

// GET /api/musician?status=approved
router.get("/", async (req, res) => {
  try {
    const { status } = req.query || {};
    const q = { role: "musician", ...musicianDirectoryVisibility() };
    if (status) q.status = status;
    const list = await musicianModel.find(q).lean();
    res.json({
      musicians: Array.isArray(list) ? list.map(sanitizePublicMusician) : [],
    });
  } catch (err) {
    console.error("❌ Error listing musicians:", err);
    res.status(500).json({ message: "Server error" });
  }
});

// Public cards contain no roster contacts or private test profiles.
router.get('/profile/:idOrSlug/connections', async (req, res) => {
  try {
    const musician = await findMusicianByIdOrSlug(req.params.idOrSlug);
    if (!sanitizePublicMusician(musician)) return res.status(404).json({ message: 'Musician not found' });
    return res.json(await getMusicianConnections(musician));
  } catch (error) {
    console.error('Could not load musician connections:', error.message);
    return res.status(500).json({ message: 'Could not load musician connections' });
  }
});

// GET /api/musician/profile/:idOrSlug
router.get("/profile/:idOrSlug", async (req, res) => {
  try {
    const { idOrSlug } = req.params;
    const rawDoc = await findMusicianByIdOrSlug(idOrSlug);
    const doc = sanitizePublicMusician(rawDoc);
    if (!doc) return res.status(404).json({ message: "Musician not found" });

    return res.json({
      ...doc,
      canonicalPath: doc.musicianSlug ? `/musician/${doc.musicianSlug}` : `/musician/${doc._id}`,
      requestedKey: idOrSlug,
      isCanonicalMatch: Boolean(doc.musicianSlug)
        ? String(idOrSlug) === String(doc.musicianSlug)
        : String(idOrSlug) === String(doc._id),
      shouldRedirectToSlug: !!doc.musicianSlug && String(idOrSlug) !== doc.musicianSlug,
    });
  } catch (err) {
    console.error("❌ Error fetching musician profile:", err);
    res.status(500).json({ message: "Server error" });
  }
});

const readProtectedMusicianByIdOrSlug = async (req, res) => {
  try {
    const { idOrSlug } = req.params;
    const doc = await findMusicianByIdOrSlug(idOrSlug);
    if (!doc) {
      return res.status(404).json({ success: false, message: "Musician not found" });
    }

    const requesterId = String(
      req.user?.id || req.user?._id || req.user?.musicianId || "",
    );
    const requesterRole = String(req.user?.role || "").toLowerCase();
    if (!canSeeMusicianInDirectory(doc, req.user) && requesterId !== String(doc._id)) {
      return res.status(404).json({ success: false, message: "Musician not found" });
    }
    const requesterEmail = String(req.user?.email || "").toLowerCase();
    const configuredAdminEmails = String(
      process.env.ADMIN_EMAILS || process.env.ADMIN_EMAIL || "",
    )
      .split(",")
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean);
    const isAdmin =
      ["admin", "agent", "superadmin"].includes(requesterRole) ||
      configuredAdminEmails.includes(requesterEmail);
    const isSelf = requesterId && requesterId === String(doc._id);

    if (!isAdmin && !isSelf) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to view this private profile",
      });
    }

    return res.json({
      success: true,
      musician: doc,
      canonicalPath: doc.musicianSlug ? `/musician/${doc.musicianSlug}` : `/musician/${doc._id}`,
      requestedKey: idOrSlug,
      isCanonicalMatch: Boolean(doc.musicianSlug)
        ? String(idOrSlug) === String(doc.musicianSlug)
        : String(idOrSlug) === String(doc._id),
      shouldRedirectToSlug: !!doc.musicianSlug && String(idOrSlug) !== doc.musicianSlug,
    });
  } catch (err) {
    console.error("❌ Error fetching protected musician profile:", err);
    return res.status(500).json({ success: false, message: "Server error" });
  }
};

// GET /api/musician/admin/profile/:idOrSlug
router.get("/admin/profile/:idOrSlug", verifyToken, readProtectedMusicianByIdOrSlug);

// GET /api/musician/moderation/profile/:idOrSlug
router.get("/moderation/profile/:idOrSlug", verifyToken, readProtectedMusicianByIdOrSlug);

// GET /api/musician/moderation/acts/:id  (alias for fetching act by id)
router.get("/moderation/acts/:id", verifyToken, async (req, res) => {
  try {
    const { id } = req.params;
    const act = await actModel.findById(id);
    if (!act) return res.status(404).json({ success: false, message: "Act not found" });
    // Optionally enforce only “pending moderation” acts:
    // if (act.status !== 'pending') return res.status(403).json({ success:false, message:'Not pending' });
    return res.status(200).json({ success: true, act });
  } catch (err) {
    console.error("Error in GET /api/musician/moderation/acts/:id", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

/* ---------------- Act CRUD (namespaced) ---------------- */
// Drafts & amendments
router.post("/acts/save-draft", saveActDraft);
router.post("/acts/save-amendment", saveAmendmentDraft);
router.post("/acts/approve-amendment", agentAuth, approveAmendment);
router.post("/acts/reject", agentAuth, rejectAct);

// Create act (protected if needed)
router.post("/acts/add", agentAuth, uploadFields, addAct);

// Update act
router.put("/acts/update/:id", verifyToken, uploadFields, updateAct);

// List & single
router.get("/acts/list", listActs);
router.post("/acts/single", singleAct);

// Remove
router.post("/acts/remove", removeAct);

// Status update
router.post("/acts/status", agentAuth, updateActStatus);

// Legacy: get act by ObjectId  (kept for compatibility; prefer /acts/single)
router.get("/acts/get/:id", verifyToken, async (req, res) => {
  try {
    const act = await actModel.findById(req.params.id);
    if (!act) {
      return res.status(404).json({ success: false, message: "Act not found" });
    }

    const authUserId =
      req.user?.id || req.user?._id || req.headers.userid || req.headers.userId || null;
    const authUserRole = String(req.user?.role || req.headers.userrole || "")
      .trim()
      .toLowerCase();

    if (authUserRole === "musician") {
      if (!authUserId) {
        return res.status(401).json({ success: false, message: "Unauthorized" });
      }

      const uid = String(authUserId);
      const candidates = [
        act.createdBy,
        act.owner,
        act.ownerId,
        act.registeredBy,
        act.userId,
        act.musicianId,
      ]
        .filter(Boolean)
        .map((value) => String(value));

      const ownsAct =
        candidates.includes(uid) ||
        (Array.isArray(act.owners) && act.owners.map(String).includes(uid));

      if (!ownsAct) {
        return res.status(403).json({ success: false, message: "Forbidden" });
      }
    }

    return res.status(200).json({ success: true, act });
  } catch (err) {
    console.error("Error in GET /api/musician/acts/get/:id", err);
    return res.status(500).json({ success: false, message: "Server error" });
  }
});

/* ---------------- Misc ---------------- */
router.post("/pending-song", async (req, res) => {
  try {
    const { title, artist, genre, year } = req.body;
    const existing = await PendingSong.findOne({ title, artist });
    if (existing) return res.status(200).json({ message: "Already in moderation queue" });
    const newSong = new PendingSong({ title, artist, genre, year });
    await newSong.save();
    res.status(200).json({ message: "Song submitted for moderation" });
  } catch (err) {
    console.error("Moderation submit error:", err);
    res.status(500).json({ error: "Failed to submit song for moderation" });
  }
});

router.post("/suggest", suggestDeputies);

router.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    console.error('❌ MulterError:', err.code, 'field =', err.field);
    return res.status(400).json({
      success: false,
      message: `Unexpected file field: ${err.field}`,
      code: err.code,
      field: err.field,
    });
  }
  next(err);
});





const toObjectIds = (csv = "") =>
  csv
    .split(",")
    .map(s => s.trim())
    .filter(Boolean)
    .map(id => {
      try { return new mongoose.Types.ObjectId(id); } catch { return null; }
    })
    .filter(Boolean);

const esc = (s="") => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// GET /api/musicians/suggest?instrument=Bass%20Guitar&roles=Sound%20Engineering,Musical%20Director&exclude=ID1,ID2&limit=8
router.get("/musicians/suggest", async (req, res) => {
  try {
    const {
      instrument = "",
      roles = "",          // comma-separated list of essential roles
      exclude = "",        // comma-separated list of Mongo IDs
      limit = "8",
    } = req.query;

    const excludeIds = toObjectIds(exclude);
    const roleList = roles
      ? roles.split(",").map(s => s.trim()).filter(Boolean)
      : [];

    // Base match: only approved musicians, not excluded
    const match = { status: "approved", ...musicianDirectoryVisibility() };
    if (excludeIds.length) match._id = { $nin: excludeIds };

    // Instrument match (case-insensitive, exact or partial)
    if (instrument.trim()) {
      match["instrumentation.instrument"] = { $regex: esc(instrument.trim()), $options: "i" };
    }

    // Roles mapped to other_skills
    if (roleList.length) {
      match.other_skills = { $in: roleList };
    }

    // Fetch a reasonable pool to score (overfetch a bit, then score & slice)
    const pool = await musicianModel
      .find(match, {
        firstName: 1,
        lastName: 1,
        email: 1,
        phone: 1,
        profilePicture: 1,
        additionalImages: 1,
        instrumentation: 1,
        other_skills: 1,
        status: 1,
      })
      .limit(60)
      .lean();

    // Score results
    const insLC = instrument.trim().toLowerCase();
    const maxScore = (insLC ? 2 : 0) + roleList.length; // instrument weight=2, each role weight=1

    const scored = pool.map(m => {
      const instruments = Array.isArray(m.instrumentation)
        ? m.instrumentation
            .map(i => (i?.instrument || "").toString().toLowerCase())
            .filter(Boolean)
        : [];

      const hasInstrument = insLC
        ? instruments.some(inst => inst === insLC || inst.includes(insLC))
        : false;

      const skills = Array.isArray(m.other_skills) ? m.other_skills : [];
      const roleHits = roleList.filter(r => skills.includes(r)).length;

      const score = (hasInstrument ? 2 : 0) + roleHits;
      const matchPct = maxScore > 0 ? Math.round((score / maxScore) * 100) : 0;

      return { ...m, matchScore: score, matchPct };
    });

    // Sort by score desc, then name asc
    scored.sort((a, b) => b.matchScore - a.matchScore || (a.lastName || "").localeCompare(b.lastName || ""));

    const out = scored
      .slice(0, Math.max(1, parseInt(limit, 10) || 8))
      .map(m => ({
        _id: m._id,
        firstName: m.firstName,
        lastName: m.lastName,
        email: m.email,
        phone: m.phone,
        profilePicture: m.profilePicture,
        additionalImages: m.additionalImages,
        matchPct: m.matchPct,
      }));

    res.json({ success: true, musicians: out });
  } catch (err) {
    console.error("suggest error:", err);
    res.status(500).json({ success: false, message: "Failed to suggest musicians" });
  }
});

router.post("/moderation/deputy/:id/repertoire/append", appendDeputyRepertoire);


// GET /api/musician/stats/:idOrSlug
router.get("/stats/:idOrSlug", verifyToken, async (req, res) => {
  try {
    const musicianId = await resolveMusicianObjectId(req.params.idOrSlug);
    if (!musicianId) {
      return res.status(404).json({ success: false, message: "Musician not found" });
    }

    // 12-month window
    const since = new Date();
    since.setMonth(since.getMonth() - 12);

    // 1) Enquiries (shortlists, enquiries board…)
    const enquiries = await bookingModel.aggregate([
      { $match: { createdAt: { $gte: since } } },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" }},
          count: { $sum: 1 }
        }
      },
      { $sort: { _id: 1 } }
    ]);

    // 2) Bookings where musician is part of ANY lineup
    const bookings = await bookingModel.aggregate([
      {
        $match: {
          createdAt: { $gte: since },
          "musicians.musicianId": musicianId
        }
      },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" }},
          count: { $sum: 1 }
        }
      },
      { $sort: { _id: 1 } }
    ]);

    // 3) Cash earned by musician (from fee allocations)
    const cash = await bookingModel.aggregate([
      {
        $match: {
          createdAt: { $gte: since },
          "musicians.musicianId": musicianId
        }
      },
      // Aggregation pipelines cannot use the update/query positional `$`
      // operator in a field path. Unwind the lineup so only this musician's
      // allocation contributes to their earnings total.
      { $unwind: "$musicians" },
      { $match: { "musicians.musicianId": musicianId } },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m", date: "$createdAt" }},
          amount: {
            $sum: {
              $convert: {
                input: "$musicians.paidAmount",
                to: "double",
                onError: 0,
                onNull: 0
              }
            }
          }
        }
      },
      { $sort: { _id: 1 } }
    ]);

    return res.json({
      success: true,
      enquiries,
      bookings,
      cash
    });

  } catch (err) {
    console.error("❌ Error in GET /stats/:id", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

// GET /api/musician/depping/:idOrSlug
router.get("/depping/:idOrSlug", verifyToken, async (req, res) => {
  try {
    const musicianId = await resolveMusicianObjectId(req.params.idOrSlug);
    if (!musicianId) {
      return res.status(404).json({ success: false, message: "Musician not found" });
    }
    const { email, phoneNormalized } = req.user;

    const acts = await actModel.find({
      "lineups.bandMembers.deputies": {
        $elemMatch: {
          $or: [
            { email },
            { phoneNormalized },
          ]
        }
      }
    })
    .select("_id name tscName coverImage images status")
    .lean();

    return res.json({ success: true, acts });
  } catch (err) {
    console.error("❌ Error in GET /depping/:id", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

// GET /api/musician/act-v2/my-drafts
router.get("/act-v2/my-drafts", verifyToken, async (req, res) => {
  try {
    const musicianId = req.user.id;

    const drafts = await actModel
      .find({
        createdBy: musicianId,
        status: "draft"
      })
      .select("_id name tscName images coverImage updatedAt createdAt amendmentDraft")
      .lean();

    return res.json({
      success: true,
      drafts
    });

  } catch (err) {
    console.error("❌ Error getting drafts:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

router.post("/act-v2/update-status", updateActStatus);


router.get("/dashboard/:idOrSlug", verifyToken, async (req, res) => {
  try {
    const musicianId = await resolveMusicianObjectId(req.params.idOrSlug);
    if (!musicianId) {
      return res.status(404).json({ success: false, message: "Musician not found" });
    }
    const user = req.user;
    const email = user.email;
    const phone = user.phoneNormalized;

    // 1️⃣ Acts created by musician
    const actsOwned = await actModel.find(
      { createdBy: musicianId },
      "_id name tscName coverImage status createdAt"
    ).lean();

    // 2️⃣ Acts the musician is depping for
    const actsDepping = await actModel.find({
      "lineups.bandMembers.deputies": {
        $elemMatch: {
          $or: [
            { email },
            { phoneNormalized: phone }
          ]
        }
      }
    }).select("_id name tscName coverImage status").lean();

    // 3️⃣ Bookings invoicing the musician
    const bookings = await bookingModel.find({
      "payments.musician": musicianId
    }).select("date amount status createdAt").lean();

    // Group bookings into chart data
    const byMonth = {};
    bookings.forEach(b => {
      const d = new Date(b.date);
      const key = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}`;
      if (!byMonth[key]) {
        byMonth[key] = { enquiries: 0, bookings: 0, revenue: 0 };
      }
      byMonth[key].bookings += 1;
      byMonth[key].revenue += b.amount || 0;
    });

    // 4️⃣ Draft acts
    const drafts = await actModel.find(
      { createdBy: musicianId, status: "draft" },
      "_id name createdAt"
    ).lean();

    // 5️⃣ Placeholder reviews categories
    const reviewCategories = [
      { label: "Technical Skill", avg: null },
      { label: "Team Spirit", avg: null },
      { label: "Preparation", avg: null },
      { label: "Timeliness", avg: null },
      { label: "Client Satisfaction", avg: null },
    ];

    return res.json({
      success: true,
      actsOwned,
      actsDepping,
      bookingsByMonth: byMonth,
      drafts,
      reviewCategories
    });

  } catch (err) {
    console.error("❌ Dashboard error:", err);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

/* ---------------- Legacy profile aliases (public) ----------------
   Some older frontend builds call these endpoints:
   - GET /api/musicians/:id
   - GET /api/musician/:id
   - GET /api/musician/get/:id
   Canonical endpoint is: GET /api/musician/profile/:id
*/

const readMusicianByIdOrSlug = async (req, res) => {
  try {
    const { idOrSlug } = req.params;
    const rawDoc = await findMusicianByIdOrSlug(idOrSlug);
    const doc = sanitizePublicMusician(rawDoc);
    if (!doc) return res.status(404).json({ message: "Musician not found" });

    return res.json({
      ...doc,
      canonicalPath: doc.musicianSlug ? `/musician/${doc.musicianSlug}` : `/musician/${doc._id}`,
      requestedKey: idOrSlug,
      isCanonicalMatch: Boolean(doc.musicianSlug)
        ? String(idOrSlug) === String(doc.musicianSlug)
        : String(idOrSlug) === String(doc._id),
      shouldRedirectToSlug: !!doc.musicianSlug && String(idOrSlug) !== doc.musicianSlug,
    });
  } catch (err) {
    console.error("❌ Error fetching musician profile (legacy):", err);
    return res.status(500).json({ message: "Server error" });
  }
};

// Legacy aliases
router.get("/get/:idOrSlug", readMusicianByIdOrSlug);
router.get("/:idOrSlug", readMusicianByIdOrSlug);

export default router;
