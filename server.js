import {runUrgentDeputySearches} from './services/urgentDeputySearch.js';
import {deliverAutomaticDeputyJobNotifications} from './services/automaticDeputyJobNotifications.js';
import {deliverBookingWithdrawalNotices} from './services/bookingWithdrawalNotices.js';
import { startHighlightVettingWorker } from './services/socialHighlightVettingWorker.js';
import { startSocialHighlightImportWorker } from './services/socialHighlightImportWorker.js';
import {runBookingCalendarSync} from './services/bookingCalendarSync.js';
import {preparePendingBookingClientDocuments} from './services/bookingClientDocumentPreparation.js';
import {runBookingMusicianHandovers} from './services/bookingMusicianHandovers.js';
import {processPendingPaAllocations} from './services/paAllocationService.js';
import {notifyDirectOfferManagers} from './services/directOfferManagerEmail.js';
import {reconcileDirectOfferAllocations} from './services/directBookingOffers.js';
import {processPendingBookingRoleUpgrades} from './services/bookingRoleUpgrade.js';
import {deliverDeputyOutcomeEmails} from './services/deputyOutcomeEmailService.js';
import {processDependentBookingOffers} from './services/dependentBookingOffer.js';
import { runVenuePostGig } from './services/venuePostGig.js';
import venueEmailPreferencesRoutes from './routes/venueEmailPreferencesRoutes.js';
import {runCalendarDeclineReconciliation} from './services/calendarDeclineService.js';
import voiceIvrRoutes from './routes/voiceIvr.js';
import {runBookingAllocationEscalation} from './services/bookingAllocationReview.js';
import { startMemoryMonitor } from "./utils/memoryMonitor.js";
import { deliverOriginalRoundLifecycleNotifications } from "./services/originalsRoundLifecycleNotificationService.js";
import { originalStemChatActivity } from "./services/originalsStemChatActivityService.js";
import { deliverOriginalReservationReminders } from "./services/originalsReservationReminderService.js";
import { deliverOriginalProjectEmails } from "./services/originalsProjectEmailService.js";
import { reconcileOriginalRoundInvitations } from './services/originalsRoundRecruitmentService.js';
import { deliverOriginalAgreementReceipts } from "./services/originalsAgreementReceiptService.js";
import { isBalanceCheckout, fulfilBalanceCheckout } from "./services/bookingBalancePaymentService.js";
import { runOriginalRoundNotifications } from "./services/originalsRoundNotificationService.js";
import { deliverOriginalReferrals } from "./services/originalsReferralService.js";
import { deliverOriginalChatNotifications } from "./services/originalsChatNotificationService.js";
// backend/server.js
import express from "express";
import mongoose from 'mongoose';
import cors from "cors";
import "dotenv/config";
import requireStaffAuth from "./middleware/requireStaffAuth.js";
import musicianPaymentPlanRouter from "./routes/musicianPaymentPlanRoute.js";
import bandPaymentTermsRouter from "./routes/bandPaymentTermsRoute.js";
import { runBandBalanceUpdates } from './services/bandPaymentWorkflowService.js';
import { runMusicianPaymentIntroductions } from './services/musicianPaymentIntroService.js';
import { runTellerooPayments } from './services/tellerooPaymentService.js';
import { prepareStarlingMondayBatch } from './services/starlingBatchService.js';
import voiceEnquiryRoutes from './routes/voiceEnquiryRoutes.js';
import cookieParser from "cookie-parser";
import morgan from "morgan";
import cron from "node-cron";
import peerReviewRoutes from './routes/peerReviewRoutes.js';
import { sendPeerReviewInvitations } from './services/peerReviewService.js';
cron.schedule('*/5 * * * *', () => sendPeerReviewInvitations().catch(e => console.error('Peer review invitations failed', e.message)));
import { expireEnquiryHolds } from './services/enquiryHoldExpiryService.js';
cron.schedule('*/15 * * * *', () => expireEnquiryHolds().catch(error => console.error('Enquiry expiry failed', error.message)));
import listEndpoints from "express-list-endpoints";
import Stripe from "stripe";
import { dedupeSelectedSongsForAllMusicians, startDedupeSelectedSongsCron } from "./cron/dedupeSelectedSongsCron.js";
import connectDB from "./config/mongodb.js";
import {runDietaryProfileReminders} from './services/musicianDietaryReminderService.js';
import {startGuidedVoiceWorker} from './services/voiceGuidedIntake.js';
import {startVoiceVoicemailWorker} from './services/voiceVoicemail.js';
import connectCloudinary from "./config/connectCloudinary.js";
import cloudinary from "./config/cloudinary.js";
import bookingForecastRouter from "./routes/bookingForecastRoute.js";
import feedbackRoutes from "./routes/feedbackRoutes.js";
import noticeRoutes from "./routes/noticeRoutes.js";
import actPreSubmissionRoutes from "./routes/actPreSubmissionRoutes.js";
import shortlistRoutes from "./routes/shortlist.js";
import invoiceRoutes from "./routes/invoiceRoutes.js";
import userRouter from "./routes/userRoute.js";
import musicianRouter from "./routes/musicianRoute.js";
import actV2Routes from "./routes/actV2Routes.js";
import cartRouter from "./routes/cartRoute.js";
import bookingRoutes from "./routes/bookingRoutes.js";
import notificationsRoutes from "./routes/notifications.js";
import googleRoutes from "./routes/google.js";
import calendarWebhook from "./routes/calendarWebhook.js";
import authRoutes from "./routes/authRoutes.js";
import moderationRoutes from "./routes/moderationRoutes.js";
import debugRoutes from "./routes/debug.js";
import musicianLoginRouter from "./routes/musicianLoginRoute.js";
import allocationRoutes from "./routes/allocationRoutes.js";
import availabilityRoutes from "./routes/availability.js";
import paymentsRouter from "./routes/payments.js";
import accountRouter from "./routes/accountRoute.js";
import bookingBoardRoutes from "./routes/bookingBoardRoutes.js";
import bookingStoryRoutes from './routes/bookingStoryRoutes.js';
import { reconcileBookingStories, runBookingStoryQueue } from './services/bookingStoryQueue.js';
import { runOriginalRoundStories } from './services/originalRoundStoryService.js';
import { queueOriginalRoundsReady } from './services/originalsRoundReadyService.js';
import uploadRoutes from "./routes/upload.js";
import newsletterRoutes from "./routes/newsletterRoutes.js";
import v2Routes from "./routes/v2.js";
import agentDashboardRoutes from "./routes/agentDashboardRoutes.js";
import sitemapRoutes from "./routes/sitemapRoutes.js";
import merchantFeedRoutes from "./routes/merchantFeedRoutes.js";
import { runMasterSupplierPricingSync } from "./services/masterSupplierPricingSync.js";
import socialOAuthRoutes from "./routes/socialOAuthRoutes.js";
import enquiryBoardRoutes from "./routes/enquiryBoardRoutes.js";
import adminRoutes from "./routes/admin.js";
import messageRoutes from "./routes/messageRoutes.js";
import deputyOpportunityRoutes from "./routes/deputyOpportunityRoutes.js";
import { resumePendingMusicianBioBackfills } from "./services/musicianBioBackfillService.js";
import deputyJobRouter from "./routes/deputyJobRoute.js";
import forecastRouter from "./routes/forecastRoute.js";
import financeAccountRouter from "./routes/financeAccountRoute.js";
import financeTransactionRouter from "./routes/financeTransactionRoute.js";
import forecastEventRouter from "./routes/forecastEventRoute.js";
import recurringForecastRuleRouter from "./routes/recurringForecastRuleRoute.js";
import automationConfigRoutes from "./routes/automationConfigRoutes.js";
import {
  watchCalendar,
  handleGoogleWebhook,
} from "./controllers/googleController.js";

