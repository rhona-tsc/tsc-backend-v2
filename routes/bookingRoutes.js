import { musicianCancellationNotice } from "../utils/musicianCancellationPolicy.js";
import { hasBookedDJ } from '../utils/eventDetailsReminderVariant.js';
import { musicianPaymentNotice } from '../utils/musicianPaymentTerms.js';
import { clientBookingResponse, clientEventSheetFields } from '../utils/clientBookingPrivacy.js';
import { musicianPaymentParagraphs } from '../utils/musicianPaymentCopy.js';
import { getSectionAttachments } from "../utils/eventSheetAttachments.js";
import {
  isSectionAttachmentImage,
  loadEventSheetAttachmentPreviews,
} from "../utils/eventSheetAttachmentPreviews.js";
import musicianAuth from '../middleware/musicianAuth.js';
import { withdrawMyBooking } from '../controllers/allocationController.js';
// routes/bookingRoutes.js
import express from "express";
import { buildEventSheetUrl } from "../utils/publicSiteUrl.js";
import verifyToken from "../middleware/agentAuth.js";
import {
  createCheckoutSession,
  getBookingMeasurement,
  completeBooking,
  manualCreateBooking,
  markMusicianAsPaid,
  getBookingByRef,
  updateEventSheet,
  ensureEmergencyContact,
  completeBookingV2,
  previewContractHtml,
  generateContractPdf,
} from "../controllers/bookingController.js";
import Booking from "../models/bookingModel.js";
import Act from "../models/actModel.js";
import BookingBoardItem from "../models/bookingBoardItem.js";
import Musician from "../models/musicianModel.js";
import { updateOrCreateBookingEvent } from "../utils/updateOrCreateBookingEvent.js";
import mongoose from "mongoose";
import nodemailer from "nodemailer";
import PDFDocument from "pdfkit";
import { PDFDocument as PDFLibDocument, StandardFonts, rgb } from "pdf-lib";
import crypto from "crypto";
import multer from "multer";
import { buildBandEventSheetEmailHtml } from "../utils/tscEmailBranding.js";
import {
  buildBandSheetPdfUrl,
  buildBandSheetShareUrl,
} from "../utils/bandSheetUrl.js";
import {
  bandSheetTokenLookup,
  cleanBandSheetToken,
} from "../utils/bandSheetTokenRegistry.js";
import {
  didSongSectionBecomeComplete,
  sendSongSuggestionsCompletedNotification,
} from "../services/eventSheetSectionNotificationService.js";
import { resolveBookedActName } from "../utils/bookingDisplayName.js";

import { isEncoreBooking, resolveEncoreSettlement } from "../utils/encoreSettlement.js";
import { effectiveLineupRoles, lineupDisplayLabel, bookingExtras, additionalMusicianRoles } from "../utils/bookingLineupAdditions.js";
const router = express.Router();
// This router also serves the editable client sheet. Private band information
// is available through the band PDF, never through its JSON responses.
router.use((req, res, next) => {
  const json = res.json.bind(res);
  res.json = value => {
    res.set('Cache-Control', 'private, no-store');
    return json(clientBookingResponse(value));
  };
  next();
});
// Older cached musician portals used this path. Keep the same ownership checks.
router.post('/bookings/:id/withdraw', musicianAuth, withdrawMyBooking);
router.get("/measurement", getBookingMeasurement);

const formatOrdinalDate = (value, { weekday = false } = {}) => {
  const isoMatch = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  const date =
    value instanceof Date
      ? value
      : isoMatch
        ? new Date(
            Number(isoMatch[1]),
            Number(isoMatch[2]) - 1,
            Number(isoMatch[3]),
            12,
          )
        : new Date(value);

  if (Number.isNaN(date.getTime())) return "";

  const day = date.getDate();
  const remainder = day % 100;
  const suffix =
    remainder >= 11 && remainder <= 13
      ? "th"
      : day % 10 === 1
        ? "st"
        : day % 10 === 2
          ? "nd"
          : day % 10 === 3
            ? "rd"
            : "th";
  const dateText = `${day}${suffix} ${date.toLocaleDateString("en-GB", {
    month: "long",
    year: "numeric",
  })}`;

  return weekday
    ? `${date.toLocaleDateString("en-GB", { weekday: "long" })}, ${dateText}`
    : dateText;
};

export const withConfirmedAllocation = async (booking, { BoardModel = BookingBoardItem, ActModel = Act, MusicianModel = Musician } = {}) => {
  if (!booking) return booking;
  const plain = typeof booking.toObject === "function" ? booking.toObject() : booking;
  const conditions = [];
  if (plain.bookingId || plain.bookingRef) {
    conditions.push({ bookingRef: plain.bookingId || plain.bookingRef });
  }
  if (plain._id) {
    conditions.push({ bookingId: plain._id }, { sourceBookingId: plain._id });
  }
  const board = conditions.length
    ? await BoardModel.findOne({ $or: conditions }).lean()
    : null;
  const assignments = [
    board?.assignedMusicians,
    board?.bookingMusicians,
    board?.bandLineup,
  ].find((items) => Array.isArray(items) && items.length) || [];
  // Planned slots need fresh profile information too, while only accepted
  // musicians belong in the client-facing confirmed roster.
  const musicianIds = assignments
    .map((member) => member?.musicianId)
    .filter((id) => mongoose.isValidObjectId(String(id || "")));
  const profiles = musicianIds.length
    ? await MusicianModel.find({ _id: { $in: musicianIds } })
        .select("dietaryRequirements musicianSlug firstName lastName")
        .lean()
    : [];
  const profileById = new Map(
    profiles.map((profile) => [String(profile._id), profile]),
  );
  const enrichedAssignments = assignments.map((member) => {
    const profile = profileById.get(String(member?.musicianId || ""));
    return {
      ...member,
      dietaryRequirements:
        profile?.dietaryRequirements || member?.dietaryRequirements || "",
      musicianSlug: profile?.musicianSlug || member?.musicianSlug || "",
    };
  });
  const enriched = enrichedAssignments.filter((member) =>
    ["accepted", "confirmed"].includes(String(member?.status || "").trim().toLowerCase()),
  );
  const boardActName = resolveBookedActName({ board, booking: plain });
  const boardActId =
    board?.actId ||
    (Array.isArray(board?.actsSummary) ? board.actsSummary[0]?.actId : null) ||
    plain?.actsSummary?.[0]?.actId ||
    plain?.act ||
    null;
  let actProfile = null;
  if (mongoose.isValidObjectId(String(boardActId || ""))) {
    actProfile = await ActModel.findById(boardActId)
      .select("name tscName images coverImage profileImage videos tscVideos lineups")
      .lean();
  }
  if (!actProfile && boardActName) {
    const escapedName = boardActName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    actProfile = await ActModel.findOne({
      $or: [
        { tscName: { $regex: `^${escapedName}$`, $options: "i" } },
        { name: { $regex: `^${escapedName}$`, $options: "i" } },
      ],
    })
      .select("name tscName images coverImage profileImage videos tscVideos lineups")
      .lean();
  }
  const encoreTotals = board && isEncoreBooking(board) ? resolveEncoreSettlement(board) : null;
  const displayLineup = board ? lineupDisplayLabel(board) : lineupDisplayLabel(plain);
  const boardBookingTotal = Number(board?.grossValue || 0);
  const boardDepositPaid = Number(
    board?.payments?.depositChargedAmount ?? board?.payments?.depositAmount ?? 0,
  );
  const boardBalance = board?.balanceAmountPence != null
    ? Number(board.balanceAmountPence) / 100
    : Math.max(0, boardBookingTotal - boardDepositPaid);
  const coreFirstAct = Array.isArray(plain?.actsSummary) ? plain.actsSummary[0] : null;
  const boardFirstAct = Array.isArray(board?.actsSummary) ? board.actsSummary[0] : null;
  const bookingFirstAct = {
    ...(coreFirstAct || {}),
    ...(boardFirstAct || {}),
  };
  const additions = additionalMusicianRoles(board || plain);
  const effectiveMembers = additions.length ? getLineupMembersForPdf({
    ...plain, ...(board || {}), actsSummary: [bookingFirstAct],
  }, actProfile) : [];
  const mergedFirstAct = {
    ...bookingFirstAct,
    ...(actProfile?._id || boardActId ? { actId: actProfile?._id || boardActId } : {}),
    ...(boardActName ? { actName: boardActName, tscName: boardActName, name: boardActName } : {}),
    ...(actProfile
      ? {
          act: actProfile,
          images: actProfile.images || [],
          coverImage: actProfile.coverImage || [],
          profileImage: actProfile.profileImage || [],
          videos: actProfile.videos || [],
          tscVideos: actProfile.tscVideos || [],
          lineups: actProfile.lineups || [],
        }
      : {}),
    ...(board?.lineupSelected ? { lineupLabel: displayLineup } : {}),
    ...(additions.length ? {
      bandSize: effectiveMembers.filter(member => !isNonPerformerForPdf(member)).length,
      bandMembers: effectiveMembers,
      lineup: { ...(bookingFirstAct.lineup || {}), bandMembers: effectiveMembers,
        hasAdditionalMusicians: true,
        hotMeal: effectiveMembers.filter(member => !isNonPerformerForPdf(member)).length },
    } : {}),
    ...((board?.arrivalTime || board?.startTime || board?.finishTime)
      ? {
          performance: {
            ...(bookingFirstAct?.performance || {}),
            ...(board?.arrivalTime ? { arrivalTime: board.arrivalTime } : {}),
            ...(board?.startTime ? { startTime: board.startTime } : {}),
            ...(board?.finishTime ? { finishTime: board.finishTime } : {}),
          },
        }
      : {}),
  };
  return {
    ...plain,
    ...(board?._id ? { bookingBoardId: String(board._id) } : {}),
    ...(board?.musicianCancellationPolicy ? { musicianCancellationPolicy: board.musicianCancellationPolicy } : {}),
    musicianPaymentNotice: musicianPaymentNotice(board || plain),
    ...(board?.paymentInstructions?.paymentMethod === "bank_transfer" ? { balancePaymentMethod: "invoice" } : {}),
    ...(board?.bookingRef ? { bookingRef: board.bookingRef } : {}),
    ...(board?.clientFirstNames || board?.bookerName
      ? {
          clientFirstNames: board.clientFirstNames || board.bookerName,
          clientName: board.bookerName || board.clientFirstNames,
          clientLastName:
            board.clientLastName ||
            String(board.bookerName || "").trim().split(/\s+/).slice(1).join(" "),
        }
      : {}),
    ...(board?.clientEmails?.[0]?.email ? { clientEmail: board.clientEmails[0].email } : {}),
    ...(board?.contactRole ? { contactRole: board.contactRole } : {}),
    ...(board?.agent
      ? { agent: board.agent, bookingSource: board.agent }
      : {}),
    ...(board?.bookingDetails
      ? {
          bookingDetails: {
            ...(plain?.bookingDetails || {}),
            ...board.bookingDetails,
          },
          djServicesBooked: hasBookedDJ(board),
          playlistService: board.bookingDetails.playlistService || "",
        }
      : {}),
    ...(board?.eventDateISO ? { eventDateISO: board.eventDateISO, eventDate: board.eventDateISO } : {}),
    ...(board?.eventType ? { eventType: board.eventType } : {}),
    ...(boardActName ? { actName: boardActName, actTscName: boardActName, tscName: boardActName } : {}),
    ...(board?.address || board?.venueAddress || board?.venue
      ? {
          address: board.address || board.venueAddress || board.venue,
          venueAddress: board.venueAddress || board.address || board.venue,
          venue: board.venue || board.address || board.venueAddress,
        }
      : {}),
    ...(board?.lineupSelected
      ? { lineupSelected: board.lineupSelected, lineupLabel: displayLineup }
      : {}),
    ...(Array.isArray(board?.lineupComposition) && board.lineupComposition.length
      ? { lineupComposition: board.lineupComposition }
      : {}),
    ...(board?.arrivalTime ? { arrivalTime: board.arrivalTime } : {}),
    ...(board?.startTime ? { startTime: board.startTime } : {}),
    ...(board?.setupTime ? { setupTime: board.setupTime } : {}),
    ...(board?.changeTime ? { changeTime: board.changeTime } : {}),
    ...(board?.finishTime ? { finishTime: board.finishTime } : {}),
    ...(board?.performancePlan ? { performancePlan: board.performancePlan } : {}),
    ...(board?.performanceArea ? { performanceArea: board.performanceArea } : {}),
    ...(boardBookingTotal > 0
      ? {
          currency: board?.accounting?.currency || plain?.currency || "GBP",
          totals: {
            ...(plain?.totals || {}),
            bookingTotal: boardBookingTotal,
            contractTotal: boardBookingTotal,
            fullAmount: boardBookingTotal,
            addOnsPostBooking: 0,
            depositAmount: boardDepositPaid,
            chargedAmount: boardDepositPaid,
            remainingAmount: boardBalance,
            outstandingBalance: boardBalance,
          },
          balanceAmountPence: Math.round(boardBalance * 100),
        }
      : {}),
    ...(board ? { extras: bookingExtras(board) } : {}),
    ...(encoreTotals ? {
      totals: { ...(plain.totals || {}), ...encoreTotals, balancePaid: encoreTotals.remainingAmount <= 0.01 },
      paymentArrangement: encoreTotals.paymentArrangement,
      extrasPaymentUrl: board?.payments?.extrasInvoiceUrl || "",
      balanceAmountPence: Math.round(encoreTotals.remainingAmount * 100),
    } : {}),
    actsSummary: Object.keys(mergedFirstAct).length
      ? [mergedFirstAct, ...(plain?.actsSummary || []).slice(1)]
      : plain?.actsSummary,
    assignedMusicians: enriched,
    bookingMusicians: enriched,
    bandLineup: enriched,
    plannedMusicians: enrichedAssignments,
  };
};