import {
  twilioInbound,
  twilioStatus,
  buildAvailabilityBadgeFromRows,
  processDueDeputyEscalations,
} from "./controllers/availabilityController.js";

import { getAvailableActIds } from "./controllers/actAvailabilityController.js";
import { startRemindersPoller } from "./services/remindersQueue.js";
import { runChaseAndEscalation, runAvailabilityChasers } from "./cron/chaseAndEscalate.js";
import actModel from "./models/actModel.js";
import { runDeputyPayoutRelease } from "./services/deputyPayoutService.js";
import Booking from "./models/bookingModel.js";
import financeReconciliationRouter from "./routes/financeReconciliationRoute.js";
import financeTaxRouter from "./routes/financeTaxRoute.js";
import financeForecastRoutes from "./routes/financeForecastRoutes.js";
import musicianEmailPreferencesRoutes from './routes/musicianEmailPreferencesRoutes.js';
import originalsRoutes from "./routes/originalsRoutes.js";
import { runOriginalsAutomation } from "./services/originalsAutomationService.js";
import regularDeputiesRoutes from "./routes/regularDeputiesRoutes.js";
import deputyRecruitmentRoutes from "./routes/deputyRecruitmentRoutes.js";
import venueRoutes from "./routes/venueRoutes.js";
import locationPageRoutes from "./routes/locationPageRoutes.js";
import {
  runVideoMigrationAutomation,
  sendVideoReviewDigest,
} from "./services/videoMigrationAutomationService.js";
import { runClientAutomations } from "./services/clientAutomationService.js";
import { sendClientAutomationDigest } from "./services/clientAutomationDigestService.js";
import {
  runEnquiryDaySixFollowups,
  runEnquiryDayFourFollowups,
  runEnquiryDayTwoFollowups,
} from "./services/enquiryFollowupService.js";
import seoKeywordRoutes from "./routes/seoKeywordRoutes.js";
import { runSeoMonthlyReport } from "./services/seoKeywordService.js";

/* -------------------------------------------------------------------------- */
/*                               Boot + env log                               */
/* -------------------------------------------------------------------------- */

console.log("ENV CHECK:", {
  INTERNAL_BASE_URL: process.env.INTERNAL_BASE_URL,
  BACKEND_PUBLIC_URL: process.env.BACKEND_PUBLIC_URL,
  BACKEND_URL: process.env.BACKEND_URL,
  STRIPE_CONFIGURED: Boolean(process.env.STRIPE_SECRET_KEY),
  STRIPE_WEBHOOK_CONFIGURED: Boolean(process.env.STRIPE_WEBHOOK_SECRET),
});

const app = express();
const port = process.env.PORT || 4000;

app.set("trust proxy", 1); // Render/Cloudflare

/* -------------------------------------------------------------------------- */
/*                                    CORS                                    */
/* -------------------------------------------------------------------------- */

// Host-based allowlist
const ALLOWED_HOSTS = new Set([
  "localhost:5173",
  "localhost:5174",

  // ✅ Allow apex + subdomains
  "thesupremecollective.co.uk",
  "admin.thesupremecollective.co.uk",
  "www.thesupremecollective.co.uk",
  "api.thesupremecollective.co.uk",

  "tsc2025.netlify.app",
  "tsc-backend-v2.onrender.com",
  "tsc2025.onrender.com",
]);

const ALLOW_HEADERS =
  "Content-Type, Authorization, token, Cache-Control, Pragma, X-Requested-With, X-Request-Id, x-request-id, X-Idempotency-Key, x-idempotency-key, Useremail, Userid, Userrole, useremail, userid, userrole";
function isAllowedOrigin(origin) {
  if (!origin) return true; // non-browser clients
  try {
    const url = new URL(origin);
    if (!/^https?:$/.test(url.protocol)) return false;
    return (
      ALLOWED_HOSTS.has(url.host) ||
      url.hostname === "thesupremecollective.co.uk" ||
      url.hostname.endsWith(".thesupremecollective.co.uk") ||
      url.host.endsWith(".netlify.app") ||
      url.host.includes("localhost")
    );
  } catch {
    return false;
  }
}

app.use(
  cors({
    origin(origin, cb) {
      if (!origin || isAllowedOrigin(origin)) return cb(null, true);
      return cb(new Error("CORS blocked"), false);
    },
    credentials: true,
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ALLOW_HEADERS.split(",").map((h) => h.trim()),
  })
);

// Let cors handle preflights globally
app.options("*", cors());

/* -------------------------------------------------------------------------- */
/*                             Standard middleware                              */
/* -------------------------------------------------------------------------- */

if (process.env.NODE_ENV !== "production") {
  app.use(morgan("dev"));
}

app.use(cookieParser());

/* -------------------------------------------------------------------------- */
/*                               Stripe (shared)                               */
/* -------------------------------------------------------------------------- */

const stripeSecretKey = process.env.STRIPE_SECRET_KEY || "";

if (!stripeSecretKey) {
  console.warn(
    "⚠️ STRIPE_SECRET_KEY missing — Stripe routes + webhooks will fail."
  );
}

const stripe = stripeSecretKey
  ? new Stripe(stripeSecretKey, { apiVersion: "2024-06-20" })
  : null;

/**
 * IMPORTANT:
 * This webhook MUST be defined BEFORE express.json(), because it needs req.body as raw bytes.
 * Stripe dashboard webhook URL should be:
 *   https://<backend>/api/payments/stripe-webhook
 */
app.post(
  "/api/payments/stripe-webhook",
  express.raw({ type: "application/json" }),
  async (req, res) => {
    if (!stripe) {
      console.error("⚠️ Stripe webhook hit but STRIPE_SECRET_KEY is missing.");
      return res.status(500).send("Stripe not configured");
    }

    const sig = req.headers["stripe-signature"];
    let event;

    try {
      event = stripe.webhooks.constructEvent(
        req.body,
        sig,
        process.env.STRIPE_WEBHOOK_SECRET
      );
    } catch (err) {
      console.error(
        "⚠️ Stripe webhook signature verification failed:",
        err.message
      );
      return res.sendStatus(400);
    }
// ------------------------------------------------------------------
// Stripe webhook handlers
// ------------------------------------------------------------------

const safeNum = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

const toMajor = (amountMinor) => safeNum(amountMinor) / 100;

const normaliseStage = (v) => String(v || "").trim().toLowerCase();

const getVatSplitFromGross = (grossMajor, vatRate) => {
  const rate = Number.isFinite(vatRate) ? vatRate : 0.2;
  const vat = Math.round(grossMajor * (rate / (1 + rate)) * 100) / 100;
  const net = Math.round((grossMajor - vat) * 100) / 100;
  return { vat, net };
};

const looksLikeObjectId = (v) =>
  typeof v === "string" && /^[0-9a-f]{24}$/i.test(v);

const findBookingByMeta = async (meta = {}) => {
  // You sometimes store bookingId as booking_ref in Stripe metadata
  const bookingRef = String(
    meta.bookingId || meta.booking_ref || meta.booking_id || ""
  ).trim();

  const bookingMongoId = String(
    meta.bookingMongoId || meta.booking_mongo_id || ""
  ).trim();

  // 1) Try mongo id first (most precise)
  if (bookingMongoId && looksLikeObjectId(bookingMongoId)) {
    const byId = await Booking.findById(bookingMongoId);
    if (byId) return byId;
  }

  // 2) Try bookingId / bookingRef
  if (bookingRef) {
    const byRef = await Booking.findOne({
      $or: [{ bookingId: bookingRef }, { bookingRef }],
    });
    if (byRef) return byRef;
  }

  return null;
};

const markAddonPaidIfMatching = (
  bookingDoc,
  { stage, invoiceId, hostedUrl, paymentIntentId }
) => {
  if (!bookingDoc || !Array.isArray(bookingDoc.addonPayments)) return;

  const normStage = normaliseStage(stage);

  // Prefer precise match by stored invoice id in metadata
  let idx = bookingDoc.addonPayments.findIndex((p) => {
    const metaInvoiceId = String(p?.metadata?.stripeInvoiceId || "").trim();
    if (invoiceId && metaInvoiceId && metaInvoiceId === invoiceId) return true;
    if (
      paymentIntentId &&
      String(p?.paymentIntentId || "").trim() === paymentIntentId
    )
      return true;
    if (hostedUrl && String(p?.checkoutUrl || "").trim() === hostedUrl)
      return true;
    return false;
  });

  // Fallback: match by stage (first unpaid)
  if (idx === -1 && normStage) {
    idx = bookingDoc.addonPayments.findIndex((p) => {
      const pStage = normaliseStage(p?.stage);
      const status = String(p?.status || "").toLowerCase();
      return pStage === normStage && status !== "paid";
    });
  }

  if (idx >= 0) {
    bookingDoc.addonPayments[idx] = {
      ...(bookingDoc.addonPayments[idx]?.toObject
        ? bookingDoc.addonPayments[idx].toObject()
        : bookingDoc.addonPayments[idx]),
      status: "paid",
      paidAt: new Date(),
      paymentIntentId:
        paymentIntentId ||
        bookingDoc.addonPayments[idx]?.paymentIntentId ||
        "",
      metadata: {
        ...(bookingDoc.addonPayments[idx]?.metadata || {}),
        stripeInvoiceId:
          invoiceId || bookingDoc.addonPayments[idx]?.metadata?.stripeInvoiceId,
      },
    };
  }
};

const applyPaidAmountToBooking = (bookingDoc, { amountPaidMajor, stage }) => {
  if (!bookingDoc) return;

  const stageNorm = normaliseStage(stage);

  const totals = bookingDoc.totals?.toObject
    ? bookingDoc.totals.toObject()
    : bookingDoc.totals || {};

  const fullAmount = safeNum(totals.fullAmount || bookingDoc.fee || 0);
  const prevCharged = safeNum(totals.chargedAmount ?? 0);

  const nextChargedRaw = prevCharged + safeNum(amountPaidMajor);
  const nextCharged =
    fullAmount > 0 ? Math.min(fullAmount, nextChargedRaw) : nextChargedRaw;

  const remaining =
    fullAmount > 0 ? Math.max(0, fullAmount - nextCharged) : 0;

  const isBalancePayment = stageNorm === "balance";
  const isNowPaid = isBalancePayment || remaining <= 0.01;

  bookingDoc.totals = {
    ...totals,
    fullAmount,
    chargedAmount: isNowPaid && fullAmount > 0 ? fullAmount : nextCharged,
    remainingAmount: isNowPaid ? 0 : remaining,
    outstandingBalance: isNowPaid ? 0 : remaining,
    balancePaid: isNowPaid,
  };

  bookingDoc.balanceAmountPence = isNowPaid ? 0 : Math.round(remaining * 100);
  bookingDoc.balancePaid = isNowPaid;
  bookingDoc.paymentStatus = isNowPaid ? "paid" : "unpaid";

  if (isNowPaid) {
    bookingDoc.balanceStatus = "paid";
  }
};

const upsertAccountingForPayment = (
  bookingDoc,
  { paymentStage, commissionGross, commissionVat, commissionNet, passThroughGross, vatRate }
) => {
  if (!bookingDoc) return;

  const current = bookingDoc.accounting?.toObject
    ? bookingDoc.accounting.toObject()
    : bookingDoc.accounting || {};

  bookingDoc.accounting = {
    ...current,
    paymentStage: paymentStage || current.paymentStage || "",
    vatRate: Number.isFinite(vatRate) ? vatRate : (Number.isFinite(current.vatRate) ? current.vatRate : 0.2),
    commissionGross: safeNum(commissionGross ?? current.commissionGross),
    commissionVat: safeNum(commissionVat ?? current.commissionVat),
    commissionNet: safeNum(commissionNet ?? current.commissionNet),
    passThroughGross: safeNum(passThroughGross ?? current.passThroughGross),
    currency: current.currency || "GBP",
  };
};

try {
  switch (event.type) {
    // ----------------------------------------------------
    // Main cart checkout (deposit OR full)
    // ----------------------------------------------------
    case "checkout.session.completed": {
      const session = event.data.object;
      if (isBalanceCheckout(session)) {
        await fulfilBalanceCheckout(session);
        break;
      }


      // Prefer PaymentIntent metadata (you set booking_ref etc there)
      const piId = String(session.payment_intent || "");
      const pi = piId ? await stripe.paymentIntents.retrieve(piId) : null;

      const meta =
        pi?.metadata && Object.keys(pi.metadata).length
          ? pi.metadata
          : session.metadata || {};

      const booking = await findBookingByMeta(meta);
      if (!booking) break;

      const paidMajor = toMajor(session.amount_total ?? pi?.amount_received ?? 0);

      const stage = normaliseStage(
  meta.payment_stage ||
    meta.paymentStage ||
    meta.booking_mode ||
    session.metadata?.payment_stage ||
    session.metadata?.paymentStage ||
    session.metadata?.booking_mode ||
    meta.category ||
    session.metadata?.category ||
    ""
);

      const VAT_RATE = Number(process.env.TSC_VAT_RATE ?? 0.2);

      // These exist for your cart checkout because you set them in createCheckoutSession
      const commissionGross = safeNum(meta.commission_gross);
      const commissionVat = safeNum(meta.commission_vat);
      const commissionNet = safeNum(meta.commission_net);
      const passThroughGross = safeNum(meta.pass_through_gross);

      // Fallback if for some reason metadata is missing: treat as commission
      const computed =
        commissionGross > 0 || passThroughGross > 0
          ? { commissionGross, commissionVat, commissionNet, passThroughGross }
          : (() => {
              const { vat, net } = getVatSplitFromGross(paidMajor, VAT_RATE);
              return {
                commissionGross: paidMajor,
                commissionVat: vat,
                commissionNet: net,
                passThroughGross: 0,
              };
            })();

      booking.sessionId = booking.sessionId || String(session.id || "");
      booking.paymentIntentId = booking.paymentIntentId || piId || "";

      applyPaidAmountToBooking(booking, {
        amountPaidMajor: paidMajor,
        stage: stage === "full" ? "full" : "deposit",
      });

      upsertAccountingForPayment(booking, {
        paymentStage: stage === "full" ? "full" : "deposit",
        ...computed,
        vatRate: VAT_RATE,
      });

      // If they paid full at checkout, make sure balance shows paid
      if (stage === "full") {
        booking.balancePaid = true;
        booking.balanceStatus = "paid";
      }

      await booking.save();
      break;
    }

    // ----------------------------------------------------
    // Stripe Invoice flow (balance + invoice-based addons)
    // ----------------------------------------------------
    case "invoice.paid": {
      const invoice = event.data.object;
      const meta = invoice.metadata || {};

      const stage = normaliseStage(
        meta.stage || meta.paymentStage || meta.payment_stage || ""
      ); // "balance" | "addon_deposit" | "addon_full" | "deposit" | "full"

      const booking = await findBookingByMeta({
        bookingId: meta.bookingId || meta.booking_id || meta.booking_ref,
        booking_ref: meta.booking_ref,
        bookingMongoId: meta.bookingMongoId,
      });
      if (!booking) break;

      const paidMajor = toMajor(invoice.amount_paid ?? invoice.total ?? 0);
      const VAT_RATE = Number(process.env.TSC_VAT_RATE ?? 0.2);

      // Default rule for invoice-based payments:
      // - balance + addons are PASS-THROUGH by default
      // - if you later add commission metadata to invoices, it will honour it
      const explicitCommissionGross = safeNum(meta.commission_gross);
      const explicitPassThroughGross = safeNum(meta.pass_through_gross);

      const computed =
        explicitCommissionGross > 0 || explicitPassThroughGross > 0
          ? (() => {
              const { vat, net } = getVatSplitFromGross(explicitCommissionGross, VAT_RATE);
              return {
                commissionGross: explicitCommissionGross,
                commissionVat: vat,
                commissionNet: net,
                passThroughGross: explicitPassThroughGross,
              };
            })()
          : {
              commissionGross: 0,
              commissionVat: 0,
              commissionNet: 0,
              passThroughGross: paidMajor,
            };

      // Mark add-on entry as paid if relevant
      if (stage === "addon_deposit" || stage === "addon_full") {
        markAddonPaidIfMatching(booking, {
          stage,
          invoiceId: String(invoice.id || ""),
          hostedUrl: String(invoice.hosted_invoice_url || ""),
          paymentIntentId: String(invoice.payment_intent || ""),
        });
      }

     const paymentStage =
  stage === "balance" ? "balance" : stage === "full" ? "full" : "deposit";

applyPaidAmountToBooking(booking, {
  amountPaidMajor: paidMajor,
  stage: paymentStage,
});

upsertAccountingForPayment(booking, {
  paymentStage,
  ...computed,
  vatRate: VAT_RATE,
});

if (paymentStage === "full" || paymentStage === "balance") {
  booking.balancePaid = true;
  booking.balanceStatus = "paid";
  booking.balanceAmountPence = 0;
  booking.paymentStatus = "paid";

  booking.totals = {
    ...(booking.totals?.toObject ? booking.totals.toObject() : booking.totals || {}),
    remainingAmount: 0,
    outstandingBalance: 0,
    balancePaid: true,
  };
}

      await booking.save();
      break;
    }

    // Optional failure logging
    case "invoice.payment_failed":
    case "invoice.finalization_failed":
    case "checkout.session.async_payment_failed": {
      console.warn("⚠️ Stripe payment failure event:", {
        type: event.type,
        id: event?.data?.object?.id,
      });
      break;
    }

    default:
      break;
  }
} catch (handlerErr) {
  console.error("🔥 Stripe webhook handler error:", handlerErr?.message || handlerErr);
  // Still 200 so Stripe doesn't hammer retries while you debug.
}

    return res.status(200).json({ received: true });
  }
);