/* -------------------------------------------------------------------------- */
/*              POST /:id/ensure-emergency-contact                            */
/* -------------------------------------------------------------------------- */
router.post(
  "/:id/ensure-emergency-contact",
  (req, res, next) => {
    console.log(
      `✅ (routes/bookingRoutes.js) POST /api/booking/:id/ensure-emergency-contact called at`,
      new Date().toISOString(),
      {
        id: req.params?.id,
        bodyKeys: Object.keys(req.body || {}),
      },
    );
    next();
  },
  ensureEmergencyContact,
);

/* -------------------------------------------------------------------------- */
/*              POST /create-checkout-session                                 */
/* -------------------------------------------------------------------------- */
router.post(
  "/create-checkout-session",
  (req, res, next) => {
    console.log(
      `✅ (routes/bookingRoutes.js) POST /api/booking/create-checkout-session called at`,
      new Date().toISOString(),
      {
        bodyKeys: Object.keys(req.body || {}),
      },
    );
    next();
  },
  createCheckoutSession,
);

/* -------------------------------------------------------------------------- */
/*              GET /booking-complete                                         */
/* -------------------------------------------------------------------------- */
router.get(
  "/booking-complete",
  (req, res, next) => {
    console.log(
      `✅ (routes/bookingRoutes.js) GET /api/booking/booking-complete called at`,
      new Date().toISOString(),
      {
        query: req.query,
      },
    );
    next();
  },
  completeBookingV2,
);

// --------------------------------------------------------------------------
// Contract preview/pdf aliases (allows calling /api/bookings/:id/contract/*
// if this router is mounted at /api/bookings)
// --------------------------------------------------------------------------
router.get("/:id/contract/preview", previewContractHtml);
router.get("/:id/contract/pdf", generateContractPdf);

/* -------------------------------------------------------------------------- */
/*              GET /user/:userId                                             */
/* -------------------------------------------------------------------------- */
router.get("/user/:userId", async (req, res) => {
  console.log(
    `✅ (routes/bookingRoutes.js) GET /api/booking/user/:userId called at`,
    new Date().toISOString(),
    {
      userId: req.params.userId,
    },
  );
  try {
    const bookings = await Booking.find({ userId: req.params.userId }).sort({
      createdAt: -1,
    });
    res.json(bookings);
  } catch (error) {
    console.error("❌ Error fetching bookings:", error);
    res.status(500).json({ message: "Failed to fetch bookings" });
  }
});

/* -------------------------------------------------------------------------- */
/*              GET /booking/:id                                              */
/* -------------------------------------------------------------------------- */
router.get("/booking/:id", async (req, res) => {
  console.log(`GET /api/booking/booking/:id called`, { id: req.params.id });

  const id = req.params.id.trim();

  try {
    // Helper: is valid ObjectId?
    const isObjectId =
      mongoose.Types.ObjectId.isValid(id) &&
      String(new mongoose.Types.ObjectId(id)) === id;

    let booking;

    if (isObjectId) {
      // Try using _id
      booking = await Booking.findById(id);
    } else {
      // Try using bookingId
      booking = await Booking.findOne({ bookingId: id });
    }

    if (!booking) {
      return res.status(404).json({ message: "Booking not found" });
    }

    res.json(await withConfirmedAllocation(booking));
  } catch (err) {
    console.error("❌ booking/:id fetch error:", err);
    res.status(500).json({ message: "Failed to fetch booking" });
  }
});

/* -------------------------------------------------------------------------- */
/*              GET /booking/by-ref/:bookingId                                */
/* -------------------------------------------------------------------------- */
router.get("/by-ref/:bookingId", async (req, res) => {
  console.log(
    `✅ (routes/bookingRoutes.js) GET /api/booking/by-ref/:bookingId called at`,
    new Date().toISOString(),
    { bookingId: req.params.bookingId },
  );

  try {
    const booking = await Booking.findOne({ bookingId: req.params.bookingId });
    if (!booking) {
      return res.status(404).json({ message: "Booking not found" });
    }
    res.json(await withConfirmedAllocation(booking));
  } catch (err) {
    console.error("❌ booking by-ref error:", err);
    res.status(500).json({ message: "Failed to fetch booking by ref" });
  }
});

/* -------------------------------------------------------------------------- */
/*              GET /booking/user/:userId                                     */
/* -------------------------------------------------------------------------- */
router.get("/booking/user/:userId", async (req, res) => {
  console.log(
    `✅ (routes/bookingRoutes.js) GET /api/booking/booking/user/:userId called at`,
    new Date().toISOString(),
    {
      userId: req.params.userId,
    },
  );
  try {
    const bookings = await Booking.find({ userId: req.params.userId }).sort({
      createdAt: -1,
    });
    res.json(bookings);
  } catch (e) {
    console.error("❌ userBookings error:", e);
    res.status(500).json({ error: "Failed to fetch user bookings" });
  }
});

/* -------------------------------------------------------------------------- */
/*              POST /manual-create                                           */
/* -------------------------------------------------------------------------- */
router.post(
  "/manual-create",
  (req, res, next) => {
    console.log(
      `✅ (routes/bookingRoutes.js) POST /api/booking/manual-create called at`,
      new Date().toISOString(),
      {
        user: req.user?.email || "unknown",
        bodyKeys: Object.keys(req.body || {}),
      },
    );
    next();
  },
  verifyToken,
  manualCreateBooking,
);

/* -------------------------------------------------------------------------- */
/*              POST /mark-musician-paid                                      */
/* -------------------------------------------------------------------------- */
router.post(
  "/mark-musician-paid",
  (req, res, next) => {
    console.log(
      `✅ (routes/bookingRoutes.js) POST /api/booking/mark-musician-paid called at`,
      new Date().toISOString(),
      {
        bodyKeys: Object.keys(req.body || {}),
      },
    );
    next();
  },
  markMusicianAsPaid,
);

/* -------------------------------------------------------------------------- */
/*              GET /by-ref/:ref                                              */
/* -------------------------------------------------------------------------- */
router.get(
  "/by-ref/:ref",
  (req, res, next) => {
    console.log(
      `✅ (routes/bookingRoutes.js) GET /api/booking/by-ref/:ref called at`,
      new Date().toISOString(),
      {
        ref: req.params.ref,
      },
    );
    next();
  },
  getBookingByRef,
);

const getBookingDisplayName = (booking) => {
  const firstAct = Array.isArray(booking?.actsSummary)
    ? booking.actsSummary[0]
    : Array.isArray(booking?.items)
      ? booking.items[0]
      : null;

  return (
    firstAct?.tscName ||
    firstAct?.act?.tscName ||
    booking?.act?.tscName ||
    booking?.tscName ||
    firstAct?.actName ||
    firstAct?.name ||
    firstAct?.title ||
    firstAct?.act?.name ||
    booking?.actName ||
    booking?.artistName ||
    booking?.act?.name ||
    "Band"
  );
};

const getBookingEventDate = (booking) => {
  const raw =
    booking?.eventDateISO ||
    booking?.eventDate ||
    booking?.date ||
    booking?.bookingDate ||
    booking?.eventDetails?.date ||
    booking?.answers?.event_date ||
    booking?.eventSheet?.answers?.event_date ||
    "";

  const refMatch = String(booking?.bookingId || booking?.bookingRef || "").match(
    /^(\d{2})(\d{2})(\d{2})-/,
  );
  const refDate = refMatch
    ? new Date(
        Date.UTC(
          2000 + Number(refMatch[1]),
          Number(refMatch[2]) - 1,
          Number(refMatch[3]),
        ),
      )
    : null;

  if (!raw && !refDate) return "Date TBC";

  const date = raw ? new Date(raw) : refDate;
  if (Number.isNaN(date.getTime())) return String(raw);

  return formatOrdinalDate(date, { weekday: true });
};

const getEventSheetUrl = (req, booking) => {
  const ref = booking?.bookingId || String(booking?._id || "");
  return buildEventSheetUrl(ref);
};

const getEmailConfig = () => {
  const host = process.env.SMTP_HOST || "smtp.gmail.com";
  const port = Number(process.env.SMTP_PORT || 465);
  const secure =
    process.env.SMTP_SECURE != null
      ? String(process.env.SMTP_SECURE).toLowerCase() === "true"
      : port === 465;

  const user =
    process.env.SMTP_USER ||
    process.env.EMAIL_USER ||
    process.env.GMAIL_USER ||
    process.env.MAIL_USER ||
    process.env.AGENT_EMAIL;

  const pass =
    process.env.SMTP_PASS ||
    process.env.EMAIL_PASS ||
    process.env.GMAIL_APP_PASSWORD ||
    process.env.GMAIL_PASS ||
    process.env.MAIL_PASS ||
    process.env.AGENT_PASSWORD;

  const fromAddress =
    process.env.SMTP_FROM_EMAIL ||
    process.env.EMAIL_FROM_ADDRESS ||
    process.env.EMAIL_USER ||
    process.env.GMAIL_USER ||
    user;

  const fromName =
    process.env.SMTP_FROM_NAME ||
    process.env.EMAIL_FROM_NAME ||
    "The Supreme Collective";

  const notifyTo =
    process.env.NOTIFY_BAND_EMAIL ||
    process.env.SMTP_FROM_EMAIL ||
    process.env.EMAIL_FROM_ADDRESS ||
    "hello@thesupremecollective.co.uk";

  if (!user || !pass) {
    throw new Error(
      "Missing email SMTP credentials. Set SMTP_USER and SMTP_PASS, or EMAIL_USER and EMAIL_PASS.",
    );
  }

  return { host, port, secure, user, pass, fromAddress, fromName, notifyTo };
};

const createNotifyBandTransporter = () => {
  const { host, port, secure, user, pass } = getEmailConfig();

  return nodemailer.createTransport({
    host,
    port,
    secure,
    auth: { user, pass },
    connectionTimeout: 30000,
    greetingTimeout: 30000,
    socketTimeout: 30000,
  });
};

const confirmedBandRecipients = async (booking) => {
  const board = await BookingBoardItem.findOne({
    $or: [
      { bookingId: booking._id },
      { sourceBookingId: booking._id },
      { bookingRef: booking.bookingId },
    ],
  }).lean();
  const assignments = [
    board?.assignedMusicians,
    board?.bookingMusicians,
    board?.bandLineup,
  ].find((items) => Array.isArray(items) && items.length) || [];
  const confirmed = assignments.filter((member) =>
    ["accepted", "confirmed"].includes(
      String(member?.status || "").trim().toLowerCase(),
    ),
  );
  const ids = confirmed
    .map((member) => member?.musicianId)
    .filter((id) => mongoose.isValidObjectId(String(id || "")));
  const profiles = ids.length
    ? await Musician.find({ _id: { $in: ids } })
        .select("email firstName lastName basicInfo.email basicInfo.firstName basicInfo.lastName")
        .lean()
    : [];
  const profileById = new Map(profiles.map((profile) => [String(profile._id), profile]));
  const seen = new Set();
  return confirmed.flatMap((member) => {
    const profile = profileById.get(String(member?.musicianId || ""));
    const email = String(
      member?.email || profile?.email || profile?.basicInfo?.email || "",
    ).trim().toLowerCase();
    if (!email || seen.has(email)) return [];
    seen.add(email);
    const name = String(
      member?.name ||
        [member?.firstName, member?.lastName].filter(Boolean).join(" ") ||
        [profile?.firstName || profile?.basicInfo?.firstName, profile?.lastName || profile?.basicInfo?.lastName]
          .filter(Boolean)
          .join(" ") ||
        email,
    ).trim();
    return [{ email, name, role: member?.role || member?.instrument || "Band member" }];
  });
};

/* -------------------------------------------------------------------------- */
/*              POST /notify-band                                             */
/* -------------------------------------------------------------------------- */

const humaniseEventSheetKey = (key = "") =>
  String(key || "")
    .replace(/_/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b\w/g, (char) => char.toUpperCase());

const normalisePdfValue = (value) => {
  if (value == null || value === "") return "";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return String(value);

  if (Array.isArray(value)) {
    return value
      .map((item) => normalisePdfValue(item))
      .filter(Boolean)
      .join("\n");
  }

  if (typeof value === "object") {
    return Object.entries(value)
      .filter(([, v]) => v != null && v !== "")
      .map(([k, v]) => `${humaniseEventSheetKey(k)}: ${normalisePdfValue(v)}`)
      .filter(Boolean)
      .join("\n");
  }

  return String(value).trim();
};

const getEventSheetAnswers = (booking) => booking?.eventSheet?.answers || {};

const pickAnswer = (answers, keys = []) => {
  for (const key of keys) {
    const value = answers?.[key];
    const formatted = normalisePdfValue(value);
    if (formatted) return formatted;
  }
  return "";
};

const pickBookingValue = (booking, keys = []) => {
  for (const key of keys) {
    const value = key.split(".").reduce((obj, part) => obj?.[part], booking);
    const formatted = normalisePdfValue(value);
    if (formatted) return formatted;
  }
  return "";
};

const capitalisePdfNamePart = (value = "") => {
  const clean = normalisePdfValue(value);
  return clean ? `${clean.charAt(0).toUpperCase()}${clean.slice(1)}` : "";
};

const getBookerNamesForPdf = (answers, booking) => {
  const booker = [
    pickAnswer(answers, ["booker_first", "bookerFirst"]),
    pickAnswer(answers, ["booker_last", "bookerLast"]),
  ]
    .map(capitalisePdfNamePart)
    .filter(Boolean)
    .join(" ")
    .trim();
  if (booker) return booker;

  const addressBooker = [
    pickBookingValue(booking, ["userAddress.firstName"]),
    pickBookingValue(booking, ["userAddress.lastName"]),
  ]
    .map(capitalisePdfNamePart)
    .filter(Boolean)
    .join(" ")
    .trim();
  if (addressBooker) return addressBooker;

  return pickBookingValue(booking, [
    "clientFirstNames",
    "clientName",
    "bookerName",
    "customerName",
    "name",
  ]);
};

const getCoupleNamesForPdf = (answers, booking) => {
  const introducedAs = pickAnswer(answers, ["introduced_as", "introducedAs"]);
  if (introducedAs) return introducedAs;

  const partner1 = [
    pickAnswer(answers, ["partner1_first", "partner1First"]),
    pickAnswer(answers, ["partner1_last", "partner1Last"]),
  ]
    .filter(Boolean)
    .join(" ")
    .trim();

  const partner2 = [
    pickAnswer(answers, ["partner2_first", "partner2First"]),
    pickAnswer(answers, ["partner2_last", "partner2Last"]),
  ]
    .filter(Boolean)
    .join(" ")
    .trim();

  if (partner1 && partner2) return `${partner1} & ${partner2}`;
  if (partner1 || partner2) return partner1 || partner2;

  return getBookerNamesForPdf(answers, booking) || "Client";
};

const getEventTitleForPdf = ({ answers, booking, eventType, bookerNames }) => {
  if (/wedding/i.test(eventType)) {
    return `${getCoupleNamesForPdf(answers, booking)}'s ${eventType}`;
  }
  return [eventType, bookerNames].filter(Boolean).join(" - ") || "Event Sheet";
};

const getVenueForPdf = (answers, booking) =>
  pickAnswer(answers, [
    "venue",
    "venue_address",
    "venueAddress",
    "location",
    "event_location",
  ]) ||
  pickBookingValue(booking, [
    "venue",
    "venueAddress",
    "address",
    "eventDetails.venue",
    "eventDetails.location",
  ]) ||
  "TBC";

const getEventDateForPdf = (answers, booking) => {
  const raw =
    pickAnswer(answers, ["event_date", "eventDate", "date"]) ||
    pickBookingValue(booking, [
      "eventDateISO",
      "eventDate",
      "date",
      "bookingDate",
      "eventDetails.date",
    ]);

  const refMatch = String(booking?.bookingRef || booking?.bookingId || "").match(/^(\d{2})(\d{2})(\d{2})-/);
  const fallback = refMatch
    ? new Date(2000 + Number(refMatch[1]), Number(refMatch[2]) - 1, Number(refMatch[3]))
    : null;
  if (!raw && !fallback) return "TBC";

  const date = raw ? new Date(raw) : fallback;
  if (Number.isNaN(date.getTime())) return raw;

  return formatOrdinalDate(date, { weekday: true });
};

const getScheduleRowsForPdf = (answers, booking = {}) => {
  const rows = [];

  const tableRows = Array.isArray(answers?.schedule_table_rows)
    ? answers.schedule_table_rows
    : Array.isArray(answers?.scheduleTableRows)
      ? answers.scheduleTableRows
      : [];

  const simpleRows = Array.isArray(answers?.schedule_simple_rows)
    ? answers.schedule_simple_rows
    : Array.isArray(answers?.scheduleSimpleRows)
      ? answers.scheduleSimpleRows
      : [];

  const addRow = (activity, time, notes = "") => {
    const cleanActivity = normalisePdfValue(activity);
    const cleanTime = normalisePdfValue(time);
    const cleanNotes = normalisePdfValue(notes);

    if (cleanActivity || cleanTime || cleanNotes) {
      rows.push({
        activity: cleanActivity || "Schedule item",
        time: cleanTime || "TBC",
        notes: cleanNotes,
      });
    }
  };

  // The editable schedule table is the current source of truth. Older event
  // sheets used the fixed `schedule_simple_*` fields, so only fall back to
  // those when no populated table rows exist.
  tableRows.forEach((row) =>
    addRow(row?.activity || row?.label || row?.title, row?.time || row?.value, row?.notes),
  );
  if (rows.length) return rows;

  const fixedRows = [
    ["Band arrival / load-in", answers?.schedule_simple_arrival || answers?.scheduleSimpleArrival || booking?.arrivalTime || booking?.performanceTimes?.arrivalTime, answers?.schedule_simple_arrival_notes],
    ["Setup", answers?.schedule_simple_setup || answers?.scheduleSimpleSetup || booking?.setupTime || booking?.performanceTimes?.setupTime, answers?.schedule_simple_setup_notes],
    ["Soundcheck", answers?.schedule_simple_soundcheck || answers?.scheduleSimpleSoundcheck, answers?.schedule_simple_soundcheck_notes],
    ["Start time", answers?.schedule_simple_start || answers?.scheduleSimpleStart || booking?.performanceTimes?.startTime, answers?.schedule_simple_start_notes],
    ["Live set 1", answers?.schedule_simple_set1 || answers?.scheduleSimpleSet1, answers?.schedule_simple_set1_notes],
    ["Intermission", answers?.schedule_simple_between1 || answers?.scheduleSimpleBetween1, answers?.schedule_simple_between1_notes],
    ["Live set 2", answers?.schedule_simple_set2 || answers?.scheduleSimpleSet2, answers?.schedule_simple_set2_notes],
    ["Band finish", answers?.schedule_simple_finish_time || answers?.scheduleSimpleFinishTime || answers?.schedule_time_finish || answers?.scheduleTimeFinish || booking?.finishTime || booking?.performanceTimes?.finishTime, answers?.schedule_simple_finish_notes],
  ];

  const addCustomRowsForSlot = (slot) => simpleRows
    .filter((row) => Number(row?.slot) === slot)
    .forEach((row) => {
    const rawLabel = row?.label || row?.activity || row?.title;
    const label =
      String(rawLabel || "")
        .trim()
        .toLowerCase() === "pa provision for external dj"
        ? "PA provision finish"
        : rawLabel;

    const time = row?.time || row?.value;
    const notes = row?.notes;

    addRow(label, time, notes);
  });

  fixedRows.forEach((fixed, slot) => {
    addCustomRowsForSlot(slot);
    addRow(...fixed);
  });
  addCustomRowsForSlot(8);

  return rows;
};

const splitLongText = (text = "") =>
  String(text || "")
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean);

const noInfo = "No information provided.";

const valueOrFallback = (value, fallback = noInfo) => {
  const formatted = normalisePdfValue(value);
  return formatted || fallback;
};

const yesNoNone = (value) => {
  const formatted = normalisePdfValue(value);
  if (!formatted) return noInfo;
  return formatted.toLowerCase() === "no" ? "None" : formatted;
};

const getFirstActSummary = (booking) => {
  if (Array.isArray(booking?.actsSummary) && booking.actsSummary[0])
    return booking.actsSummary[0];
  if (Array.isArray(booking?.items) && booking.items[0])
    return booking.items[0];
  return null;
};