// JSON/body parsing (after webhook)
// Reject private finance/maintenance requests before parsing their bodies.
app.use("/debug", requireStaffAuth);
app.use("/api/debug", requireStaffAuth);
app.use("/api/admin", requireStaffAuth);
app.use("/api/finance", requireStaffAuth);

// Dedicated signature-verified parsers must run before JSON consumes raw webhooks.
// Voice handling remains disabled unless explicitly configured for test callers.
app.use('/api/voice-enquiries', voiceEnquiryRoutes);
app.use(express.json({ limit: "100mb" }));
app.use(express.urlencoded({ extended: true, limit: "100mb" }));
app.use(voiceIvrRoutes);

/* -------------------------------------------------------------------------- */
/*                         DB + Cloudinary boot/config                         */
/* -------------------------------------------------------------------------- */

connectDB()
  .then(async () => {
    deliverMusicianPaymentIntroductions();
    startSocialHighlightImportWorker();
    startHighlightVettingWorker();
    startVoiceVoicemailWorker();
    startGuidedVoiceWorker();
    runMasterSupplierPricingSync().catch(error => console.error('Master pricing worker unavailable:', error.message));
    const resumedJobs = await resumePendingMusicianBioBackfills();
    if (resumedJobs) {
      console.log(`▶️ Resumed ${resumedJobs} musician biography backfill job(s)`);
    }
  })
  .catch((error) => {
    console.error("❌ Could not resume musician biography backfills:", error?.message || error);
  });