const normalisePdfRole = (value = "") =>
  String(value || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");

const getExplicitLineupRolesForPdf = (booking) => {
  const firstAct = getFirstActSummary(booking) || {};
  const explicit = Array.isArray(booking?.lineupComposition) && booking.lineupComposition.length
    ? booking.lineupComposition
    : Array.isArray(firstAct?.lineupComposition)
      ? firstAct.lineupComposition
      : [];
  return explicit.map((role) => String(role || "").trim()).filter(Boolean);
};

const getWantedLineupRolesForPdf = (booking) => {
  const explicit = effectiveLineupRoles(booking, getExplicitLineupRolesForPdf(booking));
  if (explicit.length) return explicit.map(normalisePdfRole).filter(Boolean);

  const allocated = [
    booking?.plannedMusicians,
    booking?.assignedMusicians,
    booking?.bookingMusicians,
    booking?.bandLineup,
  ].find((members) => Array.isArray(members) && members.length) || [];
  return allocated
    .map((member) => member?.role || member?.instrument || member?.position)
    .map(normalisePdfRole)
    .filter(Boolean);
};

const resolveActLineupForPdf = (booking, act) => {
  const firstAct = getFirstActSummary(booking) || {};
  const wantedId = String(firstAct.lineupId || booking?.lineupId || "");
  const wantedLabel = String(
    firstAct.lineupLabel ||
    firstAct.lineup?.actSize ||
    booking?.lineupSelected ||
    booking?.lineupLabel ||
    "",
  ).trim().toLowerCase();
  const lineups = act?.lineups || [];
  const wantedCount = Number.parseInt(wantedLabel.match(/(\d+)\s*[- ]?\s*piece/i)?.[1], 10);
  const byId = lineups.find((lineup) =>
    [lineup?._id, lineup?.lineupId, lineup?.id].some((id) => String(id || "") === wantedId),
  );
  const byIdCount = Number.parseInt(String(byId?.actSize || "").match(/\d+/)?.[0], 10);
  if (byId && (!Number.isFinite(wantedCount) || byIdCount === wantedCount)) return byId;

  const exactLabel = lineups.find((lineup) =>
    wantedLabel && String(lineup?.actSize || "").trim().toLowerCase() === wantedLabel,
  );
  if (exactLabel) return exactLabel;

  if (Number.isFinite(wantedCount)) {
    const sameSize = lineups.filter(
      (lineup) => Number.parseInt(String(lineup?.actSize || "").match(/\d+/)?.[0], 10) === wantedCount,
    );
    if (sameSize.length === 1) return sameSize[0];
    if (sameSize.length > 1) {
      const wantedRoles = getWantedLineupRolesForPdf(booking);
      if (wantedRoles.length) {
        return sameSize
          .map((lineup) => {
            const roles = (lineup?.bandMembers || [])
              .map((member) => normalisePdfRole(member?.instrument || member?.role))
              .filter(Boolean);
            const unmatched = [...roles];
            const score = wantedRoles.reduce((total, role) => {
              const index = unmatched.indexOf(role);
              if (index < 0) return total;
              unmatched.splice(index, 1);
              return total + 1;
            }, 0);
            return { lineup, score };
          })
          .sort((a, b) => b.score - a.score)[0]?.lineup;
      }
      return sameSize[0];
    }
  }

  return firstAct.lineup || null;
};

const getLineupLabelForPdf = (booking, act) => {
  const firstAct = getFirstActSummary(booking);
  const lineup = resolveActLineupForPdf(booking, act);

  const explicit = (
    firstAct?.lineupLabel ||
    firstAct?.lineupName ||
    lineup?.actSize ||
    firstAct?.lineup?.actSize ||
    firstAct?.lineup?.lineupLabel ||
    firstAct?.actSize ||
    booking?.lineupLabel ||
    booking?.lineupName ||
    lineupDisplayLabel(booking) ||
    booking?.lineup?.actSize ||
    ""
  );
  if (explicit) return explicit;
  const count = getLineupMembersForPdf(booking, act).filter(
    (member) => !isNonPerformerForPdf(member),
  ).length;
  return count ? `${count}-piece lineup` : noInfo;
};

const getLineupMembersForPdf = (booking, act) => {
  const firstAct = getFirstActSummary(booking) || {};
  const lineup = resolveActLineupForPdf(booking, act);
  const configured = lineup?.bandMembers || firstAct.bandMembers || firstAct.lineup?.bandMembers || [];
  const baseRoles = getExplicitLineupRolesForPdf(booking);
  const explicitRoles = baseRoles.length ? effectiveLineupRoles(booking, baseRoles)
    : bookingExtras(booking).some(extra => extra.addsMusician === true)
      ? effectiveLineupRoles(booking, configured.filter(member => !isNonPerformerForPdf(member)).map(member => member.instrument || member.role)) : [];
  if (explicitRoles.length) {
    const unmatched = configured
      .filter((member) => !isNonPerformerForPdf(member))
      .map((member) => ({ ...member }));
    const overriddenPerformers = explicitRoles.map((role) => {
      const matchIndex = unmatched.findIndex(
        (member) => normalisePdfRole(member?.instrument || member?.role) === normalisePdfRole(role),
      );
      const matched = matchIndex >= 0 ? unmatched.splice(matchIndex, 1)[0] : {};
      return { ...matched, instrument: role };
    });
    const nonPerformers = configured.filter((member) => isNonPerformerForPdf(member));
    return [...overriddenPerformers, ...nonPerformers];
  }
  if (configured.length) return configured;
  const allocated = [
    booking?.plannedMusicians,
    booking?.assignedMusicians,
    booking?.bookingMusicians,
    booking?.bandLineup,
  ].find((members) => Array.isArray(members) && members.length) || [];
  return allocated.map((member) => ({
    ...member,
    instrument: member?.instrument || member?.role || member?.position || "Band member",
  }));
};

const getDietaryRequirementsForPdf = (booking) => {
  const members = [
    booking?.assignedMusicians,
    booking?.bookingMusicians,
    booking?.bandLineup,
  ].find((items) => Array.isArray(items) && items.length) || [];
  const confirmed = members.filter((member) =>
    ["accepted", "confirmed"].includes(
      String(member?.status || "").trim().toLowerCase(),
    ),
  );
  if (!confirmed.length) return noInfo;
  return confirmed
    .map((member) => {
      const name =
        member?.name ||
        [member?.firstName, member?.lastName].filter(Boolean).join(" ") ||
        member?.role ||
        "Band member";
      const requirement = String(member?.dietaryRequirements || "").trim() || "TBC";
      return `${name} — ${requirement}`;
    })
    .join("\n");
};

const isNonPerformerForPdf = (member = {}) =>
  member.isNonPerformer === true ||
  /manager|management/i.test(`${member.instrument || ""} ${(member.additionalRoles || []).map((role) => role?.role || role?.title).join(" ")}`);

const getLineupDescriptionForPdf = (booking, act) =>
  getLineupMembersForPdf(booking, act)
    .filter((member) => !isNonPerformerForPdf(member))
    .map((member) => {
      const roles = (member.additionalRoles || [])
        .filter((role) => role?.isEssential && !/sound engineer/i.test(role?.role || ""))
        .map((role) => role?.role || role?.title)
        .filter(Boolean);
      return [member.instrument, ...roles].filter(Boolean).join(" / ");
    })
    .filter(Boolean)
    .join("; ");

const getPromoLinksForPdf = (booking, act) => {
  const firstAct = getFirstActSummary(booking);

  const candidates = [
    firstAct?.videos,
    firstAct?.videoUrls,
    firstAct?.promoVideos,
    firstAct?.act?.videos,
    firstAct?.act?.videoUrls,
    firstAct?.act?.promoVideos,
    booking?.act?.videos,
    booking?.act?.videoUrls,
    booking?.act?.promoVideos,
    act?.tscVideos,
    act?.videos,
  ];

  const urls = [];

  candidates.forEach((candidate) => {
    if (!candidate) return;
    const items = Array.isArray(candidate) ? candidate : [candidate];

    items.forEach((item) => {
      const url =
        typeof item === "string"
          ? item
          : item?.url || item?.link || item?.videoUrl;

      if (url && !urls.includes(url)) urls.push(url);
    });
  });

  return urls.join("\n");
};

const getChangingRoomForPdf = (answers) => {
  const value = pickAnswer(answers, ["changing_room", "changingRoom"]);
  const formatted = normalisePdfValue(value);

  if (!formatted) return noInfo;

  if (formatted.toLowerCase() === "no") return "Not provided";
  const notes = pickAnswer(answers, ["changing_room_notes", "changingRoomNotes"]);
  return notes ? `Provided - ${notes}` : "Provided";
};

const getBookerPhoneForPdf = (answers, booking) =>
  pickAnswer(answers, [
    "booker_phone",
    "bookerPhone",
    "phone",
    "client_phone",
    "clientPhone",
  ]) ||
  pickBookingValue(booking, [
    "userAddress.phone",
    "phone",
    "clientPhone",
    "customerPhone",
  ]);

const getBookerEmailForPdf = (answers, booking) =>
  pickAnswer(answers, [
    "booker_email",
    "bookerEmail",
    "email",
    "client_email",
    "clientEmail",
  ]) ||
  pickBookingValue(booking, [
    "userAddress.email",
    "userEmail",
    "email",
    "clientEmail",
    "customerEmail",
  ]);

const getActImageUrlsForPdf = (booking, act) => {
  const firstAct = getFirstActSummary(booking);
  const urlOf = (image) => typeof image === "string" ? image : image?.url || image?.secure_url || "";
  const gallery = Array.isArray(act?.images) ? act.images : [];
  const candidates = [gallery[0], firstAct?.image, gallery[1], ...(act?.profileImage || []), ...(act?.coverImage || [])];
  return [...new Set(candidates.map(urlOf).filter(Boolean))].slice(0, 3);
};

const getHotMealsRequiredForPdf = (answers, booking, act) => {
  const firstAct = getFirstActSummary(booking);
  const lineup = resolveActLineupForPdf(booking, act);
  const candidates = [
    lineup?.hotMeal,
    firstAct?.lineup?.hotMeal,
    firstAct?.hotMeal,
    booking?.lineup?.hotMeal,
    booking?.hotMeal,
  ];

  for (const value of candidates) {
    const formatted = normalisePdfValue(value);
    if (formatted) return formatted;
  }

  const explicit = pickAnswer(answers, [
    "hot_meals_required",
    "hotMealsRequired",
  ]);
  if (explicit) return explicit;

  const performerCount = getLineupMembersForPdf(booking, act).filter(
    (member) =>
      !isNonPerformerForPdf(member) &&
      Boolean(normalisePdfValue(member?.instrument || member?.role)),
  ).length;
  const count = performerCount || Number(String(firstAct?.lineupLabel || "").match(/\d+/)?.[0]) || 1;
  return `${count} hot meal${count === 1 ? "" : "s"} and refreshments required`;
};

const getParkingRequiredForPdf = (answers, booking, act) => {
  const firstAct = getFirstActSummary(booking);
  const lineup = resolveActLineupForPdf(booking, act);
  const candidates = [
    lineup?.parking,
    firstAct?.lineup?.parking,
    firstAct?.parking,
    booking?.lineup?.parking,
    booking?.parking,
  ];
  for (const value of candidates) {
    const formatted = normalisePdfValue(value);
    if (formatted) return formatted;
  }

  const explicit = pickAnswer(answers, ["parking_num_cars", "parkingNumCars"]);
  if (explicit) return explicit;

  const performerCount = getLineupMembersForPdf(booking, act).filter(
    (member) =>
      !isNonPerformerForPdf(member) &&
      Boolean(normalisePdfValue(member?.instrument || member?.role)),
  ).length;
  const labelCount = Number.parseInt(
    String(getLineupLabelForPdf(booking, act) || "").match(/\d+/)?.[0],
    10,
  );
  const count = performerCount || (Number.isFinite(labelCount) ? labelCount : null);
  return count == null ? "" : String(count);
};

const getPaidParkingSummaryForPdf = (answers, totalCarsRequired = "") => {
  const totalCarsRaw = totalCarsRequired || pickAnswer(answers, [
    "parking_num_cars",
    "parkingNumCars",
  ]);
  const onsiteSpacesRaw = pickAnswer(answers, [
    "parking_spaces_on_site",
    "parkingSpacesOnSite",
  ]);
  const costPerCarRaw = pickAnswer(answers, [
    "parking_cost_per_car",
    "parkingCostPerCar",
  ]);

  const totalCars = Number.parseInt(totalCarsRaw, 10);
  const onsiteSpaces = Number.parseInt(onsiteSpacesRaw, 10);
  if (!Number.isFinite(onsiteSpaces)) return noInfo;
  const paidSpaces = Number.isFinite(totalCars)
    ? Math.max(
        totalCars - (Number.isFinite(onsiteSpaces) ? onsiteSpaces : 0),
        0,
      )
    : null;

  if (paidSpaces == null) return noInfo;

  const costText = costPerCarRaw ? ` at £${costPerCarRaw} per car` : "";
  return `${paidSpaces} paid parking space${paidSpaces === 1 ? "" : "s"}${costText}`;
};

const fetchImageBufferForPdf = async (url) => {
  if (!url || typeof fetch !== "function") return null;
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    const arrayBuffer = await response.arrayBuffer();
    return Buffer.from(arrayBuffer);
  } catch (error) {
    console.warn("⚠️ Could not fetch event sheet image for PDF", {
      url,
      message: error?.message,
    });
    return null;
  }
};

const getVenueDocumentsForPdf = (answers = {}) => {
  const documents = Array.isArray(answers.sound_limits_documents)
    ? answers.sound_limits_documents
    : [];
  const legacyDocument = answers.sound_limits_doc_url
    ? [{
        name: answers.sound_limits_doc_name || "Venue document",
        url: answers.sound_limits_doc_url,
        type: answers.sound_limits_doc_type || "",
        purpose: answers.sound_limits_doc_needs_signing
          ? "signing"
          : "information",
      }]
    : [];

  return [
    ...documents,
    ...legacyDocument,
    // These photos live beside their links in the main sheet; don't duplicate them here.
    ...getSectionAttachments(answers)
      .filter(document => !isSectionAttachmentImage(document))
      .map(document => ({ ...document, name: `${document.section}: ${document.name}` })),
  ]
    .filter((document) => document?.url)
    .filter(
      (document, index, all) =>
        all.findIndex((candidate) => candidate.url === document.url) === index,
    );
};

const fitInside = (width, height, maxWidth, maxHeight) => {
  const scale = Math.min(maxWidth / width, maxHeight / height, 1);
  return { width: width * scale, height: height * scale };
};

const appendVenueDocumentAppendix = async (basePdfBuffer, answers = {}) => {
  const documents = getVenueDocumentsForPdf(answers);
  if (!documents.length || typeof fetch !== "function") return basePdfBuffer;

  const output = await PDFLibDocument.load(basePdfBuffer);
  const regularFont = await output.embedFont(StandardFonts.Helvetica);
  const boldFont = await output.embedFont(StandardFonts.HelveticaBold);

  for (const [index, document] of documents.entries()) {
    try {
      const response = await fetch(document.url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      const contentType = String(
        response.headers.get("content-type") || document.type || "",
      ).toLowerCase();
      const isPdf = contentType.includes("pdf") || /\.pdf(?:$|\?)/i.test(document.url);
      const isPng = contentType.includes("png") || /\.png(?:$|\?)/i.test(document.url);
      const isJpeg =
        contentType.includes("jpeg") ||
        contentType.includes("jpg") ||
        /\.jpe?g(?:$|\?)/i.test(document.url);

      if (isPdf) {
        const appendixPage = output.addPage([595.28, 841.89]);
        appendixPage.drawText(
          `Appendix ${index + 1}: ${document.name || "Venue document"}`,
          {
            x: 48,
            y: 775,
            size: 17,
            font: boldFont,
            color: rgb(0.07, 0.09, 0.14),
          },
        );
        appendixPage.drawText(
          document.purpose === "signing"
            ? "Venue document supplied for signing"
            : "Venue document supplied for information",
          {
            x: 48,
            y: 742,
            size: 10,
            font: regularFont,
            color: rgb(0.29, 0.33, 0.39),
          },
        );
        const attachment = await PDFLibDocument.load(bytes);
        const pages = await output.copyPages(
          attachment,
          attachment.getPageIndices(),
        );
        pages.forEach((page) => output.addPage(page));
        continue;
      }

      if (isPng || isJpeg) {
        const image = isPng
          ? await output.embedPng(bytes)
          : await output.embedJpg(bytes);
        const page = output.addPage([595.28, 841.89]);
        const fitted = fitInside(image.width, image.height, 515.28, 735);
        page.drawText(`Appendix ${index + 1}: ${document.name || "Venue document"}`, {
          x: 40,
          y: 800,
          size: 13,
          font: boldFont,
          color: rgb(0.07, 0.09, 0.14),
        });
        page.drawImage(image, {
          x: (page.getWidth() - fitted.width) / 2,
          y: 35 + (735 - fitted.height) / 2,
          width: fitted.width,
          height: fitted.height,
        });
        continue;
      }

      const page = output.addPage([595.28, 841.89]);
      page.drawText(`Appendix ${index + 1}: ${document.name || "Venue document"}`, {
        x: 48,
        y: 780,
        size: 16,
        font: boldFont,
        color: rgb(0.07, 0.09, 0.14),
      });
      page.drawText(
        "This document was uploaded with the event sheet. Its file format cannot be embedded in this PDF; use the link below to open the original.",
        {
          x: 48,
          y: 735,
          size: 10,
          font: regularFont,
          maxWidth: 499,
          lineHeight: 15,
          color: rgb(0.29, 0.33, 0.39),
        },
      );
      page.drawText(String(document.url), {
        x: 48,
        y: 675,
        size: 9,
        font: regularFont,
        maxWidth: 499,
        lineHeight: 13,
        color: rgb(1, 0.4, 0.4),
      });
    } catch (error) {
      console.warn("Could not append venue document to event sheet PDF", {
        url: document.url,
        message: error?.message,
      });
    }
  }

  return Buffer.from(await output.save());
};

export const buildEventSheetPdfBuffer = async (booking, act = null, { audience = 'client' } = {}) => {
  const doc = new PDFDocument({ margin: 42, size: "A4" });
  const chunks = [];

  doc.on("data", (chunk) => chunks.push(chunk));

  const done = new Promise((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  const answers = getEventSheetAnswers(booking);
  const bandName = getBookingDisplayName(booking);
  const eventType =
    pickBookingValue(booking, ["eventType", "bookingDetails.eventType", "type", "eventDetails.type"]) ||
    pickAnswer(answers, ["event_type", "eventType"]) || "";
  const asksForEventPurpose = !/wedding|birthday/i.test(String(eventType));
  const bookerNames = getBookerNamesForPdf(answers, booking) || "Client";
  const coupleNames = getCoupleNamesForPdf(answers, booking);
  const eventTitle = getEventTitleForPdf({
    answers,
    booking,
    eventType,
    bookerNames,
  });
  const eventDate = getEventDateForPdf(answers, booking);
  const venue = getVenueForPdf(answers, booking);
  const ref = booking?.bookingId || String(booking?._id || "");
  const lineupLabel = getLineupLabelForPdf(booking, act);
  const lineupDescription = getLineupDescriptionForPdf(booking, act);
  const bookerPhone = getBookerPhoneForPdf(answers, booking);
  const actImageUrls = getActImageUrlsForPdf(booking, act);
  const [actImages, attachmentPreviews] = await Promise.all([
    Promise.all(actImageUrls.map(fetchImageBufferForPdf)),
    loadEventSheetAttachmentPreviews(answers),
  ]);
  const actImageBuffers = actImages.filter(Boolean);

  const pageWidth = doc.page.width;
  const left = doc.page.margins.left;
  const contentWidth =
    pageWidth - doc.page.margins.left - doc.page.margins.right;
  const coral = "#ff6667";
  const dark = "#111827";
  const grey = "#4b5563";
  const pale = "#f6f7f9";
  const border = "#d1d5db";

  const ensureSpace = (height = 80) => {
    if (doc.y + height > doc.page.height - doc.page.margins.bottom) {
      doc.addPage();
    }
  };

  const sectionTitle = (title, expectedHeight = 150) => {
    ensureSpace(expectedHeight);
    doc.moveDown(0.7);
    doc
      .font("Helvetica-Bold")
      .fontSize(14)
      .fillColor(dark)
      .text(String(title).toUpperCase(), left, doc.y);
    doc
      .moveTo(left, doc.y + 4)
      .lineTo(left + contentWidth, doc.y + 4)
      .strokeColor(coral)
      .lineWidth(1)
      .stroke();
    doc.moveDown(0.8);
  };

  const labelValue = (label, value, options = {}) => {
    const formatted = options.allowBlank
      ? valueOrFallback(value)
      : normalisePdfValue(value);
    if (!formatted && !options.showFallback) return;

    ensureSpace(options.large ? 95 : 45);
    doc
      .font("Helvetica-Bold")
      .fontSize(9)
      .fillColor(grey)
      .text(String(label).toUpperCase(), left, doc.y);
    doc.moveDown(0.15);
    doc
      .font("Helvetica")
      .fontSize(11)
      .fillColor(dark)
      .text(formatted || noInfo, left, doc.y, {
        width: contentWidth,
        lineGap: 2,
      });
    doc.moveDown(0.55);
  };

  const boxedNote = (title, value, options = {}) => {
    const formatted = options.allowBlank
      ? valueOrFallback(value)
      : normalisePdfValue(value);
    if (!formatted && !options.showFallback) return;

    const text = formatted || noInfo;
    ensureSpace(90);
    const startY = doc.y;
    const estimatedHeight = Math.max(
      48,
      doc.heightOfString(text, { width: contentWidth - 24 }) + 34,
    );
    doc
      .roundedRect(left, startY, contentWidth, estimatedHeight, 6)
      .fillAndStroke(pale, border);
    doc
      .fillColor(dark)
      .font("Helvetica-Bold")
      .fontSize(10)
      .text(title, left + 12, startY + 10, {
        width: contentWidth - 24,
      });
    doc
      .font("Helvetica")
      .fontSize(10)
      .text(text, left + 12, doc.y + 4, {
        width: contentWidth - 24,
        lineGap: 2,
      });
    doc.y = startY + estimatedHeight + 10;
  };

  const drawTable = (headers, rows, widths) => {
    if (!rows.length) return;

    ensureSpace(80);
    const rowHeight = 24;
    const headerY = doc.y;
    let x = left;

    doc.rect(left, headerY, contentWidth, rowHeight).fill("#111827");
    headers.forEach((header, index) => {
      doc
        .font("Helvetica-Bold")
        .fontSize(9)
        .fillColor("#ffffff")
        .text(header, x + 6, headerY + 7, {
          width: widths[index] - 12,
        });
      x += widths[index];
    });
    doc.y = headerY + rowHeight;

    rows.forEach((row, rowIndex) => {
      const values = Array.isArray(row) ? row : Object.values(row);
      const heights = values.map(
        (value, index) =>
          doc.heightOfString(normalisePdfValue(value) || " ", {
            width: widths[index] - 12,
          }) + 14,
      );
      const height = Math.max(24, ...heights);
      ensureSpace(height + 12);

      const y = doc.y;
      doc
        .rect(left, y, contentWidth, height)
        .fill(rowIndex % 2 === 0 ? "#ffffff" : pale);
      doc
        .rect(left, y, contentWidth, height)
        .strokeColor(border)
        .lineWidth(0.5)
        .stroke();

      x = left;
      values.forEach((value, index) => {
        doc
          .font("Helvetica")
          .fontSize(9)
          .fillColor(dark)
          .text(normalisePdfValue(value) || "—", x + 6, y + 7, {
            width: widths[index] - 12,
            lineGap: 1,
          });
        x += widths[index];
      });
      doc.y = y + height;
    });
    doc.moveDown(0.7);
  };

  // Header
  doc
    .font("Helvetica-Bold")
    .fontSize(22)
    .fillColor(dark)
    .text(eventTitle, {
      align: "center",
    });
  doc.moveDown(0.35);
  doc
    .font("Helvetica-Bold")
    .fontSize(12)
    .fillColor(coral)
    .text(bandName, { align: "center" });
  doc.moveDown(0.8);

  if (booking?.eventSheet?.submitted !== true) {
    boxedNote(
      "Event sheet still being completed",
      "The client has not completed the event sheet yet. This PDF will update as they add information, so please check back later for more details. You will be emailed when the client submits the completed event sheet.",
      { showFallback: true },
    );
  } else {
    doc.moveDown(0.3);
  }

  if (actImageBuffers.length) {
    try {
      ensureSpace(150);
      const gap = 8;
      const imageWidth = (contentWidth - gap * (actImageBuffers.length - 1)) / actImageBuffers.length;
      const imageY = doc.y;
      actImageBuffers.forEach((buffer, index) => doc.image(buffer, left + index * (imageWidth + gap), imageY, { fit: [imageWidth, 135], align: "center", valign: "center" }));
      doc.y += 150;
    } catch (error) {
      console.warn("⚠️ Could not add event sheet image to PDF", {
        message: error?.message,
      });
    }
  }

  // At-a-glance summary
  const summaryItems = [
    ["Date", eventDate],
    ["Act", bandName],
    ["Lineup", lineupLabel],
    ["Bookers", bookerNames],
    ["Phone", bookerPhone || noInfo],
    ["Booking ref", ref],
  ];
  const col = contentWidth / 3;
  const summaryRowHeights = [0, 0];
  summaryItems.forEach(([, value], index) => {
    const row = Math.floor(index / 3);
    doc.font("Helvetica-Bold").fontSize(11);
    const valueHeight = doc.heightOfString(value || noInfo, {
      width: col - 24,
      lineGap: 1,
    });
    summaryRowHeights[row] = Math.max(summaryRowHeights[row], valueHeight + 34, 46);
  });
  const summaryBoxHeight = 14 + summaryRowHeights[0] + summaryRowHeights[1] + 10;
  const summaryTop = doc.y;
  doc
    .roundedRect(left, summaryTop, contentWidth, summaryBoxHeight, 8)
    .fillAndStroke(pale, border);
  const summaryY = summaryTop + 14;
  summaryItems.forEach(([label, value], index) => {
    const row = Math.floor(index / 3);
    const column = index % 3;
    const x = left + col * column + 12;
    const y = summaryY + (row === 0 ? 0 : summaryRowHeights[0]);
    doc
      .font("Helvetica-Bold")
      .fontSize(8)
      .fillColor(grey)
      .text(label.toUpperCase(), x, y, { width: col - 24 });
    doc
      .font("Helvetica-Bold")
      .fontSize(11)
      .fillColor(dark)
      .text(value || noInfo, x, y + 15, {
        width: col - 24,
        lineGap: 1,
      });
  });
  doc.y = summaryTop + summaryBoxHeight + 18;

  if (audience === 'musician') {
    sectionTitle('Your payment', 225);
    for (const paragraph of musicianPaymentParagraphs(booking)) {
      doc.font('Helvetica').fontSize(10).fillColor(dark);
      const height = doc.heightOfString(paragraph, { width: contentWidth, lineGap: 3 });
      ensureSpace(height + 12);
      doc.text(paragraph, left, doc.y, { width: contentWidth, lineGap: 3 });
      doc.moveDown(0.65);
    }
  }

  const cancellation = musicianCancellationNotice(booking);
  if (cancellation) {
    sectionTitle("Cancellation terms for musicians", 230);
    labelValue("Client cancellation", cancellation.summary);
    labelValue("Your cancellation payment", cancellation.paymentText);
    labelValue("If these terms do not work for you", cancellation.withdrawalText);
    ensureSpace(45);
    doc.font("Helvetica-Bold").fontSize(11).fillColor("#1649be")
      .text("Open Your Gigs to review or withdraw from this gig", left, doc.y, {
        link: cancellation.withdrawalUrl, underline: true, width: contentWidth,
      });
    doc.moveDown(0.6);
  }

  sectionTitle("Event overview");
  labelValue("Event type", eventType, { showFallback: true });
  if (asksForEventPurpose) {
    labelValue(
      "Event / occasion",
      pickAnswer(answers, ["event_purpose", "eventPurpose"]),
      { showFallback: true },
    );
  }
  labelValue("Band name", bandName, { showFallback: true });
  const lineupOverview = /\([^)]*\)/.test(String(lineupLabel || ""))
    ? lineupLabel
    : [lineupLabel, lineupDescription].filter(Boolean).join(" - ");
  labelValue("Lineup", lineupOverview, { showFallback: true });
  labelValue("Bookers", bookerNames, { showFallback: true });
  labelValue("Booker phone", bookerPhone, { showFallback: true });
  labelValue("Venue address", venue, { showFallback: true });
  labelValue("Venue pin", pickAnswer(answers, ["venue_pin", "venuePin"]), {
    showFallback: true,
  });
  labelValue("Load-in pin", pickAnswer(answers, ["load_in_pin", "loadInPin"]), {
    showFallback: true,
  });
  labelValue(
    "Performance room / area",
    [
      pickAnswer(answers, ["performance_room", "performanceRoom"]),
      pickAnswer(answers, ["performance_area", "performanceArea"]),
    ]
      .filter(Boolean)
      .join(" - "),
    { showFallback: true },
  );
  labelValue(
    "Guest count",
    pickAnswer(answers, ["guest_count", "guestCount"]),
    { showFallback: true },
  );
  labelValue(
    "Attire",
    pickAnswer(answers, ["attire_notes", "attireNotes", "attire"]),
    { showFallback: true },
  );
  labelValue("Promo video reference", getPromoLinksForPdf(booking, act), {
    showFallback: true,
  });
  sectionTitle("Schedule");
  drawTable(
    ["Activity", "Time", "Notes"],
    getScheduleRowsForPdf(answers, booking).map((row) => [
      row.activity,
      row.time,
      row.notes || noInfo,
    ]),
    [220, 120, contentWidth - 340],
  );

  sectionTitle("Parking & load-in");
  const parkingAvailability = pickAnswer(answers, ["parking_available", "parkingAvailable"]);
  const parkingRequired = getParkingRequiredForPdf(answers, booking, act);
  labelValue(
    "Parking availability",
    parkingAvailability,
    { showFallback: true },
  );
  labelValue(
    "Total parking required",
    parkingRequired,
    { showFallback: true },
  );
  if (String(parkingAvailability).toLowerCase() !== "yes") {
    labelValue(
      "On-site spaces",
      pickAnswer(answers, ["parking_spaces_on_site", "parkingSpacesOnSite"]),
      { showFallback: true },
    );
    labelValue("Paid parking required", getPaidParkingSummaryForPdf(answers, parkingRequired), {
      showFallback: true,
    });
  }
  labelValue(
    "Parking location / address",
    pickAnswer(answers, [
      "parking_pin",
      "parkingPin",
      "parking_address",
      "parkingAddress",
      "parking_location",
      "parkingLocation",
    ]),
    { showFallback: true },
  );
  if (String(parkingAvailability).toLowerCase() !== "yes") {
    labelValue(
      "Parking cost per car",
      pickAnswer(answers, ["parking_cost_per_car", "parkingCostPerCar"]),
      { showFallback: true },
    );
  }
  labelValue("Special parking instructions", pickAnswer(answers, ["parking_notes", "parkingNotes"]));
  boxedNote(
    "Load-in instructions",
    pickAnswer(answers, [
      "load_in_instructions",
      "loadInInstructions",
      "special_directions",
      "specialDirections",
    ]),
    { showFallback: true },
  );

  const sectionAttachments = getSectionAttachments(answers);
  if (sectionAttachments.length) {
    doc.font("Helvetica-Bold").fontSize(10);
    const rows = sectionAttachments.map(({ section, name, url }) => {
      const label = `${section}: ${name}`;
      const preview = attachmentPreviews.get(url);
      const size = preview ? fitInside(preview.width, preview.height, contentWidth, 325) : null;
      const height = doc.heightOfString(label, { width: contentWidth }) + (size ? size.height + 24 : 12);
      return { label, url, preview, size, height };
    });
    sectionTitle("Access, parking & room attachments", Math.max(90, rows[0].height + 55));
    for (const { label, url, preview, size, height } of rows) {
      ensureSpace(height);
      doc.font("Helvetica-Bold").fontSize(10).fillColor(coral).moveDown(0.35).text(
        label, left, doc.y, { link: url, underline: true, width: contentWidth },
      );
      if (preview) {
        const top = doc.y + 7;
        doc.image(preview.data, left, top, size);
        doc.link(left, top, size.width, size.height, url);
        doc.y = top + size.height + 8;
      }
    }
  }

  sectionTitle("Production notes");
  labelValue(
    "Outdoor performance",
    yesNoNone(
      pickAnswer(answers, ["outdoor_performance", "outdoorPerformance"]),
    ),
    { showFallback: true },
  );
  labelValue(
    "In-house PA",
    yesNoNone(pickAnswer(answers, ["use_inhouse_pa", "useInhousePa"])),
    { showFallback: true },
  );
  labelValue(
    "In-house lights",
    yesNoNone(pickAnswer(answers, ["use_inhouse_lights", "useInhouseLights"])),
    { showFallback: true },
  );
  labelValue(
    "Sound limits",
    yesNoNone(
      pickAnswer(answers, ["sound_limits_present", "soundLimitsPresent"]),
    ),
    { showFallback: true },
  );
  labelValue(
    "Hard close time",
    pickAnswer(answers, ["hard_close_time", "hardCloseTime"]),
    { showFallback: true },
  );
  boxedNote(
    "Production / venue notes",
    pickAnswer(answers, [
      "production_notes",
      "pa_notes",
      "sound_limit_notes",
      "notes_for_band",
      "notesForBand",
    ]),
    { showFallback: true },
  );

  sectionTitle("Food & refreshments");
  labelValue(
    "Hot meals required",
    getHotMealsRequiredForPdf(answers, booking, act),
    { showFallback: true },
  );
  labelValue("Dietary requirements", getDietaryRequirementsForPdf(booking), {
    showFallback: true,
  });
  labelValue(
    "Meal timing / catering notes",
    pickAnswer(answers, [
      "dietary_notes",
      "meal_time",
      "mealTime",
      "food_notes",
      "foodNotes",
      "catering_notes",
      "cateringNotes",
    ]),
    { showFallback: true },
  );
  labelValue("Changing room", getChangingRoomForPdf(answers), {
    showFallback: true,
  });
  boxedNote(
    "Changing room notes",
    pickAnswer(answers, ["changing_room_notes", "changingRoomNotes"]),
    { showFallback: true },
  );

  sectionTitle("Contacts");
  const personalContacts = pickAnswer(answers, [
    "contacts_personal",
    "contactsPersonal",
    "contacts",
    "point_of_contact",
    "pointOfContact",
  ]);
  const venueContacts = pickAnswer(answers, ["contacts_venue", "contactsVenue"]);
  boxedNote("Personal point of contact", personalContacts, { showFallback: true });
  boxedNote("Venue point of contact", venueContacts, { showFallback: true });

  sectionTitle("Music");
  labelValue(
    "First dance",
    pickAnswer(answers, ["first_dance_song", "firstDanceSong"]),
    { showFallback: true },
  );
  labelValue(
    "First dance performed by",
    pickAnswer(answers, ["first_dance_performed_by", "firstDancePerformedBy"]),
    { showFallback: true },
  );
  const songSuggestions = pickAnswer(answers, [
    "song_suggestions",
    "songSuggestions",
  ]);
  const songs = splitLongText(songSuggestions);
  if (songs.length) {
    ensureSpace(80);
    doc
      .font("Helvetica-Bold")
      .fontSize(10)
      .fillColor(grey)
      .text("SONG SUGGESTIONS", left, doc.y);
    doc.moveDown(0.35);
    songs.forEach((song) => {
      ensureSpace(18);
      doc
        .font("Helvetica")
        .fontSize(9.5)
        .fillColor(dark)
        .text(`• ${song}`, left + 8, doc.y, {
          width: contentWidth - 8,
          lineGap: 1,
        });
    });
    doc.moveDown(0.8);
  } else {
    labelValue("Song suggestions", noInfo, { showFallback: true });
  }
  boxedNote(
    "Spotify playlist / DJ notes",
    pickAnswer(answers, [
      "spotify_playlist",
      "spotify_playlist_links",
      "spotifyPlaylist",
      "spotify_playlist_url",
      "spotifyPlaylistUrl",
      "playlist_url",
      "playlistUrl",
      "dj_requests",
      "advanced_dj_requests",
      "djRequests",
      "playlist_notes",
      "playlistNotes",
    ]),
    { showFallback: true },
  );

  sectionTitle("Socials, suppliers & notes");
  boxedNote(
    "Socials",
    pickAnswer(answers, ["socials", "social_handles", "socialHandles"]),
    { showFallback: true },
  );
  boxedNote(
    "Other suppliers",
    pickAnswer(answers, ["other_suppliers", "otherSuppliers", "suppliers"]),
    { showFallback: true },
  );
  boxedNote(
    "Additional notes",
    pickAnswer(answers, ["free_notes", "notes", "additional_notes", "additionalNotes"]),
    { showFallback: true },
  );

  const tickets = Array.isArray(booking.bandTravelTickets) ? booking.bandTravelTickets : [];
  if (tickets.length) {
    sectionTitle("Travel tickets", 100);
    doc.fontSize(10).fillColor(grey).text("Open the attached tickets below. Keep booking references private.");
    for (const ticket of tickets) {
      ensureSpace(45);
      const token = cleanBandSheetToken(booking.eventSheet?.bandSheetToken || booking.bandSheetTokens?.[0]);
      const url = `https://tsc-backend-v2.onrender.com/api/booking/band-sheet/${encodeURIComponent(token)}/tickets/${ticket.fileId}`;
      doc.moveDown(0.5).fontSize(11).fillColor("#1649be").text(`${ticket.musicianName} — ${ticket.label || "Flight ticket"}`, { link: url, underline: true });
    }
  }

  const excludedKeys = new Set([
    "location_documents",
    "parking_documents",
    "room_area_documents",
    "parking_num_cars",
    "parkingNumCars",
    "schedule_simple_arrival",
    "scheduleSimpleArrival",
    "schedule_simple_start",
    "scheduleSimpleStart",
    "schedule_simple_finish_time",
    "scheduleSimpleFinishTime",
    "schedule_simple_finish_dayOffset",
    "scheduleSimpleFinishDayOffset",
    "schedule_simple_rows",
    "scheduleSimpleRows",
    "schedule_time_finish",
    "scheduleTimeFinish",
    "schedule_dayOffset_finish",
    "scheduleDayOffsetFinish",
    "schedule_simple_set1",
    "scheduleSimpleSet1",
    "schedule_simple_set2",
    "scheduleSimpleSet2",
    "schedule_simple_between1",
    "scheduleSimpleBetween1",
    "schedule_simple_setup",
    "scheduleSimpleSetup",
    "schedule_simple_soundcheck",
    "scheduleSimpleSoundcheck",
    "song_suggestions",
    "songSuggestions",
    "parking_available",
    "parkingAvailable",
    "load_in_instructions",
    "loadInInstructions",
    "parking_screenshot_name",
    "parkingScreenshotName",
    "parking_checkout_status",
    "parkingCheckoutStatus",
    "parking_cost_per_car",
    "parkingCostPerCar",
    "parking_spaces_on_site",
    "parkingSpacesOnSite",
    "parking_address",
    "parkingAddress",
    "parking_location",
    "parkingLocation",
    "partner1_first",
    "partner1First",
    "partner1_last",
    "partner1Last",
    "partner2_first",
    "partner2First",
    "partner2_last",
    "partner2Last",
    "introduced_as",
    "introducedAs",
    "attire_notes",
    "attireNotes",
    "attire",
    "venue_pin",
    "venuePin",
    "load_in_pin",
    "loadInPin",
    "performance_room",
    "performanceRoom",
    "guest_count",
    "guestCount",
    "outdoor_performance",
    "outdoorPerformance",
    "performance_area",
    "performanceArea",
    "use_inhouse_pa",
    "useInhousePa",
    "use_inhouse_lights",
    "useInhouseLights",
    "sound_limits_present",
    "soundLimitsPresent",
    "hard_close_time",
    "hardCloseTime",
    "first_dance_song",
    "firstDanceSong",
    "first_dance_performed_by",
    "firstDancePerformedBy",
    "changing_room",
    "changingRoom",
    "changing_room_notes",
    "changingRoomNotes",
    "contacts_personal",
    "contactsPersonal",
    "notes",
    "additional_notes",
    "additionalNotes",
    "socials",
    "social_handles",
    "socialHandles",
    "other_suppliers",
    "otherSuppliers",
    "suppliers",
    "spotify_playlist",
    "spotifyPlaylist",
    "spotify_playlist_url",
    "spotifyPlaylistUrl",
    "playlist_url",
    "playlistUrl",
    "dj_requests",
    "djRequests",
    "playlist_notes",
    "playlistNotes",
    "meal_time",
    "mealTime",
    "food_notes",
    "foodNotes",
    "catering_notes",
    "cateringNotes",
    "hot_meals_required",
    "hotMealsRequired",
    "booker_phone",
    "bookerPhone",
    "phone",
    "client_phone",
    "clientPhone",
    "booker_email",
    "bookerEmail",
    "email",
    "client_email",
    "clientEmail",
    "userEmail",
  ]);
  void excludedKeys;

  // Deliberately do not print an "Other submitted details" overflow section.
  // Every operational field must be mapped into its relevant section above.

  doc.moveDown(1);
  ensureSpace(30);
  doc
    .fontSize(8)
    .fillColor(grey)
    .text(
      `Generated by The Supreme Collective on ${formatOrdinalDate(new Date())} at ${new Date().toLocaleTimeString("en-GB", {
        hour: "2-digit",
        minute: "2-digit",
      })}`,
      { align: "center" },
    );

  doc.end();
  const basePdf = await done;
  return appendVenueDocumentAppendix(basePdf, answers);
};

const ticketUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });
router.post("/:id/travel-tickets", verifyToken, ticketUpload.single("ticket"), async (req, res) => {
  try {
    if (!req.file || !req.file.buffer.subarray(0, 5).equals(Buffer.from("%PDF-"))) return res.status(400).json({ message: "Please attach a PDF ticket" });
    const booking = await Booking.findById(req.params.id).select("+bandTravelTickets");
    if (!booking) return res.status(404).json({ message: "Booking not found" });
    const musicianName = String(req.body.musicianName || "").trim();
    if (!musicianName) return res.status(400).json({ message: "Musician name is required" });
    const bucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: "bandTravelTickets" });
    const stream = bucket.openUploadStream(req.file.originalname, { contentType: "application/pdf", metadata: { bookingId: String(booking._id) } });
    await new Promise((resolve, reject) => { stream.on("finish", resolve); stream.on("error", reject); stream.end(req.file.buffer); });
    booking.bandTravelTickets.push({ fileId: String(stream.id), musicianName, label: String(req.body.label || "Flight ticket"), uploadedAt: new Date() });
    await booking.save();
    res.json({ success: true, tickets: booking.bandTravelTickets });
  } catch (error) { res.status(500).json({ message: "Could not attach travel ticket" }); }
});
router.get("/band-sheet/:token/tickets/:fileId", async (req, res) => {
  try {
    const booking = await Booking.findOne(bandSheetTokenLookup(req.params.token)).select("+bandTravelTickets").lean();
    const ticket = booking?.bandTravelTickets?.find(item => String(item.fileId) === req.params.fileId);
    if (!ticket || !mongoose.isValidObjectId(ticket.fileId)) return res.status(404).send("Ticket not found");
    const bucket = new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: "bandTravelTickets" });
    res.set({ "Content-Type": "application/pdf", "Content-Disposition": "inline; filename=travel-ticket.pdf", "Cache-Control": "private, no-store" });
    bucket.openDownloadStream(new mongoose.Types.ObjectId(ticket.fileId)).on("error", () => { if (!res.headersSent) res.status(404).end(); else res.end(); }).pipe(res);
  } catch (error) { res.status(500).send("Could not open travel ticket"); }
});