connectCloudinary();

cloudinary.config({
  cloud_name: process.env.REACT_APP_CLOUDINARY_NAME,
  api_key: process.env.REACT_APP_CLOUDINARY_API_KEY,
  api_secret: process.env.REACT_APP_CLOUDINARY_SECRET_KEY,
});

/* -------------------------------------------------------------------------- */
/*                 🌍 Global (optional) request timing middleware              */
/* -------------------------------------------------------------------------- */

app.use((req, res, next) => {
  // Skip noisy routes
  if (
    req.originalUrl.includes("/api/v2/travel/travel-data") ||
    req.originalUrl.includes("/api/availability/subscribe")
  ) {
    return next();
  }

  const start = Date.now();

  res.on("finish", () => {
    const duration = Date.now() - start;
    const status = res.statusCode;

    // skip 304
    if (status === 304) return;

    // uncomment to log every request
    // console.log(`[${req.method}] ${status} ${req.originalUrl} (${duration}ms)`);
  });

  next();
});

/* -------------------------------------------------------------------------- */
/*                                   Debug                                    */
/* -------------------------------------------------------------------------- */

app.get("/debug/base", (_req, res) => {
  res.json({
    INTERNAL_BASE_URL: process.env.INTERNAL_BASE_URL || null,
    BACKEND_PUBLIC_URL: process.env.BACKEND_PUBLIC_URL || null,
    BACKEND_URL: process.env.BACKEND_URL || null,
    time: new Date().toISOString(),
  });
});

app.get("/debug/routes", (_req, res) => {
  res.json(listEndpoints(app));
});

/* -------------------------------------------------------------------------- */
/*                                   Routes                                   */
/* -------------------------------------------------------------------------- */


app.post("/api/admin/dedupe-selected-songs/run", async (req, res) => {
  try {
    console.log("[dedupeSelectedSongs] Manual run started");

    await dedupeSelectedSongsForAllMusicians();

    res.json({
      success: true,
      message: "Dedupe selected songs completed",
    });
  } catch (error) {
    console.error("[dedupeSelectedSongs] Manual run failed:", error);
    res.status(500).json({
      success: false,
      message: error.message || "Dedupe failed",
    });
  }
});

// Extra logging around musician-login (only once)
app.use(
  "/api/musician-login",
  (req, _res, next) => {
    if (req.method !== "OPTIONS") {
      console.log("🎯 hit /api/musician-login", {
        method: req.method,
        origin: req.headers.origin,
      });
    }
    next();
  },
  musicianLoginRouter
);

app.use("/api/sitemap", sitemapRoutes);
app.use("/api/merchant", merchantFeedRoutes);
app.use("/api/social-oauth", socialOAuthRoutes);
app.use("/api/v2", v2Routes);
app.use("/api/agent-dashboard", agentDashboardRoutes);
app.use("/api/automation-config", automationConfigRoutes);

app.use("/api/user", userRouter);
app.use("/api/auth", authRoutes);
app.use("/api/account", accountRouter);
app.use("/api/musician", musicianRouter);

app.use("/api/act", actV2Routes);
app.use("/api/musician/act-v2", actV2Routes);

app.use("/api/availability", availabilityRoutes);

app.post(
  "/api/shortlist/twilio/inbound",
  express.urlencoded({ extended: false }),
  (req, res) => {
    console.log("🟡 Legacy Twilio alias hit", {
      from: req.body?.From,
      to: req.body?.To,
      body: req.body?.Body,
    });

    return twilioInbound(req, res);
  }
);

app.use("/api/shortlist", shortlistRoutes);
app.use("/api/board/enquiries", enquiryBoardRoutes);
app.use("/api/messages", messageRoutes);
app.use("/api/deputy-opportunities", deputyOpportunityRoutes);
app.use("/api/deputy-jobs", deputyJobRouter);
app.use("/api/email-preferences", musicianEmailPreferencesRoutes);
app.use("/api/originals", originalsRoutes);
// Deployment capability only; no roster or musician data is exposed here.
app.get('/api/roster-capabilities', (_req,res)=>res.json({version:1,urgentDeputyChain:true,urgentDeputyIntervalMinutes:60,parallelDeputyBoardWithinHours:48,bookingWithdrawalEmails:true,jobRecipientExclusions:true,regionalPools:true,allocationExclusions:true,samePersonRoleExclusions:true,bookingRoleUpgrades:true,sharedDeputySkills:true,transportPriority:true,vocalistLineupEligibility:true,roleReplacementRouting:true,regionalOriginals:true,paAllocationSequencing:true,paOfferDutySafety:true,cataloguePricingVisibility:true,whatsappDeliveryProgress:true,savedClientAutomationWording:true,djEventDetailsReminders:true,bookingFeedbackDecember3:true,musicianDietaryReminders:true}));
app.use("/api/regular-deputies", regularDeputiesRoutes);
app.use("/api/deputy-recruitment", deputyRecruitmentRoutes);
app.use("/api/venue-email-preferences", venueEmailPreferencesRoutes);
app.use("/api/venues", venueRoutes);
app.use("/api/locations", locationPageRoutes);