router.get("/band-sheet/:token", async (req, res) => {
  try {
    const token = String(req.params?.token || "").trim();
    if (!token) return res.status(404).send("Band event sheet not found");

    const booking = await Booking.findOne(bandSheetTokenLookup(token)).select("+bandTravelTickets").lean();
    if (!booking) return res.status(404).send("Band event sheet not found");

    const bookingForPdf = await withConfirmedAllocation(booking);

    const actId = bookingForPdf?.actsSummary?.[0]?.actId || bookingForPdf?.act || null;
    const act = actId ? await Act.findById(actId).lean() : null;
    const pdf = await buildEventSheetPdfBuffer(bookingForPdf, act, { audience: 'musician' });
    const safeRef = String(booking.bookingId || booking._id).replace(/[^a-z0-9-_]+/gi, "-");
    res.set({
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="event-sheet-${safeRef}.pdf"`,
      "Cache-Control": "private, no-store, max-age=0",
      Pragma: "no-cache",
    });
    return res.send(pdf);
  } catch (error) {
    console.error("band event-sheet PDF route failed", error);
    return res.status(500).send("Could not generate band event sheet PDF");
  }
});

router.get("/:id/event-sheet/pdf", async (req, res) => {
  try {
    const id = String(req.params?.id || "").trim();
    const conditions = [{ bookingId: id }, { bookingRef: id }];
    if (mongoose.isValidObjectId(id)) conditions.unshift({ _id: id });
    const booking = await Booking.findOne({ $or: conditions }).lean();
    if (!booking) return res.status(404).send("Event sheet not found");

    const bookingForPdf = await withConfirmedAllocation(booking);

    const actId = bookingForPdf?.actsSummary?.[0]?.actId || bookingForPdf?.act || null;
    const act = actId ? await Act.findById(actId).lean() : null;
    const pdf = await buildEventSheetPdfBuffer(bookingForPdf, act);
    const safeRef = String(booking.bookingId || booking._id).replace(/[^a-z0-9-_]+/gi, "-");
    res.set({
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="event-sheet-${safeRef}.pdf"`,
      "Cache-Control": "no-store",
    });
    return res.send(pdf);
  } catch (error) {
    console.error("event-sheet PDF route failed", error);
    return res.status(500).send("Could not generate event sheet PDF");
  }
});