app.use("/api/cart", cartRouter);
app.use("/api/booking", bookingRoutes);
app.use("/api/notifications", notificationsRoutes);
app.use("/api/payments", paymentsRouter);
app.use("/api/invoices", invoiceRoutes);
app.use("/api/board/bookings", bookingBoardRoutes);
app.use('/api/booking-stories', bookingStoryRoutes);
cron.schedule('* * * * *', () => {
  if (mongoose.connection.readyState !== 1) return;
  runBookingStoryQueue().catch(e => console.error('Booking story queue:', e.message));
  runOriginalRoundStories().catch(e => console.error('Originals round story queue:', e.message));
  queueOriginalRoundsReady().catch(e => console.error('Originals recording windows:', e.message));
});
cron.schedule('*/5 * * * *', () => {
  if (mongoose.connection.readyState !== 1) return;
  reconcileBookingStories().catch(e => console.error('Booking story reconciliation:', e.message));
});

app.use("/api/newsletter", newsletterRoutes);
app.use("/api/noticeboard", noticeRoutes);
app.use("/api/feedback", feedbackRoutes);
app.use('/api/peer-reviews', peerReviewRoutes);
app.use("/api/seo-keywords", seoKeywordRoutes);

app.use("/api/upload", uploadRoutes);

app.use("/api/google", googleRoutes);
app.use("/api/calendar", calendarWebhook);

app.use("/api/act-pre-submissions", actPreSubmissionRoutes);
app.use("/api/moderation", moderationRoutes);

app.use("/api/finance/bookings", bookingForecastRouter);
app.use("/api/finance/forecast", forecastRouter);
app.use("/api/finance/accounts", financeAccountRouter);
app.use("/api/finance/musician-payments", musicianPaymentPlanRouter);
app.use('/api/band-payment-terms', bandPaymentTermsRouter);
app.use("/api/finance/transactions", financeTransactionRouter);
app.use("/api/finance/forecast-events", forecastEventRouter);
app.use("/api/finance/recurring-rules", recurringForecastRuleRouter);
app.use("/api/finance/reconcile", financeReconciliationRouter);
app.use("/api/finance/tax", financeTaxRouter);

app.use("/api/finance/forecast", financeForecastRoutes);

app.use("/api/debug", debugRoutes);
app.use("/api/allocations", allocationRoutes);
app.use("/api", adminRoutes);

// Google webhooks (keep as-is)
app.post("/api/google/webhook", handleGoogleWebhook);
app.post("/api/google/notifications", handleGoogleWebhook);

// Twilio test endpoint
app.post(
  "/api/shortlist/wh",
  express.urlencoded({ extended: false }),
  (req, res) => {
    console.log("✅ Twilio inbound webhook hit /wh", {
      keys: Object.keys(req.body || {}),
      from: req.body?.From,
      to: req.body?.To,
      bodyPreview: String(req.body?.Body || "").slice(0, 160),
    });
    res.sendStatus(200);
  }
);

// Twilio status/inbound
app.post(
  "/api/twilio/inbound",
  express.urlencoded({ extended: false }),
  twilioInbound
);
app.post(
  "/api/twilio/status",
  express.urlencoded({ extended: false }),
  twilioStatus
);

// Availability direct mount
app.get("/api/availability/acts-available", async (req, res) => {
  const date = String(req.query?.date || "").slice(0, 10);
  console.log("🗓️  GET /api/availability/acts-available", { date });
  try {
    return await getAvailableActIds(req, res);
  } catch (err) {
    console.error("❌ acts-available failed:", err?.message || err);
    return res.status(500).json({ success: false, message: "Server error" });
  }
});

// Health check
app.get("/", (_req, res) => {
  res.send("✅ API Working");
});

/* -------------------------------------------------------------------------- */
/*                            Global error handler                             */
/* -------------------------------------------------------------------------- */

app.use((err, req, res, next) => {
  if (err?.name === "MulterError") {
    return res.status(err.code === "LIMIT_FILE_SIZE" ? 413 : 400).json({
      success: false, message: err.code === "LIMIT_FILE_SIZE" ? "Uploaded file is too large." : "Invalid file upload.",
    });
  }
  console.error("🔥 Unhandled error:", err?.stack || err);
  if (res.headersSent) return;
  res.status(err.status || 500).json({
    success: false,
    message: err.message || "Server error",
  });
});

/* -------------------------------------------------------------------------- */
/*                          Cron & background jobs                             */
/* -------------------------------------------------------------------------- */

// Start reminders queue
startRemindersPoller({ intervalMs: 30000 });

startDedupeSelectedSongsCron();

// kick off a light poller every 2 minutes (no-op if nothing is due)
if (process.env.ENABLE_DEFERRED_AVAILABILITY !== "0") {
  setInterval(() => {
    processDueDeputyEscalations().catch((e) =>
      console.warn("[deferredAvailability] poller error:", e.message)
    );
  }, 2 * 60 * 1000);
}