router.post("/notify-band", async (req, res) => {
  console.log(
    `✅ (routes/bookingRoutes.js) POST /api/booking/notify-band called at`,
    new Date().toISOString(),
    {
      bodyKeys: Object.keys(req.body || {}),
    },
  );

  try {
    const { bookingId, bookingMongoId, bookingRef, eventSheet } =
      req.body || {};
    const lookupId = bookingMongoId || bookingId || bookingRef;

    if (!lookupId) {
      return res.status(400).json({
        success: false,
        message: "bookingId, bookingMongoId or bookingRef is required",
      });
    }

    const or = [];

    if (typeof bookingId === "string" && bookingId.trim()) {
      or.push({ bookingId: bookingId.trim() });
    }

    if (typeof bookingRef === "string" && bookingRef.trim()) {
      or.push({ bookingId: bookingRef.trim() });
    }

    if (
      typeof lookupId === "string" &&
      mongoose.Types.ObjectId.isValid(lookupId) &&
      String(new mongoose.Types.ObjectId(lookupId)) === lookupId
    ) {
      or.push({ _id: lookupId });
    }

    const booking = await Booking.findOne(
      or.length ? { $or: or } : { bookingId: lookupId },
    );

    if (!booking) {
      return res
        .status(404)
        .json({ success: false, message: "Booking not found" });
    }

    if (eventSheet && (eventSheet.answers || eventSheet.complete)) {
      booking.eventSheet = {
        ...(booking.eventSheet || {}),
        answers: {
          ...(booking.eventSheet?.answers || {}),
          ...(eventSheet.answers || {}),
        },
        complete: {
          ...(booking.eventSheet?.complete || {}),
          ...(eventSheet.complete || {}),
        },
        submitted: true,
        updatedAt: new Date(),
      };
    } else {
      booking.eventSheet = {
        ...(booking.eventSheet || {}),
        submitted: true,
        updatedAt: new Date(),
      };
    }

    const bookingData = booking.toObject({
      virtuals: true,
      getters: true,
      depopulate: false,
    });
    const emailConfig = getEmailConfig();
    const transporter = createNotifyBandTransporter();
    const bandName = getBookingDisplayName(bookingData);
    const eventDate = getBookingEventDate(bookingData);
    const ref = booking.bookingId || String(booking._id);

    if (!booking.eventSheet?.bandSheetToken) {
      booking.eventSheet = {
        ...(booking.eventSheet || {}),
        bandSheetToken: crypto.randomBytes(18).toString("base64url"),
      };
    }
    const activeBandSheetToken = cleanBandSheetToken(
      booking.eventSheet.bandSheetToken,
    );
    if (
      activeBandSheetToken &&
      !booking.bandSheetTokens?.includes(activeBandSheetToken)
    ) {
      booking.bandSheetTokens = [
        ...(booking.bandSheetTokens || []),
        activeBandSheetToken,
      ];
    }
    const eventSheetPdfUrl = buildBandSheetPdfUrl(
      booking.eventSheet.bandSheetToken,
    );
    const eventSheetUrl = buildBandSheetShareUrl(
      booking.eventSheet.bandSheetToken,
    );

    const subject = `Event sheet ready: ${bandName} — ${eventDate}`;

    const text = [
      `The event sheet has been submitted/updated for ${bandName}.`,
      ``,
      `Booking ref: ${ref}`,
      `Event date: ${eventDate}`,
      ``,
      `View the event sheet here:`,
      eventSheetUrl,
    ].join("\n");

    const html = `
      <div style="font-family: Arial, sans-serif; line-height: 1.5; color: #222;">
        <p>The event sheet has been submitted/updated for <strong>${bandName}</strong>.</p>
        <p>
          <strong>Booking ref:</strong> ${ref}<br />
          <strong>Event date:</strong> ${eventDate}
        </p>
        <p>
          <a href="${eventSheetUrl}" style="color: #ff6667; font-weight: bold;">
            View the event sheet
          </a>
        </p>
      </div>
    `;

    const bookingForPdf = await withConfirmedAllocation(booking.toObject({
      virtuals: true,
      getters: true,
      depopulate: false,
    }));

    const firstActId =
      bookingForPdf?.actsSummary?.[0]?.actId || bookingForPdf?.act || null;
    const actForPdf = firstActId
      ? await Act.findById(firstActId).lean().catch((error) => {
          console.warn("Could not load act details for event-sheet PDF", {
            actId: String(firstActId),
            message: error?.message,
          });
          return null;
        })
      : null;

    console.log("🧾 PDF booking fields check", {
      bookingId: bookingForPdf.bookingId,
      date: bookingForPdf.date,
      venue: bookingForPdf.venue,
      venueAddress: bookingForPdf.venueAddress,
      userPhone: bookingForPdf.userAddress?.phone,
      actsSummaryLength: bookingForPdf.actsSummary?.length,
      firstActName: bookingForPdf.actsSummary?.[0]?.actName,
      firstLineupLabel: bookingForPdf.actsSummary?.[0]?.lineupLabel,
    });

    const pdfBuffer = await buildEventSheetPdfBuffer(bookingForPdf, actForPdf, { audience: 'musician' });
    const safeRef = String(ref || "event-sheet").replace(/[^a-z0-9-_]+/gi, "-");

    booking.eventSheet.bandPdfUrl = eventSheetPdfUrl;
    booking.eventSheet.bandShareUrl = eventSheetUrl;
    booking.eventSheet.bandPdfGeneratedAt = new Date();
    await booking.save();

    const recipients = await confirmedBandRecipients(booking);
    const attachment = {
      filename: `event-sheet-${safeRef}.pdf`,
      content: pdfBuffer,
      contentType: "application/pdf",
    };
    const internalMail = await transporter.sendMail({
      from: `${emailConfig.fromName} <${emailConfig.fromAddress}>`,
      to: emailConfig.notifyTo,
      replyTo: emailConfig.fromAddress || "hello@thesupremecollective.co.uk",
      subject,
      text,
      html,
      attachments: [attachment],
    });

    const bandMailResults = [];
    for (const recipient of recipients) {
      const memberText = [
        `Hi ${recipient.name.split(/\s+/)[0] || "there"},`,
        "",
        `The completed event sheet for ${bandName} on ${eventDate} is attached.`,
        `Your role: ${recipient.role}.`,
        "",
        `You can always open the latest PDF here: ${eventSheetUrl}`,
        "",
        "Please read it before the event and let Rhona know if anything is unclear.",
        "",
        "The Supreme Collective",
      ].join("\n");
      const result = await transporter.sendMail({
        from: `${emailConfig.fromName} <${emailConfig.fromAddress}>`,
        to: recipient.email,
        replyTo: emailConfig.fromAddress || "hello@thesupremecollective.co.uk",
        subject,
        text: memberText,
        html: buildBandEventSheetEmailHtml({
          firstName: recipient.name.split(/\s+/)[0] || "there",
          bandName,
          eventDate,
          role: recipient.role,
          eventSheetUrl,
        }),
        attachments: [attachment],
      });
      bandMailResults.push({ email: recipient.email, messageId: result?.messageId || null });
    }

    try {
      const board = await BookingBoardItem.findOne({
        $or: [
          { bookingId: booking._id },
          { sourceBookingId: booking._id },
          { bookingRef: booking.bookingId },
        ],
      }).lean();
      await updateOrCreateBookingEvent({
        booking: booking.toObject({ virtuals: true }),
        assignedMusicians: board?.assignedMusicians || [],
      });
    } catch (calendarError) {
      console.warn("Could not replace calendar event-sheet link with PDF", {
        bookingId: ref,
        message: calendarError?.message,
      });
    }

    console.log("✅ notify-band email sent", {
      bookingId: ref,
      to: emailConfig.notifyTo,
      from: emailConfig.fromAddress,
      smtpUser: emailConfig.user,
      messageId: internalMail?.messageId,
      bandRecipients: recipients.map((recipient) => recipient.email),
    });

    return res.json({
      success: true,
      message: `Completed event sheet sent to ${recipients.length} confirmed band member${recipients.length === 1 ? "" : "s"}`,
      sentTo: emailConfig.notifyTo,
      messageId: internalMail?.messageId || null,
      bandRecipients: bandMailResults,
      eventSheetPdfUrl,
      eventSheetUrl,
      booking,
    });
  } catch (err) {
    console.error("❌ notify-band error:", err);
    return res.status(500).json({
      success: false,
      message: err?.message || "Failed to notify band",
    });
  }
});

/* -------------------------------------------------------------------------- */
/*              POST /update-event-sheet                                      */
/* -------------------------------------------------------------------------- */
router.post(
  "/update-event-sheet",
  (req, res, next) => {
    console.log(
      `✅ (routes/bookingRoutes.js) POST /api/booking/update-event-sheet called at`,
      new Date().toISOString(),
      {
        bodyKeys: Object.keys(req.body || {}),
      },
    );
    next();
  },
  async (req, res) => {
    try {
      const { _id, bookingId, eventSheet } = req.body || {};
      if (!eventSheet)
        return res
          .status(400)
          .json({ success: false, message: "Missing eventSheet" });

      let filter = null;
      const looksLikeObjectId = (v) =>
        typeof v === "string" &&
        mongoose.Types.ObjectId.isValid(v) &&
        String(new mongoose.Types.ObjectId(v)) === String(v);

      if (looksLikeObjectId(_id)) filter = { _id };
      else if (typeof bookingId === "string" && bookingId.trim())
        filter = { bookingId: bookingId.trim() };
      else
        return res
          .status(400)
          .json({ success: false, message: "Provide _id or bookingId" });

      // Update individual event-sheet fields instead of replacing the entire
      // object. Calendar invitations use bandSheetToken; replacing the object
      // during autosave used to erase that token and break every existing link.
      const incomingEventSheet = clientEventSheetFields(eventSheet);
      const eventSheetSet = Object.fromEntries(
        Object.entries(incomingEventSheet)
          .filter(([key]) => key !== "bandSheetToken" && key !== "updatedAt")
          .map(([key, value]) => [`eventSheet.${key}`, value]),
      );
      eventSheetSet["eventSheet.updatedAt"] = new Date();

      const previousDoc = await Booking.findOneAndUpdate(
        filter,
        {
          $set: eventSheetSet,
        },
        // Returning the pre-update document lets this endpoint detect the
        // false -> true transition atomically, preventing duplicate alerts
        // when autosave requests arrive close together.
        { new: false },
      ).lean();

      if (!previousDoc)
        return res
          .status(404)
          .json({ success: false, message: "Booking not found" });

      let songSuggestionsNotificationSent = false;
      if (didSongSectionBecomeComplete(previousDoc.eventSheet, eventSheet)) {
        const savedBooking = {
          ...previousDoc,
          eventSheet: {
            ...(previousDoc.eventSheet || {}),
            ...incomingEventSheet,
            updatedAt: new Date(),
          },
        };
        try {
          const board = await BookingBoardItem.findOne({
            $or: [
              { bookingId: previousDoc._id },
              { sourceBookingId: previousDoc._id },
              { bookingRef: previousDoc.bookingId },
            ],
          }).lean();
          await sendSongSuggestionsCompletedNotification({
            booking: savedBooking,
            board: board || {},
          });
          songSuggestionsNotificationSent = true;
        } catch (notificationError) {
          // The client's completion must remain saved even when SMTP is
          // temporarily unavailable. The error is visible in the server log.
          console.error("❌ Song Suggestions completion notification failed", {
            bookingId: previousDoc.bookingId,
            message: notificationError?.message,
          });
        }
      }

      return res.json({
        success: true,
        bookingId: previousDoc.bookingId,
        songSuggestionsNotificationSent,
      });
    } catch (e) {
      console.error("❌ update-event-sheet error:", e);
      return res.status(500).json({ success: false, message: "Server error" });
    }
  },
);

/* -------------------------------------------------------------------------- */
/*              PUT /:bookingId/event-sheet                                   */
/* -------------------------------------------------------------------------- */
router.put(
  "/:bookingId/event-sheet",
  (req, res, next) => {
    console.log(
      `✅ (routes/bookingRoutes.js) PUT /api/booking/:bookingId/event-sheet called at`,
      new Date().toISOString(),
      {
        bookingId: req.params.bookingId,
        bodyKeys: Object.keys(req.body || {}),
      },
    );
    next();
  },
  async (req, res) => {
    try {
      const { bookingId } = req.params;
      const { answers = {}, complete = {} } = req.body || {};

      const doc = await Booking.findOneAndUpdate(
        { bookingId },
        {
          $set: {
            "eventSheet.answers": answers,
            "eventSheet.complete": complete,
            "eventSheet.updatedAt": new Date(),
          },
        },
        { new: true },
      ).lean();

      if (!doc)
        return res
          .status(404)
          .json({ success: false, message: "Booking not found" });
      res.json({ success: true });
    } catch (e) {
      console.error("❌ event-sheet save error:", e);
      res.status(500).json({ success: false, message: e.message });
    }
  },
);

export {
  getLineupDescriptionForPdf,
  getLineupMembersForPdf,
};

export default router;