// Manual route to process deferred availability
app.get("/api/availability/process-deferred", async (_req, res) => {
  try {
    const out = await processDueDeputyEscalations({ maxBatch: 50 });
    res.json({ ok: true, ...out });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

// Poll the persistent pricing schedule; a database lease prevents overlapping runs.
cron.schedule("* * * * *", () => {
  runMasterSupplierPricingSync().catch(error => console.error('Master pricing worker unavailable:', error.message));
}, { timezone: "Europe/London" });

// Recover allocation diary writes after transient failures and process restarts.
cron.schedule('* * * * *', () => {
  runBookingCalendarSync().catch(error => console.error('Booking diary sync failed:', error.message));
  preparePendingBookingClientDocuments().catch(error => console.error('Booking invoice preparation failed:',error.message));
  runBookingMusicianHandovers().catch(error => console.error('Musician handover check failed:', error.message));
}, {timezone: 'Europe/London', noOverlap: true});

// Short-notice chains widen hourly; the minute scheduler also catches the 48-hour boundary.
cron.schedule('* * * * *', async () => {
  try { await runUrgentDeputySearches(); } catch (e) { console.error('Urgent deputy search failed', e.message); }
  try { await deliverAutomaticDeputyJobNotifications(); } catch (e) { console.error('Automatic job notifications failed', e.message); }
  try { await deliverBookingWithdrawalNotices(); } catch (e) { console.error('Withdrawal notice delivery failed', e.message); }
}, { timezone: 'Europe/London', noOverlap: true });

// Notify other applicants after an allocation, respecting their separate preference.
cron.schedule('* * * * *', () => {
  notifyDirectOfferManagers().catch(error=>console.error('Direct offer manager email failed:',error.message));
  reconcileDirectOfferAllocations().catch(error=>console.error('Direct offer reconciliation failed:',error.message));
  deliverDeputyOutcomeEmails().catch(error => console.error('Deputy outcome emails failed:', error.message));
}, { timezone: 'Europe/London', noOverlap: true });

// Publish unfilled booked roles at seven days; holds and client approvals win.
cron.schedule("*/15 * * * *", async()=>{
 try { await runBookingAllocationEscalation(); }
 catch(error){console.error('Booking allocation deadline check failed:',error.message);}
},{timezone:"Europe/London",noOverlap:true});

// Upgraded vocalist roles release bass immediately; offers wait for vocal confirmation.
cron.schedule("* * * * *", async()=>{
 try { await processPendingBookingRoleUpgrades(); }
 catch(error){console.error('Booking role upgrade dispatch failed:',error.message);}
},{timezone:"Europe/London",noOverlap:true});

// Combined instrument/PA roles are secured before the remaining instrument.
cron.schedule('* * * * *',async()=>{
 try{await processPendingPaAllocations();}catch(error){console.error('PA allocation dispatch failed:',error.message);}
},{timezone:'Europe/London',noOverlap:true});

// Booking-role chase/escalation keeps its existing hourly schedule.
cron.schedule("* * * * *", async () => {
  try { await processDependentBookingOffers(); }
  catch (error) { console.error('Dependent booking offer dispatch failed:', error.message); }
}, { timezone: "Europe/London", noOverlap: true });

cron.schedule('*/15 * * * *',async()=>{
 if(mongoose.connection.readyState!==1)return;
 try{const result=await runDietaryProfileReminders();if(result.sent||result.failed)console.log('Dietary profile reminders',result);}catch(error){console.error('Dietary profile reminder check failed',error.message);}
},{timezone:'Europe/London',noOverlap:true});

cron.schedule("0 * * * *", async () => {
  await runChaseAndEscalation();
});

// A pending availability request gets its first chase after three hours.
// The runner enforces London quiet hours and atomically claims each exact request.
cron.schedule("*/5 * * * *", async () => {
  try {
    await runAvailabilityChasers();
  } catch (error) {
    console.error("Availability chaser failed", error?.message || error);
  }
}, { timezone: "Europe/London", noOverlap: true });

// Originals automation only updates workflow state and queues notifications.
// It never sends messages directly and is disabled unless deliberately enabled.
cron.schedule("*/5 * * * *", async () => {
  if (String(process.env.ORIGINALS_AUTOMATION_ENABLED || "").toLowerCase() !== "true") return;
  try {
    const result = await runOriginalsAutomation();
    console.log("🎼 [CRON] Originals workflow automation complete:", result);
  } catch (error) {
    console.error("❌ [CRON] Originals workflow automation failed:", error?.message || error);
  }
});

// Originals email retries are independent of the optional workflow-state automation.
cron.schedule("* * * * *", async () => {
  try {
    try { await originalStemChatActivity.reconcile(); }
    catch (error) { console.error('Originals stem chat recovery failed:', error.message); }
    const results = await Promise.allSettled([deliverOriginalChatNotifications(), deliverOriginalReferrals(), runOriginalRoundNotifications(), reconcileOriginalRoundInvitations(), deliverOriginalProjectEmails(), deliverOriginalRoundLifecycleNotifications(), deliverOriginalReservationReminders(), deliverOriginalAgreementReceipts()]);
    for (const result of results) if (result.status === "rejected") console.error("Originals notification worker failed:", result.reason?.message || result.reason);
  }
  catch (error) { console.error("Originals chat notification retry failed:", error?.message || error); }
});

// Privately index new uploads and gradually inventory/check legacy video links.
// Recipient messaging remains independently gated by environment flags.
cron.schedule("*/15 * * * *", async () => {
  if (String(process.env.VIDEO_MIGRATION_AUTOMATION_ENABLED || "").toLowerCase() !== "true") return;
  try {
    const result = await runVideoMigrationAutomation();
    console.log("🎬 [CRON] Video migration automation complete:", result);
  } catch (error) {
    console.error("❌ [CRON] Video migration automation failed:", error?.message || error);
  }
}, { timezone: "Europe/London" });

// Venue follow-up: records the latest public performance, then contacts only venues
// that have not updated their profile. Disabled until an explicit start date is set.
cron.schedule('0 10 * * *', async () => { try { const result = await runVenuePostGig();if (!result.disabled) console.log('Venue follow-up results', result.results); } catch (error) { console.error('Venue follow-up failed', error.message); } }, { timezone: 'Europe/London' });

// Review digest: Wednesday and Friday at 09:00 London time, maximum 50 items.
cron.schedule("0 9 * * 3,5", async () => {
  try {
    const result = await sendVideoReviewDigest();
    console.log("📧 [CRON] Video review digest:", result);
  } catch (error) {
    console.error("❌ [CRON] Video review digest failed:", error?.message || error);
  }
}, { timezone: "Europe/London" });

// Release deputy payouts daily at 06:00 London time
cron.schedule('*/15 * * * *', async () => {
  try { await runBandBalanceUpdates(); }
  catch (error) { console.error('Band balance updates failed:', error.message); }
}, { timezone: 'Europe/London' });

let introducingMusicianPayments = false;
async function deliverMusicianPaymentIntroductions() {
  if (introducingMusicianPayments || process.env.RENDER_SERVICE_NAME !== 'tsc-backend-v2' || process.env.IS_PULL_REQUEST === 'true' || mongoose.connection.db?.databaseName !== 'tsc2025') return;
  introducingMusicianPayments = true;
  try {
    const result = await runMusicianPaymentIntroductions();
    if (result.eligible || result.unresolvedSlots) console.log('Musician payment introductions:', result);
  } catch (error) {
    console.error('Musician payment introductions need checking:', error.message);
  } finally {
    introducingMusicianPayments = false;
  }
}
cron.schedule('*/5 * * * *', deliverMusicianPaymentIntroductions, { timezone: 'Europe/London' });

cron.schedule('*/15 * * * *', async () => {
  try { await runTellerooPayments(); }
  catch { console.error('Telleroo payment run needs checking; no unconfirmed payment is retried.'); }
}, { timezone: 'Europe/London' });

cron.schedule('0 6 * * 1', async () => {
  try { await prepareStarlingMondayBatch(); }
  catch { console.error('Starling Monday file needs review. No bank transfer was made.'); }
}, { timezone: 'Europe/London' });

cron.schedule(
  "0 6 * * *",
  async () => {
    console.log("💸 [CRON] Running deputy payout release...");
    try {
      const result = await runDeputyPayoutRelease({ asOfDate: new Date() });
      if (result.disabled) {
        console.log("🔒 [CRON] Deputy payouts disabled; no transfers attempted.");
        return;
      }
      console.log("✅ [CRON] Deputy payout release complete:", {
        checkedCount: result.checkedCount,
        releasedCount: result.releasedCount,
        totalReleased: result.totalReleased,
        financeEmailSent: Boolean(result.financeEmailResult?.success),
      });
    } catch (err) {
      console.error(
        "❌ [CRON] Deputy payout release failed:",
        err?.message || err
      );
    }
  },
  { timezone: "Europe/London" }
);

// Refresh availability badges every 30 minutes
cron.schedule("*/30 * * * *", async () => {
  console.log("🔁 [CRON] Refreshing availability badges...");
  try {
    const acts = await actModel
      .find({})
      .select("_id name tscName formattedAddress availabilityBadges lineups")
      .lean();

    for (const act of acts) {
      const dates = new Set(
        (Array.isArray(act.availabilityBadges)
          ? act.availabilityBadges.map((b) => b.dateISO)
          : [act.availabilityBadges?.dateISO]
        ).filter(Boolean)
      );

      for (const dateISO of dates) {
        const badge = await buildAvailabilityBadgeFromRows(act, dateISO);
        if (badge) {
          await actModel.updateOne(
            { _id: act._id },
            { $set: { [`availabilityBadges.${dateISO}`]: badge } }
          );
          console.log(
            `✅ Refreshed badge for ${act.tscName || act.name} (${dateISO})`
          );
        } else {
          console.log(
            `🪶 No badge data for ${act.tscName || act.name} (${dateISO})`
          );
        }
      }
    }

    console.log("🌙 [CRON] Badge refresh complete.");
  } catch (err) {
    console.error("❌ [CRON] Badge refresh failed:", err);
  }
});

// Persisted jobs keep their due time through missed pushes and restarts.
cron.schedule('* * * * *', async () => {
  try { await runCalendarDeclineReconciliation(); }
  catch(error) { console.error('Calendar decline worker failed:',error.message); }
});

// Re-register Google Calendar webhook daily at 03:00 UTC
let isRegistering = false;

cron.schedule("0 3 * * *", async () => {
  if (isRegistering) {
    console.log("⏸️ Skipping duplicate cron run (already refreshing)");
    return;
  }

  try {
    isRegistering = true;
    console.log("🔄 [CRON] Re-registering Google Calendar webhook...");
    const resWatch = await watchCalendar();
    console.log("✅ Webhook refreshed:", resWatch?.id || "(no id returned)");
  } catch (err) {
    console.error("❌ [CRON] Webhook refresh failed:", err.message);
  } finally {
    isRegistering = false;
  }
});

// Client email automations use server-side recipient and booking allowlists
// during the staged rollout. Re-check during business hours so a restart or a
// temporary provider failure cannot miss the day; the delivery ledger prevents
// duplicate sends.
cron.schedule(
  "5 9-17 * * *",
  async () => {
    try {
      const result = await runClientAutomations();
      console.log("📨 Client automation run complete", result);
      const enquiryResult = await runEnquiryDayTwoFollowups();
      console.log("📨 Enquiry Day 2 follow-up run complete", enquiryResult);
      const enquiryDayFourResult = await runEnquiryDayFourFollowups();
      console.log("📨 Enquiry Day 4 follow-up run complete", enquiryDayFourResult);
      const enquiryDaySixResult = await runEnquiryDaySixFollowups();
      console.log("📨 Enquiry Day 6 follow-up run complete", enquiryDaySixResult);
    } catch (error) {
      console.error("❌ Client automation run failed", error?.message || error);
    }
  },
  { timezone: "Europe/London" },
);

// Daily internal safety report. It shows every upcoming booking alongside the
// live allowlist state, planned client automations and the delivery ledger.
cron.schedule(
  process.env.CLIENT_AUTOMATION_DIGEST_CRON || "0 8 * * *",
  async () => {
    try {
      const result = await sendClientAutomationDigest();
      console.log("📋 Client automation safety digest complete", result);
    } catch (error) {
      console.error("❌ Client automation safety digest failed", error?.message || error);
    }
  },
  { timezone: "Europe/London" },
);

// Search Console final data normally lags by a few days, so report on the 4th.
cron.schedule(
  "15 9 4 * *",
  async () => {
    try {
      const result = await runSeoMonthlyReport({ sendEmailReport: true, skipIfEmailed: true });
      console.log("🔎 Monthly SEO keyword report sent", {
        periodStart: result.periodStart,
        periodEnd: result.periodEnd,
      });
    } catch (error) {
      console.error("❌ Monthly SEO keyword report failed", error?.message || error);
    }
  },
  { timezone: "Europe/London" },
);

console.log(
  "🕒 Cron job scheduled: Google Calendar webhook will refresh daily at 03:00 UTC"
);
console.log(
  "🕒 Cron job scheduled: Deputy payouts will release daily at 06:00 Europe/London"
);

/* -------------------------------------------------------------------------- */
/*                                   Server                                   */
/* -------------------------------------------------------------------------- */

app.listen(port, () => {
  console.log(`🚀 Server started on PORT: ${port}`);
  startMemoryMonitor();
});

// Auto-register Google Calendar watch channel at startup
(async () => {
  try {
    await watchCalendar();
    console.log("📡 Google Calendar watch channel started");
  } catch (err) {
    console.warn("⚠️ Could not start calendar watch:", err.message);
  }
})();
