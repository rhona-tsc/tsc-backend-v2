import {reconcileBookingRoleUpgrade} from '../services/bookingRoleUpgrade.js';
import {isDirectPaymentSource} from '../utils/balanceDueDate.js';
import {clientEventSheetUrl} from '../utils/bookingClientLinks.js';
import {bookingBoardInvoiceCompany} from '../utils/bookingBoardInvoiceCompany.js';
import { balanceDueISO, BALANCE_PAYMENT_POLICY } from '../utils/balanceDueDate.js';
import { automationCc } from "../utils/automationCc.js";
import { enableBirthdayReviewSequence } from "../services/birthdayReviewSequenceService.js";
// routes/bookingBoardRoutes.js

import express from "express";
import { musicianCancellationNotice, normaliseMusicianCancellationPolicy } from "../utils/musicianCancellationPolicy.js";
import { isEncoreBooking } from "../utils/encoreSettlement.js";
import { effectiveLineupRoles } from "../utils/bookingLineupAdditions.js";
import { isBespokeLineup, normaliseBespokeLineup, updateBespokeSummary } from "../utils/bespokeLineup.js";
import mongoose from "mongoose";
import BookingBoardItem from "../models/bookingBoardItem.js";
import Booking from "../models/bookingModel.js";
import { enqueueBookingStory } from '../services/bookingStoryQueue.js';
import AvailabilityModel from "../models/availabilityModel.js";
import ClientAutomationDelivery from "../models/clientAutomationDeliveryModel.js";
import actModel from "../models/actModel.js";
import musicianModel from "../models/musicianModel.js";
import musicianAuth from "../middleware/musicianAuth.js";
import requireStaffAuth from "../middleware/requireStaffAuth.js";
import { parse } from "csv-parse/sync";
import financeForecastBookingModel from "../models/financeForecastBookingModel.js";
import multer from "multer";
import pdfParse from "pdf-parse/lib/pdf-parse.js";
import { parseEncoreBookingDocuments } from "../utils/encoreBookingImport.js";
import { sendWhatsAppMessage, sendWhatsAppText, sendSMSMessage } from "../utils/twilioClient.js";
import { buildBandSheetShareUrl } from "../utils/bandSheetUrl.js";
import { updateOrCreateBookingEvent } from "../utils/updateOrCreateBookingEvent.js";
import { normalizeEventType } from "../utils/eventTypes.js";
import sendEmail from "../utils/sendEmail.js";
import cloudinary from "../config/cloudinary.js";
import {
  buildIntroInvoiceAttachments,
  buildExtrasInvoiceAttachments,
  getIntroInvoiceUrl,
} from "../utils/introInvoiceAttachment.js";
import {
  buildTscEmailFooter,
  escapeEmailHtml,
} from "../utils/tscEmailBranding.js";
import { automationBodyToHtml } from "../utils/automationEmailTemplate.js";
import { prepareAutomationTestMessage } from "../utils/automationTestMessage.js";
import {
  finalDetailsDueISO,
  thursdayInWeekBeforeISO,
} from "../utils/finalDetailsDueDate.js";
import { buildWeddingReferralCode, isWeddingBooking } from "../utils/referralDiscountCode.js";
import {initialClientDeadlineFields,hasUnifiedClientDeadline} from '../utils/clientDeadlinePolicy.js';
import {withClientUploadLink} from '../services/eventSheetUploadGrantService.js';
import {
  actReferenceCandidates,
  attachActProfileData,
  buildActProfileLookup,
  findActLineup,
  findBestActProfile,
} from "../utils/bookingActData.js";
import { resolveBookedActName } from "../utils/bookingDisplayName.js";

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 8 },
  fileFilter: (_req, file, callback) => {
    const isPdf =
      file.mimetype === "application/pdf" ||
      String(file.originalname || "").toLowerCase().endsWith(".pdf");
    callback(isPdf ? null : new Error("Only PDF files can be imported."), isPdf);
  },
});

const router = express.Router();
const INTRO_EMAIL_TEST_RECIPIENT = "rhona@thesupremecollective.co.uk";
const INTRO_EMAIL_AUTOMATION_KEY = "automation-1-intro-email";
const INTRO_EMAIL_AUTOMATION_NUMBER = 1;

const round2 = (n) => Math.round(Number(n || 0) * 100) / 100;

const toNumber = (value) => {
  if (value === null || value === undefined || value === "") return 0;
  return Number(String(value).replace(/[£,]/g, "").trim()) || 0;
};

const cleanString = (value) => String(value || "").trim();

const findBookingBoardRow = async (identifier, { lean = true } = {}) => {
  const value = cleanString(identifier);
  if (!value) return null;

  const objectId = mongoose.isValidObjectId(value)
    ? new mongoose.Types.ObjectId(value)
    : null;
  const directMatches = [
    ...(objectId ? [{ _id: objectId }, { bookingId: objectId }, { sourceBookingId: objectId }] : []),
    { bookingRef: value },
  ];
  let query = BookingBoardItem.findOne({ $or: directMatches });
  let row = lean ? await query.lean() : await query;
  if (row || !objectId) return row;

  const booking = await Booking.findById(objectId)
    .select("_id bookingId sessionId")
    .lean();
  if (!booking) return null;

  const linkedMatches = [
    { bookingId: booking._id },
    { sourceBookingId: booking._id },
    ...(cleanString(booking.bookingId) ? [{ bookingRef: cleanString(booking.bookingId) }] : []),
    ...(cleanString(booking.sessionId) ? [{ bookingRef: cleanString(booking.sessionId) }] : []),
  ];
  query = BookingBoardItem.findOne({ $or: linkedMatches });
  row = lean ? await query.lean() : await query;
  return row;
};

const formatEmailSubjectDate = (value) => {
  const date = new Date(`${String(value || "").slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(date.getTime())) return "your event date";

  const day = date.getUTCDate();
  const lastTwoDigits = day % 100;
  const suffix = lastTwoDigits >= 11 && lastTwoDigits <= 13
    ? "th"
    : ({ 1: "st", 2: "nd", 3: "rd" }[day % 10] || "th");
  const monthAndYear = date.toLocaleDateString("en-GB", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

  return `${day}${suffix} of ${monthAndYear}`;
};

const ordinalDay = (day) => {
  const lastTwoDigits = day % 100;
  const suffix = lastTwoDigits >= 11 && lastTwoDigits <= 13
    ? "th"
    : ({ 1: "st", 2: "nd", 3: "rd" }[day % 10] || "th");
  return `${day}${suffix}`;
};

const formatEmailBodyDate = (value) => {
  if (!value) return "the agreed date";
  const date = value instanceof Date
    ? value
    : new Date(`${String(value).slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(date.getTime())) return "the agreed date";

  const monthAndYear = date.toLocaleDateString("en-GB", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  return `${ordinalDay(date.getUTCDate())} ${monthAndYear}`;
};

const AGENT_NAMES = [
  "Alive Network", "Direct", "Encore", "Entertainment Nation", "Freak Music",
  "Fully Funktional", "Function Central", "LMM", "Poptop", "Scarlettte",
  "Silk Street", "Soul Eras", "St Barts", "Staar Productions", "Stormont",
  "The Supreme Collective", "UKBride", "UKBride Lead", "Warble", "Wedding Fair",
  "Wedding Jam", "Wedissimo",
];
const AGENT_ALIASES = new Map([
  ["encore", "Encore"],
  ["entertainment nation", "Entertainment Nation"],
  ["potop", "Poptop"],
  ["poptop", "Poptop"],
  ["tsc direct", "The Supreme Collective"],
  ["tsc", "The Supreme Collective"],
  ["the supreme collective", "The Supreme Collective"],
  ["weddingjam", "Wedding Jam"],
]);
const normaliseAgent = (value = "") => {
  const cleaned = cleanString(value).replace(/\s+/g, " ");
  if (!cleaned) return "Direct";
  return AGENT_ALIASES.get(cleaned.toLowerCase())
    || AGENT_NAMES.find((name) => name.toLowerCase() === cleaned.toLowerCase())
    || cleaned;
};

export const buildIntroEmail = (row) => {
  const recipient = cleanString(
    row?.clientEmail || row?.clientEmails?.find?.((entry) => entry?.email)?.email,
  ).toLowerCase();
  const clientNames = cleanString(
    row?.clientFirstNames || row?.bookerName || "there",
  );
  const firstName = cleanString(row?.clientFirstNames) || clientNames.split(/\s+|&/)[0] || "there";
  const actName = resolveBookedActName({ board: row }) || "the band";
  const eventType = normalizeEventType(row?.eventType) || "event";
  const date = row?.eventDateISO
    ? `the ${formatEmailSubjectDate(row.eventDateISO)}`
    : "your event date";
  const publicSiteBase = cleanString(
    process.env.PUBLIC_SITE_URL || process.env.FRONTEND_URL || "https://thesupremecollective.co.uk",
  ).replace(/\/$/, "");
  const eventSheetLink = clientEventSheetUrl(row, publicSiteBase);
  const subject = `${actName} & your ${eventType} on ${date}`;
  const songDue = formatEmailBodyDate(row?.songSuggestionsDueDateISO);
  const finalDetailsDue = formatEmailBodyDate(finalDetailsDueISO(row));
  const specialRequestLabel = /wedding/i.test(eventType)
    ? "First Dance"
    : "Off Repertoire";
  const paymentParagraph = isEncoreBooking(row)
    ? (row.importMetadata?.omitEncorePaymentParagraph ? "" : "Payment for your original booking is arranged through Encore.")
    : hasUnifiedClientDeadline(row) ? "" : `Please also find the balance invoice attached, which is due on ${formatEmailBodyDate(balanceDueISO(row))}. The BACS details are on the footer of the invoice.`;
  const familiarClient = row?.contactRole !== 'agent' && isDirectPaymentSource(row?.agent || row?.source || 'Direct');
  const depositReceived = row?.depositInvoice?.status === 'paid' || Number(row?.payments?.depositChargedAmount || 0) > 0;
  const contractSigned = Boolean(row?.importMetadata?.contractSignedAt || row?.contractSignedAt);
  const familiarOpening = depositReceived && contractSigned
    ? `Thank you for paying the deposit and signing the contract for ${actName}. We're looking forward to providing the entertainment for your ${eventType}!`
    : `Thank you for booking ${actName}. We're looking forward to providing the entertainment for your ${eventType}!`;
  const paragraphs = [
    familiarClient ? familiarOpening : `Allow me to introduce myself, my name is Rhona, I am the band manager for ${actName}. Thank you for booking the band - we're excited to be delivering the entertainment for you at your ${eventType}, and I'm very much looking forward to sorting out the fine details for the entertainment in the run-up.`,
    "I've got a little checklist of things for us to go over beforehand. When you are ready, please click through to the Event Sheet and kindly fill in the blanks directly into the document. The event sheet auto-saves as you go, and you can also use the Save Draft button. Please tick off each section as you complete it, then click Notify Band when you have gathered all the information. I'll review the details you provide, and I'll be back in touch if I've any questions for you or vice versa.",
    "Also please feel free to email or WhatsApp if you've any urgent questions or requests. Or alternatively, you can schedule a call with me directly in my calendar: https://calendly.com/thesupremecollective/call",
    paymentParagraph,
    hasUnifiedClientDeadline(row)?isEncoreBooking(row)?`Song suggestions and ${specialRequestLabel.toLowerCase()} request, and the completed event sheet (including playlists) all share one deadline: ${formatEmailBodyDate(row.clientDeadlineISO)}.`:`Your song suggestions, ${specialRequestLabel.toLowerCase()} request, completed event sheet, playlists and any outstanding balance all share the one deadline: ${formatEmailBodyDate(row.clientDeadlineISO)}. Your invoice for the outstanding balance is attached to this email.`:`Key dates include:\n- Song suggestions and ${specialRequestLabel} request due on the ${songDue}\n- Completed event sheet (including playlists) due on the ${finalDetailsDue}`,
    hasUnifiedClientDeadline(row) ? "You'll also receive a couple emails from me in the run up to the performance date as reminders just to keep everything on track." : "You'll also receive a few emails from me in the run up to the performance date as reminders to submit certain bits of information to the event sheet just to keep everything on track.",
    "Hopefully, everything makes sense, but any questions, don't hesitate!",
  ];
  let text = [
    `Hi ${firstName},`,
    "",
    paragraphs[0], "", paragraphs[1], "",
    eventSheetLink ? `Follow This Link to your Event Sheet: ${eventSheetLink}` : "", "",
    paragraphs[2], "", paragraphs[3], "", paragraphs[4], "", paragraphs[5], "", paragraphs[6], "",
    "Warmest wishes,",
    "Rhona ✨",
    "",
    "—",
  ].filter(Boolean).join("\n");
  const p = (value) => `<p style="margin:0 0 18px;font-size:15px;line-height:1.8;">${escapeEmailHtml(value).replace(/\n/g, "<br />")}</p>`;
  let html = `
    <div style="margin:0;padding:0;background:#fff;font-family:Arial,Helvetica,sans-serif;color:#111;">
      <div style="max-width:720px;margin:0;background:#fff;padding:0;">
        ${p(`Hi ${firstName},`)}
        ${p(paragraphs[0])}${p(paragraphs[1])}
        ${eventSheetLink ? `<p style="margin:0 0 18px;font-size:15px;line-height:1.8;"><a href="${escapeEmailHtml(eventSheetLink)}" style="color:#ff6667;font-weight:700;">Follow This Link to your Event Sheet</a></p>` : ""}
        ${p(paragraphs[2])}${p(paragraphs[3])}${p(paragraphs[4])}${p(paragraphs[5])}${p(paragraphs[6])}
        <p style="margin:0 0 18px;font-size:15px;line-height:1.7;">Warmest wishes,<br />Rhona ✨</p>
        <p style="margin:0 0 18px;font-size:15px;line-height:1.7;">—</p>
        ${buildTscEmailFooter()}
      </div>
    </div>`;
  if (row?.contactRole === "agent") {
    const eventDate = row?.eventDateISO ? new Date(`${row.eventDateISO}T12:00:00Z`) : null;
    const bookingDate = row?.bookingDateISO ? new Date(`${row.bookingDateISO}T12:00:00Z`) : null;
    const songDue = row?.songSuggestionsDueDateISO
      ? new Date(`${row.songSuggestionsDueDateISO}T12:00:00Z`)
      : eventDate && bookingDate
        ? new Date(bookingDate.getTime() + Math.ceil((eventDate - bookingDate) / 2))
        : null;
    const formatDate = (value) => formatEmailBodyDate(value);
    const invoiceDue = finalDetailsDueISO(row)
      ? new Date(`${finalDetailsDueISO(row)}T12:00:00Z`)
      : null;
    const specialRequestLabel = /wedding/i.test(eventType)
      ? "First Dance request"
      : "Off Repertoire Request";
    const paragraphs = [
      isEncoreBooking(row) ? `Thank you for booking ${actName} through Encore. We are looking forward to performing for your clients and their guests.` : `Thank you for booking ${actName} for your clients and their guests. We are looking forward to the performances and to finalising the event details with you.`,
      "I've got a little checklist of things for us to go over beforehand. When you are ready, please click through to the Event Sheet and kindly fill in the blanks directly into the document. The event sheet will auto-save, you can tick off each section when you're done, and then 'Notify Band' when complete. At this point I'll check over the details and see if I or the band have any questions for you or vice versa.",
      "Also please feel free to email or WhatsApp if you've any urgent questions or requests. Or alternatively, you can schedule a call with me directly in my calendar: https://calendly.com/thesupremecollective/call",
      isEncoreBooking(row) ? paymentParagraph : hasUnifiedClientDeadline(row) ? "" : `The contractual balance is due on ${formatEmailBodyDate(balanceDueISO(row))}. ${row?.importMetadata?.balanceInvoiceVerified ? "Please find the balance invoice attached, including the bank transfer details." : "Please refer to the agreed payment details; the balance invoice will be supplied separately."}`,
      hasUnifiedClientDeadline(row)?`Song suggestions, ${specialRequestLabel}, the completed event sheet, playlists and any outstanding balance are all due on ${formatEmailBodyDate(row.clientDeadlineISO)}.`:hasUnifiedClientDeadline(row) ? `Your song suggestions, ${specialRequestLabel.toLowerCase()}, completed event sheet, playlists and any outstanding balance all share the one deadline: ${formatEmailBodyDate(row.clientDeadlineISO)}.${isEncoreBooking(row) ? "" : " Your invoice for the outstanding balance is attached to this email."}` : `Key dates include:\n- Song suggestions and ${specialRequestLabel} due on the ${formatDate(songDue)}\n- Completed event sheet (including playlists) due on the ${formatDate(invoiceDue)}`,
      hasUnifiedClientDeadline(row) ? "You'll also receive a couple emails from me in the run up to the performance date as reminders just to keep everything on track." : "You'll also receive a few emails from me in the run up to the performance date as reminders to submit certain bits of information to the event sheet just to keep everything on track.",
      "Hopefully, everything makes sense, but any questions, don't hesitate!",
    ];
    text = [
      `Hi ${firstName},`, "", paragraphs[0], "", paragraphs[1], "",
      `Follow This Link to your Event Sheet: ${eventSheetLink}`, "", paragraphs[2], "", paragraphs[3], "",
      paragraphs[4], "", paragraphs[5], "", paragraphs[6], "",
      "Warmest wishes,", "Rhona ✨",
    ].join("\n");
    const p = (value) => `<p style="margin:0 0 18px;font-size:15px;line-height:1.8;">${escapeEmailHtml(value).replace(/\n/g, "<br />")}</p>`;
    html = `
      <div style="margin:0;padding:0;background:#fff;font-family:Arial,Helvetica,sans-serif;color:#111;">
        <div style="max-width:720px;margin:0;background:#fff;padding:0;">
          ${p(`Hi ${firstName},`)}
          ${p(paragraphs[0])}${p(paragraphs[1])}
          <p style="margin:0 0 18px;font-size:15px;line-height:1.8;"><strong>EVENT SHEET:</strong> <a href="${escapeEmailHtml(eventSheetLink)}" style="color:#ff6667;font-weight:700;">Follow This Link to your Event Sheet</a></p>
          ${p(paragraphs[2])}${p(paragraphs[3])}${p(paragraphs[4])}${p(paragraphs[5])}${p(paragraphs[6])}
          <p style="margin:0 0 18px;font-size:15px;line-height:1.7;">Warmest wishes,<br />Rhona ✨</p>
          ${buildTscEmailFooter()}
        </div>
      </div>`;
  }
  const invoiceUrl = getIntroInvoiceUrl(row);
  return { recipient, cc: automationCc(row, recipient), subject, text, html, invoiceUrl };
};

export const buildMusicianCancellationEmail = (row, musician, cancellationFeeAmount = 0) => {
  const firstName = cleanString(musician?.firstName || musician?.name?.split?.(/\s+/)?.[0] || "there");
  const actName = cleanString(row?.actTscName || row?.actName || "the act");
  const eventDate = formatEmailBodyDate(row?.eventDateISO);
  const location = cleanString(row?.address || row?.county);
  const bookingRef = cleanString(row?.bookingRef);
  const fee = Math.max(0, toNumber(cancellationFeeAmount));
  const details = [eventDate, location].filter(Boolean).join(" in ");
  const feeText = fee > 0
    ? `A cancellation payment of £${fee.toFixed(2)} is due to you. We’ll confirm the payment arrangements separately.`
    : "As the booking was only confirmed very recently, no cancellation fee is due.";
  const subject = `Booking cancelled – ${actName}, ${eventDate}`;
  const referenceText = bookingRef ? ` (reference ${bookingRef})` : "";
  const text = [
    `Hi ${firstName},`,
    "",
    `Just to let you know that the client has cancelled the ${actName} booking for ${details}${referenceText}.`,
    "",
    `${feeText} The date is now released in your diary.`,
    "",
    "Sorry for the change, and thank you for confirming the booking so promptly.",
    "",
    "Best,",
    "Rhona",
    "The Supreme Collective",
  ].join("\n");
  const html = `
    <div style="font-family:Arial,Helvetica,sans-serif;color:#111;max-width:720px;">
      <p>Hi ${escapeEmailHtml(firstName)},</p>
      <p>Just to let you know that the client has cancelled the ${escapeEmailHtml(actName)} booking for ${escapeEmailHtml(details)}${escapeEmailHtml(referenceText)}.</p>
      <p>${escapeEmailHtml(feeText)} The date is now released in your diary.</p>
      <p>Sorry for the change, and thank you for confirming the booking so promptly.</p>
      <p>Best,<br />Rhona<br />The Supreme Collective</p>
      ${buildTscEmailFooter()}
    </div>`;
  return { subject, text, html };
};

export const buildMusicianCancellationWhatsAppVariables = (row, musician) => ({
  "1": cleanString(musician?.firstName || musician?.name?.split?.(/\s+/)?.[0] || "there"),
  "2": cleanString(row?.actTscName || row?.actName || "the act"),
  "3": formatEmailBodyDate(row?.eventDateISO),
  "4": cleanString(row?.address || row?.county || "the agreed venue"),
  "5": cleanString(row?.bookingRef || "TSC booking"),
});

const captureLine = (text, label) => {
  const match = String(text || "").match(
    new RegExp(`^${label}[ \\t]*:[ \\t]*([^\\r\\n]*)$`, "im"),
  );
  return cleanString(match?.[1]);
};

const splitImportedClientName = (value) => {
  const primaryContact = cleanString(value).split(/\s*(?:\/|&|\band\b)\s*/i)[0] || "";
  const parts = primaryContact.split(/\s+/).filter(Boolean);
  return {
    firstName: parts[0] || "",
    lastName: parts.slice(1).join(" "),
  };
};

const parseContractDate = (value) => {
  const cleaned = cleanString(value).replace(/(\d)(st|nd|rd|th)\b/gi, "$1");
  if (!cleaned) return "";
  const ukNumeric = cleaned.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if (ukNumeric) {
    const [, day, month, rawYear] = ukNumeric;
    const year = rawYear.length === 2 ? 2000 + Number(rawYear) : Number(rawYear);
    const parsed = new Date(Date.UTC(year, Number(month) - 1, Number(day), 12));
    if (
      parsed.getUTCFullYear() === year &&
      parsed.getUTCMonth() === Number(month) - 1 &&
      parsed.getUTCDate() === Number(day)
    ) {
      return parsed.toISOString().slice(0, 10);
    }
    return "";
  }
  const parsed = new Date(`${cleaned} 12:00:00 UTC`);
  return Number.isNaN(parsed.getTime()) ? "" : parsed.toISOString().slice(0, 10);
};

const parseTime = (value) => {
  const text = cleanString(value)
    .toLowerCase()
    .replace(/(\d)\.(\d{2})/g, "$1:$2");
  if (!text || text === "tbc") return "";
  const match = text.match(/(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/);
  if (!match) return "";
  let hour = Number(match[1]);
  const minute = Number(match[2] || 0);
  if (match[3] === "pm" && hour < 12) hour += 12;
  if (match[3] === "am" && hour === 12) hour = 0;
  if (hour > 23 || minute > 59) return "";
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
};

const parseMoneyLine = (text, label) => {
  const raw = captureLine(text, label);
  const match = raw.match(/(?:\b(GBP|EUR|USD)\b|([£€$]))\s*([\d,.]+)/i);
  const symbolCurrency = {
    "£": "GBP",
    "€": "EUR",
    "$": "USD",
  }[match?.[2]];
  return {
    currency: cleanString(match?.[1] || symbolCurrency).toUpperCase(),
    amount: Number(String(match?.[3] || "").replace(/,/g, "")) || 0,
  };
};

const addCalendarDays = (isoDate, days) => {
  if (!isoDate || !Number.isFinite(Number(days))) return "";
  const date = new Date(`${isoDate}T12:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return "";
  date.setUTCDate(date.getUTCDate() + Number(days));
  return date.toISOString().slice(0, 10);
};

export const mergeImportedBookingNotes = (existing, imported) => {
  const previous = String(existing || "").trim();
  const next = String(imported || "").trim();
  if (!next || previous.includes(next)) return previous;
  return [previous, next].filter(Boolean).join("\n\n");
};

export const parseEncoreBookingBundle = documents => parseEncoreBookingDocuments(documents, {
  parseDate: parseContractDate,
  parseTime,
  splitName: splitImportedClientName,
});

const parseEncoreBooking = (bookingText, acceptedEmailText = "") => parseEncoreBookingBundle([
  { text: bookingText },
  ...(acceptedEmailText ? [{ text: acceptedEmailText }] : []),
]);

const parseEntertainmentNationBooking = (contractText) => {
  const text = String(contractText || "");
  const supplierName = cleanString(
    captureLine(text, "Supplier Name") ||
      text.match(/['‘]Supplier['’]\s*\(([^)]+)\)/i)?.[1],
  ).replace(/\s+/g, " ");
  const lineup = captureLine(text, "Supplier Line-up");
  const supplierFee = Number(
    text.match(/Supplier Fees? to pay\s*:\s*£\s*([\d,.]+)/i)?.[1]?.replace(/,/g, ""),
  ) || 0;
  const clientName = captureLine(text, "Contact Name");
  const startTimeRaw = captureLine(text, "Supplier Start Time");
  const finishTimeRaw = captureLine(text, "Supplier Finish Time");

  return {
    bookerName: clientName,
    clientFirstNames: splitImportedClientName(clientName).firstName,
    clientLastName: splitImportedClientName(clientName).lastName,
    clientEmail: captureLine(text, "Contact Email"),
    clientPhone: captureLine(text, "Contact Telephone"),
    clientAddress: captureLine(text, "Contact Address"),
    bookingRef: captureLine(text, "Contract Ref"),
    eventDateISO: parseContractDate(captureLine(text, "Event Date")),
    bookingDateISO: parseContractDate(captureLine(text, "Date of Issue")),
    eventType: captureLine(text, "Event Type"),
    agent: "Entertainment Nation",
    actName: supplierName,
    actTscName: supplierName,
    address: captureLine(text, "Venue Address"),
    grossValue: supplierFee,
    commissionGross: 0,
    passThroughGross: supplierFee,
    vatRate: 0,
    invoiceCompany: "BMM",
    currency: "GBP",
    lineupSelected: lineup,
    lineupComposition: lineup
      .replace(/^\d+\s*[- ]?piece\s*(?:band)?\s*:?\s*/i, "")
      .split(/,|\band\b/i)
      .map(cleanString)
      .filter(Boolean),
    bandSize: Number(lineup.match(/(\d+)\s*[- ]?piece/i)?.[1] || 0),
    arrivalTime: parseTime(captureLine(text, "Supplier Arrival Time")),
    startTime: parseTime(startTimeRaw),
    finishTime: parseTime(finishTimeRaw),
    setupTime: captureLine(text, "Supplier Setup Time"),
    changeTime: captureLine(text, "Supplier Change Time"),
    performancePlan: captureLine(text, "Performance Plan"),
    performanceArea: captureLine(text, "Performance Area Required"),
    accounting: {
      invoiceCompany: "BMM",
      paymentStage: "",
      vatRate: 0,
      commissionGross: 0,
      commissionVat: 0,
      commissionNet: 0,
      passThroughGross: supplierFee,
      currency: "GBP",
    },
    importMetadata: {
      source: "entertainment_nation_pdf",
      contractFilename: "",
      invoiceFilename: "",
      importedAt: new Date().toISOString(),
      incompleteFields: [
        !captureLine(text, "Contact Address") && "clientAddress",
        !captureLine(text, "Venue Address") && "venueAddress",
        startTimeRaw.toLowerCase() === "tbc" && "startTime",
        finishTimeRaw.toLowerCase() === "tbc" && "finishTime",
      ].filter(Boolean),
    },
  };
};

export const parseBookingContract = (contractText, invoiceText = "") => {
  if (/Job reference\s*:|Encore Pay|encoremusicians\.com/i.test(`${contractText}\n${invoiceText}`)) {
    return parseEncoreBooking(contractText, invoiceText);
  }
  if (
    /Entertainment Nation Booking Contract/i.test(contractText) &&
    /Supplier (?:Line-up|Fees? to pay)\s*:/i.test(contractText)
  ) {
    return parseEntertainmentNationBooking(contractText);
  }

  const total = parseMoneyLine(contractText, "Total");
  const deposit = parseMoneyLine(contractText, "Deposit");
  const balance = parseMoneyLine(contractText, "Balance to pay");
  const issueDateISO = parseContractDate(captureLine(contractText, "Date of Issue"));
  const invoiceDateISO = parseContractDate(
    invoiceText.match(/\b(\d{1,2}\s+[A-Za-z]+\s+\d{4})\b/)?.[1],
  );
  const invoiceDueDateISO = parseContractDate(
    invoiceText.match(/Payment due by\s+(\d{1,2}\s+[A-Za-z]+\s+\d{4})/i)?.[1],
  );
  const contractRef = captureLine(contractText, "Contract Ref");
  const invoiceRef = cleanString(invoiceText.match(/INVOICE\s+([^\n]+)/i)?.[1]);
  const lineup = captureLine(contractText, "Artist Line-up");
  const lineupComposition = lineup
    .replace(/^\d+[- ]piece\s*/i, "")
    .replace(/^\(|\)$/g, "")
    .split(/,/) 
    .map(cleanString)
    .filter(Boolean);
  const currency = total.currency || deposit.currency || "GBP";
  const depositDueDays = Number(
    contractText.match(
      /deposit[\s\S]{0,180}?payable[\s\S]{0,120}?within\s+(\d+)\s+days/i,
    )?.[1] || 0,
  );
  const depositDueDateISO =
    invoiceDueDateISO ||
    (depositDueDays > 0 ? addCalendarDays(issueDateISO, depositDueDays) : "");

  const clientName = captureLine(contractText, "Contact Name");

  return {
    bookerName: clientName,
    clientFirstNames: splitImportedClientName(clientName).firstName,
    clientLastName: splitImportedClientName(clientName).lastName,
    clientEmail: captureLine(contractText, "Contact Email"),
    clientPhone: captureLine(contractText, "Contact Telephone"),
    clientAddress: captureLine(contractText, "Contact Address"),
    bookingRef: contractRef,
    eventDateISO: parseContractDate(captureLine(contractText, "Event Date")),
    bookingDateISO: issueDateISO,
    invoiceDateISO: invoiceDateISO || issueDateISO,
    invoiceDueDateISO,
    eventType: captureLine(contractText, "Event Type"),
    agent: "Direct",
    actName: captureLine(contractText, "Artist Name") ||
      contractText.match(/'Artist'\s*\(([^)]+)\)/i)?.[1] || "",
    actTscName: captureLine(contractText, "Artist Name") ||
      contractText.match(/'Artist'\s*\(([^)]+)\)/i)?.[1] || "",
    address: captureLine(contractText, "Venue Address"),
    grossValue: total.amount,
    commissionGross: deposit.amount,
    passThroughGross: balance.amount,
    vatRate: invoiceText ? 0.2 : 0,
    invoiceCompany: "BMM",
    currency,
    lineupSelected: lineup,
    lineupComposition,
    bandSize: Number(lineup.match(/(\d+)\s*[- ]piece/i)?.[1] || 0),
    arrivalTime: parseTime(captureLine(contractText, "Artist Arrival Time")),
    startTime: parseTime(captureLine(contractText, "Artist Start Time")),
    finishTime: parseTime(captureLine(contractText, "Artist Finish Time")),
    setupTime: captureLine(contractText, "Artist Setup Time"),
    changeTime: captureLine(contractText, "Artist Change Time"),
    performancePlan: captureLine(contractText, "Performance Plan"),
    performanceArea: captureLine(contractText, "Performance Area Required"),
    accounting: {
      invoiceCompany: "BMM",
      paymentStage: "deposit",
      vatRate: invoiceText ? 0.2 : 0,
      commissionGross: deposit.amount,
      commissionVat: invoiceText ? round2(deposit.amount / 6) : 0,
      commissionNet: invoiceText ? round2(deposit.amount * 5 / 6) : deposit.amount,
      passThroughGross: balance.amount,
      currency,
    },
    depositInvoice: {
      invoiceCompany: "BMM",
      invoiceNumber: invoiceRef,
      issueDateISO: invoiceDateISO || issueDateISO,
      dueDateISO: depositDueDateISO,
      currency,
      gross: deposit.amount,
      net: Number(invoiceText.match(/Net Total\s*([\d,.]+)/i)?.[1]?.replace(/,/g, "")) || 0,
      vat: Number(invoiceText.match(/VAT\s*([\d,.]+)\s+EUR Total/i)?.[1]?.replace(/,/g, "")) || 0,
      status: "issued",
    },
    paymentInstructions: invoiceText ? {
      bankName: "Barclays",
      accountName: invoiceText.match(/Account Holder:\s*([^\n]+)/i)?.[1]?.trim() || "",
      accountNumber: invoiceText.match(/account number\s+(\d+)/i)?.[1] || "",
      sortCode: invoiceText.match(/sort code\s+([\d-]+)/i)?.[1] || "",
      iban: invoiceText.match(/IBAN:\s*([^\s]+)/i)?.[1] || "",
      swiftBic: invoiceText.match(/SWIFTBIC:\s*([^\s]+)/i)?.[1] || "",
      paymentReference: invoiceText.match(/Payment Reference:\s*([^\n]+)/i)?.[1]?.trim() || contractRef,
      note: "Use these client-specific payment details instead of the standard invoice account.",
    } : {},
    importMetadata: {
      source: "contract_pdf",
      contractFilename: "",
      invoiceFilename: "",
      importedAt: new Date().toISOString(),
      incompleteFields: [
        !captureLine(contractText, "Contact Address") && "clientAddress",
        !captureLine(contractText, "Venue Address") && "venueAddress",
        captureLine(contractText, "Artist Start Time").toLowerCase() === "tbc" && "startTime",
        captureLine(contractText, "Artist Finish Time").toLowerCase() === "tbc" && "finishTime",
      ].filter(Boolean),
    },
  };
};

const looksLikeRealBookingRow = (row = {}) => {
  const client = cleanString(row.clientFirstNames || row["Client Name"] || row.Name);
  const agent = cleanString(row.agent || row.Source);
  const eventType = cleanString(row.eventType || row["Type of Event"]);
  const eventDate = cleanString(row.eventDateISO || row["Event Date"]);
  const gross = toNumber(row.grossValue || row["Subtotal (after deposit taken) / Balance"]);
  const commission = toNumber(row.commissionGross || row["Musican Fee on gig"]);

  const clientLower = client.toLowerCase();
  const agentLower = agent.toLowerCase();
  const eventTypeLower = eventType.toLowerCase();

  if (!client && !eventDate && !gross && !commission) return false;

  if (
    clientLower === "name" ||
    agentLower === "source" ||
    eventTypeLower === "type of event" ||
    gross === 0 && commission === 0 && !eventDate
  ) {
    return false;
  }

  if (/^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|marketing)$/i.test(client)) {
    return false;
  }

return Boolean(client && eventDate && (gross || commission));
};

const normaliseDate = (value) => {
  const raw = cleanString(value);
  if (!raw) return "";

  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;

  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return "";

  return d.toISOString().slice(0, 10);
};

const calcVatFromVatInclusiveGross = (gross, vatRate = 0.2) => {
  const g = round2(gross);
  const r = Number(vatRate ?? 0.2);
  const vat = round2(g * (r / (1 + r)));
  const net = round2(g - vat);
  return { vat, net };
};

const escapeRegex = (value = "") =>
  String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const isValidObjectId = (value) =>
  mongoose.Types.ObjectId.isValid(String(value || ""));

const normaliseAssignedMusician = (value = {}) => {
  if (!value) return null;

  if (typeof value === "string") {
    const text = value.trim();
    if (!text) return null;

    const objectIdMatch = text.match(/[0-9a-fA-F]{24}/);
    const emailMatch = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
    const cleanedName = text
      .replace(/[<(].*?[>)]/g, "")
      .replace(/[0-9a-fA-F]{24}/g, "")
      .trim();

    return {
      ...(isValidObjectId(objectIdMatch?.[0])
        ? { musicianId: new mongoose.Types.ObjectId(objectIdMatch[0]) }
        : {}),
      name: cleanedName || text,
      email: emailMatch?.[0]?.toLowerCase() || "",
      source: "manual",
    };
  }

  const rawId = String(
    value?.musicianId || value?.userId || value?._id || value?.id || "",
  ).trim();
  const firstName = String(value?.firstName || value?.firstname || "").trim();
  const lastName = String(value?.lastName || value?.lastname || "").trim();
  const name = String(
    value?.name || value?.fullName || [firstName, lastName].filter(Boolean).join(" ") || "",
  ).trim();
  const email = String(value?.email || value?.userEmail || value?.emailAddress || "")
    .trim()
    .toLowerCase();

  if (!rawId && !name && !email) return null;

  return {
    ...(isValidObjectId(rawId)
      ? { musicianId: new mongoose.Types.ObjectId(rawId) }
      : {}),
    name,
    firstName,
    lastName,
    email,
    phone: String(value?.phone || value?.phoneNumber || "").trim(),
    role: String(value?.role || value?.position || value?.instrument || "").trim(),
    instrument: String(value?.instrument || value?.role || "").trim(),
    duties: Array.from(
      new Set(
        (Array.isArray(value?.duties) ? value.duties : [])
          .map((duty) => String(duty || "").trim())
          .filter(Boolean),
      ),
    ),
    status: value?.status || "confirmed",
    roleSlotId: String(value?.roleSlotId || "").trim(),
    originalBandMemberId: isValidObjectId(value?.originalBandMemberId)
      ? new mongoose.Types.ObjectId(value.originalBandMemberId)
      : null,
    candidateSource: String(value?.candidateSource || "").trim(),
    offerRequestId: String(value?.offerRequestId || "").trim(),
    offeredAt: value?.offeredAt || null,
    respondedAt: value?.respondedAt || null,
    acceptedAt: value?.acceptedAt || null,
    declinedAt: value?.declinedAt || null,
    withdrawnAt: value?.withdrawnAt || null,
    deputyJobId: isValidObjectId(value?.deputyJobId)
      ? new mongoose.Types.ObjectId(value.deputyJobId)
      : null,
    fee: Number(value?.fee || value?.baseFee || 0),
    currency: String(value?.currency || value?.feeCurrency || "GBP").trim().toUpperCase(),
    travelFee: Number(value?.travelFee || 0),
    totalFee: Number(value?.totalFee || value?.fee || value?.baseFee || 0),
    paymentStatus: value?.paymentStatus || "not_due",
    notes: String(value?.notes || ""),
    source: value?.source || "manual",
  };
};

const normaliseAssignedMusicians = (value = []) => {
  const arr = Array.isArray(value) ? value : String(value || "").split(/\n|,/);
  const seen = new Set();

  return arr
    .map(normaliseAssignedMusician)
    .filter(Boolean)
    .filter((member) => {
      const identity = String(
        member.musicianId || member.email || member.name || "",
      )
        .trim()
        .toLowerCase();
      const key = member.roleSlotId
        ? `slot:${member.roleSlotId}`
        : `${identity}|role:${String(member.role || member.instrument || "")
            .trim()
            .toLowerCase()}`;
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
};

const getRowAssignedMusicians = (row = {}) => {
  const source = row && typeof row === "object" ? row : {};

  return normaliseAssignedMusicians(
    [
      source.assignedMusicians,
      source.bookingMusicians,
      source.bandLineup,
      source.bookingDetails?.assignedMusicians,
      source.actsSummary?.[0]?.assignedMusicians,
    ].find((items) => Array.isArray(items) && items.length) || [],
  );
};

export const resolveBookingAssignmentsForUpsert = ({
  payload = {},
  existingBooking = {},
  existingBoardRow = {},
} = {}) => {
  const incoming = [
    payload.assignedMusicians,
    payload.bookingMusicians,
    payload.bandLineup,
    payload.bookingDetails?.assignedMusicians,
  ].find((items) => Array.isArray(items) && items.length);

  if (incoming) return normaliseAssignedMusicians(incoming);

  // Clearing an accepted lineup is destructive and must be an explicit action,
  // never a side effect of a manual edit or contract/PDF re-import.
  if (payload.replaceAssignedMusicians === true) return [];

  return mergeAssignedMusicianLists(
    getRowAssignedMusicians(existingBooking),
    getRowAssignedMusicians(existingBoardRow),
  );
};

const mergeAssignedMusicianLists = (...lists) =>
  normaliseAssignedMusicians(
    lists.flatMap((items) => (Array.isArray(items) ? items : [])),
  );

const toObjectIdString = (value) => {
  try {
    if (!value) return "";
    if (typeof value === "string") return value;
    if (value?.toString) return value.toString();
    return "";
  } catch {
    return "";
  }
};

const isoDateOnly = (value) => {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toISOString().slice(0, 10);
};

const SITE_AUTOMATIONS_ENABLED_KEYS = [
  "siteAutomationsEnabled",
  "site_automations_enabled",
  "Site Automations Enabled",
  "Site automations enabled",
  "Website Automations Enabled",
];

export const parseSiteAutomationsEnabled = (value) => {
  if (value === true || value === false) return value;
  if (value === null || value === undefined) return undefined;

  const normalized = String(value).trim().toLowerCase();
  if (!normalized) return undefined;

  if (["false", "0", "no", "off", "disabled"].includes(normalized)) {
    return false;
  }
  if (["true", "1", "yes", "on", "enabled"].includes(normalized)) {
    return true;
  }

  return undefined;
};

export const readSiteAutomationsEnabled = (source = {}) => {
  for (const key of SITE_AUTOMATIONS_ENABLED_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
    const parsed = parseSiteAutomationsEnabled(source[key]);
    if (parsed !== undefined) return parsed;
  }
  return undefined;
};

export const resolveSiteAutomationsEnabled = ({
  requestedValue,
  existingBooking,
  existingBoardRow,
} = {}) => {
  if (
    existingBooking?.siteAutomationsEnabled === false ||
    existingBoardRow?.siteAutomationsEnabled === false
  ) {
    return false;
  }
  return parseSiteAutomationsEnabled(requestedValue);
};

export const isSiteAutomationEnabled = (row) =>
  row?.siteAutomationsEnabled !== false;

export const mergeSiteAutomationsEnabled = (...rows) =>
  rows.every(isSiteAutomationEnabled);

export const buildLinkedBookingAutomationConditions = (row = {}) => {
  const linkedBookingIds = Array.from(
    new Set(
      [row.bookingId, row.sourceBookingId]
        .map(toObjectIdString)
        .filter(isValidObjectId),
    ),
  );

  return [
    ...(linkedBookingIds.length
      ? [{ _id: { $in: linkedBookingIds } }]
      : []),
    ...(cleanString(row.bookingRef)
      ? [{ bookingId: cleanString(row.bookingRef) }]
      : []),
    ...(cleanString(row.sessionId)
      ? [{ sessionId: cleanString(row.sessionId) }]
      : []),
  ];
};

export const buildLinkedBookingAutomationUpdate = (row, value) => {
  const siteAutomationsEnabled = parseSiteAutomationsEnabled(value);
  if (siteAutomationsEnabled === undefined) return null;

  const conditions = buildLinkedBookingAutomationConditions(row);
  if (!conditions.length) return null;

  return {
    filter: { $or: conditions },
    update: { $set: { siteAutomationsEnabled } },
  };
};

const mirrorSiteAutomationSettingToLinkedBookings = async (row, value) => {
  const operation = buildLinkedBookingAutomationUpdate(row, value);
  if (!operation) return null;
  return Booking.updateMany(operation.filter, operation.update);
};


const normaliseImportRow = (item = {}) => {
  const grossValue = toNumber(
    item.grossValue ?? item.gross ?? item.total ?? item.bookingTotal,
  );

  const commissionGross = toNumber(
    item.commissionGross ?? item.commission ?? item.deposit ?? item.depositPaid,
  );

  const passThroughGross = toNumber(
    item.passThroughGross ?? item.bandFee ?? item.hold ?? item.balanceDue,
  );

  const vatRate = Number(item.vatRate ?? 0.2);

  const { vat: commissionVat, net: commissionNet } =
    calcVatFromVatInclusiveGross(commissionGross, vatRate);

  const bookingRef = cleanString(
    item.bookingRef || item.ref || item.reference || item.bookingId,
  );

  const assignedMusicians = normaliseAssignedMusicians(
    item.assignedMusicians || item.bookingMusicians || item.bandLineup || item.musicians,
  );
  const siteAutomationsEnabled = readSiteAutomationsEnabled(item);

  return {
    bookingRef,
    invoiceCompany: cleanString(item.invoiceCompany || item.invoice_company || "BMM").toUpperCase() === "BMM" ? "BMM" : "TSC",
    bookerName: cleanString(item.bookerName || item.clientName),
    clientFirstNames: cleanString(
      item.clientFirstNames || item.clientName || item.bookerName,
    ),
    eventDateISO: cleanString(
      item.eventDateISO || item.eventDate || item.date,
    ).slice(0, 10),
    enquiryDateISO: cleanString(item.enquiryDateISO || item.enquiryDate).slice(
      0,
      10,
    ),
    bookingDateISO: cleanString(item.bookingDateISO || item.bookingDate).slice(
      0,
      10,
    ),
    songSuggestionsDueDateISO: cleanString(item.songSuggestionsDueDateISO).slice(0, 10),
    agent: normaliseAgent(item.agent),
    clientEmails: item.clientEmail
      ? [{ email: cleanString(item.clientEmail) }]
      : Array.isArray(item.clientEmails)
        ? item.clientEmails
        : [],
    clientAddress: cleanString(item.clientAddress),
    eventType: cleanString(item.eventType),
    actName: cleanString(item.actName),
    actTscName: cleanString(item.actTscName || item.actName),
    address: cleanString(item.address || item.venueAddress || item.venue),
    county: cleanString(item.county),
    grossValue,
    ...(item.originalBookingTotal != null ? { originalBookingTotal: Number(item.originalBookingTotal) } : {}),
    netCommission: 0,
    bandSize: toNumber(item.bandSize),
    lineupSelected: cleanString(item.lineupSelected || item.lineup),
    lineupId: item.lineupId || "",
    lineupMode: item.lineupMode || "standard",
    lineupSlots: item.lineupSlots || [],
    lineupComposition: Array.isArray(item.lineupComposition)
      ? item.lineupComposition
      : [],
    assignedMusicians,
    bookingMusicians: assignedMusicians,
    bandLineup: assignedMusicians,
    arrivalTime: cleanString(item.arrivalTime),
    finishTime: cleanString(item.finishTime),
    payments: {
      depositAmount: toNumber(item.depositAmount ?? item.depositPaid),
      depositChargedAmount: toNumber(
        item.depositChargedAmount ?? item.depositPaid,
      ),
      balancePaymentReceived: Boolean(item.balancePaymentReceived),
      bandPaymentsSent: Boolean(item.bandPaymentsSent),
    },
    accounting: {
      invoiceCompany: cleanString(item.invoiceCompany || item.invoice_company || "BMM").toUpperCase() === "BMM" ? "BMM" : "TSC",
      paymentStage: "",
      vatRate,
      commissionGross,
      commissionVat,
      commissionNet,
      passThroughGross:
        passThroughGross || Math.max(grossValue - commissionGross, 0),
      currency: "GBP",
    },
    bookingDetails: {
      eventType: cleanString(item.eventType),
      evening: { sets: [] },
      djServicesBooked: Boolean(item.djServicesBooked),
      assignedMusicians,
    },
    ...(siteAutomationsEnabled !== undefined
      ? { siteAutomationsEnabled }
      : {}),
    allocation: { status: "in_progress" },
    review: { requestedCount: 0, received: false },
    source: "bulk_import",
    updatedAt: new Date(),
  };
};

const calcDepositFromGross = (grossValue) => {
  const gross = Number(grossValue || 0);
  if (!gross) return 0;
  const n = Math.ceil((gross - 50) * 0.2) + 50;
  return n > 0 ? n : 0;
};

const isPlainObject = (value) => {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
};

const mergeDeep = (target, source) => {
  if (!isPlainObject(target) || !isPlainObject(source)) {
    return source;
  }

  const out = { ...target };

  for (const [key, value] of Object.entries(source)) {
    if (Array.isArray(value)) {
      out[key] = value;
    } else if (isPlainObject(value) && isPlainObject(target[key])) {
      out[key] = mergeDeep(target[key], value);
    } else {
      out[key] = value;
    }
  }

  return out;
};

export const linkedBookingBoardLinkPatch = (body = {}) => ({
  ...(body.eventSheetLink !== undefined
    ? { eventSheetLink: String(body.eventSheetLink || "").trim() }
    : {}),
  ...(body.draftSetlistLink !== undefined
    ? { draftSetlistLink: String(body.draftSetlistLink || "").trim() }
    : {}),
  ...(body.whatsappGroupLink !== undefined
    ? { whatsappGroupLink: String(body.whatsappGroupLink || "").trim() }
    : {}),
});

export const protectBookingAssignmentPatch = (body = {}) => {
  const patch = {
    ...body,
    ...(isPlainObject(body.bookingDetails)
      ? { bookingDetails: { ...body.bookingDetails } }
      : {}),
  };
  if (patch.replaceAssignedMusicians === true) return patch;

  ["assignedMusicians", "bookingMusicians", "bandLineup"].forEach((field) => {
    if (Array.isArray(patch[field]) && patch[field].length === 0) delete patch[field];
  });
  if (
    isPlainObject(patch.bookingDetails) &&
    Array.isArray(patch.bookingDetails.assignedMusicians) &&
    patch.bookingDetails.assignedMusicians.length === 0
  ) {
    delete patch.bookingDetails.assignedMusicians;
  }
  return patch;
};

const sanitizeBookingPatch = (body = {}) => {
  const patch = protectBookingAssignmentPatch(body);

  delete patch._id;
  delete patch.createdAt;
  delete patch.updatedAt;
  delete patch.__v;
  delete patch.sourceBookingId;
  delete patch.boardRowId;
  delete patch.bookingRef;
  delete patch.sessionId;
  delete patch.replaceAssignedMusicians;

  if (Object.prototype.hasOwnProperty.call(patch, "siteAutomationsEnabled")) {
    const siteAutomationsEnabled = parseSiteAutomationsEnabled(
      patch.siteAutomationsEnabled,
    );
    if (siteAutomationsEnabled === undefined) {
      delete patch.siteAutomationsEnabled;
    } else {
      patch.siteAutomationsEnabled = siteAutomationsEnabled;
    }
  }

  if (patch.totals && isPlainObject(patch.totals)) {
    patch.totals = { ...patch.totals };
    // A partial totals edit must not erase the existing contract or payments.
    for (const field of ["fullAmount", "depositAmount", "chargedAmount"]) {
      if (Object.prototype.hasOwnProperty.call(patch.totals, field)) {
        patch.totals[field] = Number(patch.totals[field] || 0) || 0;
      }
    }
  }

  if (patch.amount != null) {
    patch.amount = Number(patch.amount || 0) || 0;
  }

  if (patch.fee != null) {
    patch.fee = Number(patch.fee || 0) || 0;
  }

  if (patch.balanceAmountPence != null) {
    patch.balanceAmountPence = Number(patch.balanceAmountPence || 0) || 0;
  }

  if (patch.performanceTimes && isPlainObject(patch.performanceTimes)) {
    patch.performanceTimes = { ...patch.performanceTimes };
  }

  if (patch.bookingDetails && isPlainObject(patch.bookingDetails)) {
    patch.bookingDetails = { ...patch.bookingDetails };
  }

  if (Array.isArray(patch.actsSummary)) {
    patch.actsSummary = patch.actsSummary.map((act) => ({ ...act }));
  }

  if (Array.isArray(patch.assignedMusicians)) {
    patch.assignedMusicians = normaliseAssignedMusicians(patch.assignedMusicians);
  }

  if (Array.isArray(patch.bookingMusicians)) {
    patch.bookingMusicians = normaliseAssignedMusicians(patch.bookingMusicians);
  }

  if (Array.isArray(patch.bandLineup)) {
    patch.bandLineup = normaliseAssignedMusicians(patch.bandLineup);
  }

  if (patch.accounting && isPlainObject(patch.accounting)) {
    const requestedVatRate = Number(patch.accounting.vatRate ?? 0.2);
    patch.accounting = {
      ...patch.accounting,
      invoiceCompany:
        String(patch.accounting.invoiceCompany || patch.invoiceCompany || "TSC")
          .trim()
          .toUpperCase() === "BMM"
          ? "BMM"
          : "TSC",
      vatRate: Number.isFinite(requestedVatRate) ? requestedVatRate : 0.2,

      commissionGross: Number(patch.accounting.commissionGross || 0) || 0,

      commissionVat: Number(patch.accounting.commissionVat || 0) || 0,

      commissionNet: Number(patch.accounting.commissionNet || 0) || 0,

      passThroughGross: Number(patch.accounting.passThroughGross || 0) || 0,

      currency: String(patch.accounting.currency || "GBP"),

      paymentStage: String(patch.accounting.paymentStage || ""),
    };
  }

  return patch;
};

export const applyBookingPatch = async (bookingDoc, rawPatch = {}) => {
  const patch = sanitizeBookingPatch(normaliseBespokeLineup(rawPatch));
  // Imported bookings can store the contract value in amount without a payment.
  // Only legacy records with a confirmed payment may use it as a charge.
  const legacyCharge = isEncoreBooking(bookingDoc) ? 0
    : bookingDoc.payment === true || bookingDoc.paymentStatus === "paid"
      ? bookingDoc.amount : undefined;
  const previousGross = Number(bookingDoc?.totals?.fullAmount ?? bookingDoc?.amount ?? bookingDoc?.fee ?? 0) || 0;
  const previousCharged = Number(bookingDoc?.totals?.chargedAmount ?? legacyCharge ?? bookingDoc?.totals?.depositAmount ?? 0) || 0;
  const previouslyPaid = bookingDoc.balancePaid === true || bookingDoc.balanceStatus === "paid" || bookingDoc?.totals?.balancePaid === true;

  const requestedEventDate = patch.eventDateISO || patch.eventDate || patch.date;
  if (requestedEventDate !== undefined) {
    const dateOnly = String(requestedEventDate || "").slice(0, 10);
    const parsedDate = /^\d{4}-\d{2}-\d{2}$/.test(dateOnly)
      ? new Date(`${dateOnly}T00:00:00.000Z`)
      : null;
    bookingDoc.eventDate = parsedDate;
    bookingDoc.date = parsedDate;
  }

  if (patch.bookingDateISO !== undefined) {
    const dateOnly = String(patch.bookingDateISO || "").slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(dateOnly)) {
      bookingDoc.bookingDate = new Date(`${dateOnly}T00:00:00.000Z`);
    }
  }

  const scalarFields = [
    "agent",
    "clientAddress",
    "county",
    "lineupSelected",
    "lineupMode",
    "lineupId",
    "bandSize",
    "arrivalTime",
    "finishTime",
    "actName",
    "actTscName",
    "songSuggestionsDueDateISO",
    "siteAutomationsEnabled",
    "whatsappGroupLink",
  ];
  scalarFields.forEach((field) => {
    if (
      patch[field] !== undefined &&
      bookingDoc.constructor?.schema?.path(field)
    ) {
      bookingDoc[field] = patch[field];
    }
  });

  if (patch.musicianCancellationPolicy !== undefined) {
    bookingDoc.musicianCancellationPolicy = normaliseMusicianCancellationPolicy(patch.musicianCancellationPolicy);
  }

  if (Array.isArray(patch.lineupComposition)) {
    bookingDoc.lineupComposition = patch.lineupComposition
      .map((role) => String(role || "").trim())
      .filter(Boolean);
  }

  if (patch.songSuggestionsDueDateISO !== undefined) {
    const songSuggestionsDueDateISO = String(
      patch.songSuggestionsDueDateISO || "",
    ).slice(0, 10);
    bookingDoc.songSuggestionsDueDateISO = songSuggestionsDueDateISO;
    bookingDoc.bookingDetails = mergeDeep(bookingDoc.bookingDetails || {}, {
      songSuggestionsDueDateISO,
    });
  }

  if (patch.clientEmail !== undefined || patch.userEmail !== undefined) {
    const email = String(patch.clientEmail || patch.userEmail || "").trim();
    bookingDoc.clientEmail = email;
    bookingDoc.userEmail = email;
  }

  if (patch.clientFirstNames !== undefined || patch.clientName !== undefined || patch.bookerName !== undefined) {
    bookingDoc.clientName = String(patch.clientFirstNames || patch.clientName || patch.bookerName || "").trim();
  }

  if (patch.totals && isPlainObject(patch.totals)) {
    bookingDoc.totals = mergeDeep(
      bookingDoc.totals?.toObject
        ? bookingDoc.totals.toObject()
        : bookingDoc.totals || {},
      patch.totals,
    );
  }

  if (patch.performanceTimes && isPlainObject(patch.performanceTimes)) {
    bookingDoc.performanceTimes = mergeDeep(
      bookingDoc.performanceTimes?.toObject
        ? bookingDoc.performanceTimes.toObject()
        : bookingDoc.performanceTimes || {},
      patch.performanceTimes,
    );
  }

  if (patch.bookingDetails && isPlainObject(patch.bookingDetails)) {
    bookingDoc.bookingDetails = mergeDeep(
      bookingDoc.bookingDetails || {},
      patch.bookingDetails,
    );
  }

  if (Array.isArray(patch.actsSummary)) {
    bookingDoc.actsSummary = patch.actsSummary;
  }
  if (patch.lineupMode === "bespoke" && Array.isArray(patch.lineupSlots)) {
    bookingDoc.lineupSlots = patch.lineupSlots;
    bookingDoc.actsSummary = (bookingDoc.actsSummary || []).map((summary, index) => index === 0
      ? updateBespokeSummary(summary.toObject ? summary.toObject() : summary, patch)
      : summary);
  }


  if (Array.isArray(patch.assignedMusicians)) {
    bookingDoc.assignedMusicians = patch.assignedMusicians;
  }

  if (Array.isArray(patch.bookingMusicians)) {
    bookingDoc.bookingMusicians = patch.bookingMusicians;
  }

  if (Array.isArray(patch.bandLineup)) {
    bookingDoc.bandLineup = patch.bandLineup;
  }

  if (patch.notes !== undefined) {
    bookingDoc.notes = patch.notes;
  }

  if (patch.eventType !== undefined) {
    bookingDoc.eventType = String(patch.eventType || "").trim();
    bookingDoc.bookingDetails = mergeDeep(bookingDoc.bookingDetails || {}, {
      eventType: bookingDoc.eventType,
    });
  }

  if (patch.amount !== undefined) {
    bookingDoc.amount = patch.amount;
  }

  if (patch.fee !== undefined) {
    bookingDoc.fee = patch.fee;
  }

  if (patch.balanceAmountPence !== undefined) {
    bookingDoc.balanceAmountPence = patch.balanceAmountPence;
  }

  const gross =
    Number(
      bookingDoc?.totals?.fullAmount ??
        bookingDoc?.amount ??
        bookingDoc?.fee ??
        0,
    ) || 0;

  const deposit = Number(bookingDoc?.totals?.depositAmount || 0) || 0;

  const charged =
    Number(
      bookingDoc?.totals?.chargedAmount ?? legacyCharge ?? deposit ?? 0,
    ) || 0;

  const computedBalance = Math.max(0, gross - charged);
  // An existing manual/bank settlement is still valid after a non-financial
  // edit. A missing/zero price alone must never manufacture a paid status.
  const isPaid = (previouslyPaid && gross === previousGross && charged === previousCharged)
    || (gross > 0 && computedBalance <= 0.01);
  const outstanding = isPaid ? 0 : computedBalance;

  bookingDoc.totals = {
    ...(bookingDoc.totals?.toObject
      ? bookingDoc.totals.toObject()
      : bookingDoc.totals || {}),
    fullAmount: gross,
    depositAmount: deposit,
    chargedAmount: charged,
    remainingAmount: outstanding,
    outstandingBalance: outstanding,
    balancePaid: isPaid,
  };

  if (patch.accounting && isPlainObject(patch.accounting)) {
    bookingDoc.accounting = mergeDeep(
      bookingDoc.accounting || {},
      patch.accounting,
    );
  }

  if (patch.invoiceCompany || patch.accounting?.invoiceCompany) {
    bookingDoc.invoiceCompany =
      String(patch.invoiceCompany || patch.accounting?.invoiceCompany || "TSC")
        .trim()
        .toUpperCase() === "BMM"
        ? "BMM"
        : "TSC";
  }
  bookingDoc.balanceAmountPence = Math.round(outstanding * 100);
  bookingDoc.balancePaid = isPaid;
  if (!isPaid && bookingDoc.balanceStatus === "paid") {
    bookingDoc.balanceStatus = bookingDoc.balanceInvoiceUrl ? "sent" : "scheduled";
  }

  await bookingDoc.save();
  return bookingDoc;
};

const hasContractLink = (row) => {
  const url =
    row?.contractUrl ||
    row?.pdfUrl ||
    row?.contract?.url ||
    row?.contract?.href ||
    "";
  return Boolean(String(url || "").trim());
};

const hasEventSheetContent = (row) => {
  return Boolean(
    row?.eventSheet?.submitted ||
    (row?.eventSheet?.answers && Object.keys(row.eventSheet.answers).length) ||
    (row?.eventSheet?.complete && Object.keys(row.eventSheet.complete).length),
  );
};

const getRowClientEmail = (row) => {
  if (Array.isArray(row?.clientEmails) && row.clientEmails.length) {
    return String(row.clientEmails.find((e) => e?.email)?.email || "")
      .trim()
      .toLowerCase();
  }
  return String(
    row?.clientEmail || row?.userAddress?.email || row?.userEmail || "",
  )
    .trim()
    .toLowerCase();
};

const getRowClientName = (row) => {
  return String(
    row?.clientFirstNames ||
      row?.clientName ||
      row?.bookerName ||
      [row?.userAddress?.firstName, row?.userAddress?.lastName]
        .filter(Boolean)
        .join(" ") ||
      "",
  )
    .trim()
    .toLowerCase();
};

const getRowActKey = (row) => {
  return String(
    row?.actTscName ||
      row?.actName ||
      row?.actsSummary?.[0]?.tscName ||
      row?.actsSummary?.[0]?.actName ||
      row?.actsSummary?.[0]?.name ||
      row?.actId ||
      row?.act ||
      "",
  )
    .trim()
    .toLowerCase();
};

const getRowEventDateKey = (row) => {
  return String(
    row?.eventDateISO ||
      isoDateOnly(row?.date || row?.eventDate || row?.bookingDate) ||
      "",
  ).slice(0, 10);
};

export const getCanonicalBookingKey = (row) => {
  // Prefer the normalized human reference. Core and board copies can have
  // different session ids, but they share this booking reference.
  const bookingRef = String(row?.bookingRef || "")
    .trim()
    .toLowerCase();
  if (bookingRef) return `booking:${bookingRef}`;

  const sessionId = String(row?.sessionId || "")
    .trim()
    .toLowerCase();
  if (sessionId) return `session:${sessionId}`;

  // As a final identifier fallback, core bookings may still expose their
  // human reference as bookingId. Board rows normally expose an ObjectId here.
  const bookingId = String(row?.bookingId || "").trim().toLowerCase();
  if (bookingId) return `booking:${bookingId}`;

  const email = getRowClientEmail(row);
  const dateKey = getRowEventDateKey(row);
  const actKey = getRowActKey(row);
  const nameKey = getRowClientName(row);
  return `fallback:${email}|${dateKey}|${actKey}|${nameKey}`;
};

const scoreRowCompleteness = (row) => {
  const gross =
    Number(
      row?.grossValue ||
        row?.totals?.fullAmount ||
        row?.amount ||
        row?.fee ||
        0,
    ) || 0;
  const deposit =
    Number(
      row?.payments?.depositChargedAmount ??
        row?.payments?.depositAmount ??
        row?.totals?.depositAmount ??
        row?.depositAmount ??
        0,
    ) || 0;

  return [
    hasContractLink(row),
    hasEventSheetContent(row),
    Boolean(gross),
    Boolean(deposit),
    Boolean(getRowClientEmail(row)),
    Boolean(getRowClientName(row)),
    Boolean(getRowActKey(row)),
    Boolean(getRowEventDateKey(row)),
    Boolean(row?.eventType),
    Boolean(row?.address || row?.venueAddress || row?.venue),
    Boolean(row?.lineupSelected || row?.actsSummary?.[0]?.lineupLabel),
    Boolean(
      row?.performanceTimes?.startTime ||
      row?.performanceTimes?.arrivalTime ||
      row?.arrivalTime,
    ),
  ].filter(Boolean).length;
};

export const mergeRowData = (preferred, secondary) => {
  if (!preferred) return secondary;
  if (!secondary) return preferred;

  // When the same booking exists in the core bookings collection and on the
  // board, keep the deliberately selected automation recipient. A board row
  // marked as the agent/planner is authoritative over the end-client details
  // retained on the original booking.
  const preferredRole = cleanString(preferred?.contactRole);
  const secondaryRole = cleanString(secondary?.contactRole);
  const contactSource = preferredRole === "agent"
    ? preferred
    : secondaryRole === "agent"
      ? secondary
      : preferred;
  const contactFallback = contactSource === preferred ? secondary : preferred;
  const boardSource = preferred?.bookingBoardItemId
    ? preferred
    : secondary?.bookingBoardItemId
      ? secondary
      : null;

  return {
    ...secondary,
    ...preferred,
    _id: preferred?._id || secondary?._id,
    bookingBoardItemId:
      preferred?.bookingBoardItemId || secondary?.bookingBoardItemId,
    sourceBookingId: preferred?.sourceBookingId || secondary?.sourceBookingId,
    bookingRef: preferred?.bookingRef || secondary?.bookingRef,
    bookingId: preferred?.bookingId || secondary?.bookingId,
    // Either source may be the richer/preferred record. An explicit false on
    // either copy must survive the merge so an opted-out booking never appears
    // eligible because the other (possibly legacy) copy omitted the field.
    siteAutomationsEnabled: mergeSiteAutomationsEnabled(preferred, secondary),
    allocationHolds: boardSource?.allocationHolds || preferred?.allocationHolds || secondary?.allocationHolds || [],
    invoiceCompany:
      preferred?.invoiceCompany ||
      preferred?.accounting?.invoiceCompany ||
      secondary?.invoiceCompany ||
      secondary?.accounting?.invoiceCompany ||
      "TSC",
    sessionId: preferred?.sessionId || secondary?.sessionId,
    contactRole: contactSource?.contactRole || contactFallback?.contactRole || "direct_client",
    clientFirstNames:
      contactSource?.clientFirstNames || contactFallback?.clientFirstNames,
    clientName: contactSource?.clientName || contactFallback?.clientName,
    clientEmails:
      Array.isArray(contactSource?.clientEmails) && contactSource.clientEmails.length
        ? contactSource.clientEmails
        : contactFallback?.clientEmails,
    clientEmail: contactSource?.clientEmail || contactFallback?.clientEmail,
    clientAddress: contactSource?.clientAddress || contactFallback?.clientAddress,
    userEmail: contactSource?.userEmail || contactFallback?.userEmail,
    eventDateISO: preferred?.eventDateISO || secondary?.eventDateISO,
    enquiryDateISO: preferred?.enquiryDateISO || secondary?.enquiryDateISO,
    bookingDateISO: preferred?.bookingDateISO || secondary?.bookingDateISO,
    songSuggestionsDueDateISO:
      boardSource
        ? cleanString(boardSource.songSuggestionsDueDateISO)
        : preferred?.songSuggestionsDueDateISO || secondary?.songSuggestionsDueDateISO,
    invoiceDueDateISO:
      boardSource
        ? cleanString(boardSource.invoiceDueDateISO)
        : preferred?.invoiceDueDateISO || secondary?.invoiceDueDateISO,
    clientDeadlinePolicy:boardSource?.clientDeadlinePolicy || preferred?.clientDeadlinePolicy,
    clientDeadlineISO:boardSource?.clientDeadlineISO || preferred?.clientDeadlineISO,
    secureClientUploads:boardSource?.secureClientUploads || preferred?.secureClientUploads,
    introEmailSentAt:
      boardSource?.introEmailSentAt
      || preferred?.introEmailSentAt
      || secondary?.introEmailSentAt
      || null,
    introEmailSentTo:
      cleanString(boardSource?.introEmailSentTo)
      || cleanString(preferred?.introEmailSentTo)
      || cleanString(secondary?.introEmailSentTo),
    introEmailMessageId:
      cleanString(boardSource?.introEmailMessageId)
      || cleanString(preferred?.introEmailMessageId)
      || cleanString(secondary?.introEmailMessageId),
    originalBookingTotal: boardSource?.originalBookingTotal ?? preferred?.originalBookingTotal ?? secondary?.originalBookingTotal,
    grossValue:
      Number(preferred?.grossValue || 0) ||
      Number(secondary?.grossValue || 0) ||
      0,
    netCommission:
      Number(preferred?.netCommission || 0) ||
      Number(secondary?.netCommission || 0) ||
      0,
    eventType: preferred?.eventType || secondary?.eventType,
    // The Booking Board copy is authoritative for the manually selected
    // booking source. Otherwise a legacy core booking with no stored agent
    // can turn Entertainment Nation back into Direct after a refresh.
    agent: normaliseAgent(
      (boardSource && boardSource.agent) ||
        preferred?.agent ||
        secondary?.agent,
    ),
    // The Booking Board's ACT field is the contracted/booked band name. Keep
    // it authoritative even when the richer website booking wins the merge.
    actName:
      (boardSource && cleanString(boardSource.actName))
      || preferred?.actName
      || secondary?.actName,
    actTscName:
      (boardSource && cleanString(boardSource.actTscName))
      || preferred?.actTscName
      || secondary?.actTscName,
    // The board stores the contracted event venue. A core website booking may
    // otherwise fall back to userAddress, which is the client's billing/home
    // address and must never replace the venue on the Booking Board.
    address:
      (boardSource && cleanString(boardSource.address)) ||
      preferred?.address ||
      secondary?.address,
    county:
      (boardSource && cleanString(boardSource.county)) ||
      preferred?.county ||
      secondary?.county,
    venue: preferred?.venue || secondary?.venue,
    venueAddress: preferred?.venueAddress || secondary?.venueAddress,
    lineupSelected: preferred?.lineupSelected || secondary?.lineupSelected,
    lineupComposition:
      Array.isArray(preferred?.lineupComposition) &&
      preferred.lineupComposition.length
        ? preferred.lineupComposition
        : secondary?.lineupComposition,
    assignedMusicians: mergeAssignedMusicianLists(
      secondary?.assignedMusicians,
      preferred?.assignedMusicians,
    ),
    bookingMusicians: mergeAssignedMusicianLists(
      secondary?.bookingMusicians,
      preferred?.bookingMusicians,
    ),
    bandLineup: mergeAssignedMusicianLists(
      secondary?.bandLineup,
      preferred?.bandLineup,
    ),
    arrivalTime: preferred?.arrivalTime || secondary?.arrivalTime,
    finishTime: preferred?.finishTime || secondary?.finishTime,
    bookingDetails: {
      ...(secondary?.bookingDetails || {}),
      ...(preferred?.bookingDetails || {}),
      assignedMusicians: mergeAssignedMusicianLists(
        secondary?.bookingDetails?.assignedMusicians,
        secondary?.assignedMusicians,
        preferred?.bookingDetails?.assignedMusicians,
        preferred?.assignedMusicians,
      ),
    },
    payments:
      Array.isArray(preferred?.payments) && preferred.payments.length
        ? preferred.payments
        : secondary?.payments,
    depositInvoice:
      preferred?.depositInvoice?.gross
        ? preferred.depositInvoice
        : secondary?.depositInvoice,
    paymentInstructions:
      preferred?.paymentInstructions?.iban ||
      preferred?.paymentInstructions?.accountNumber
        ? preferred.paymentInstructions
        : secondary?.paymentInstructions,
    balancePaid: Boolean(preferred?.balancePaid ?? secondary?.balancePaid),
    bandPaymentsSent: Boolean(
      preferred?.bandPaymentsSent ?? secondary?.bandPaymentsSent,
    ),

    paymentLink:
      preferred?.paymentLink ||
      secondary?.paymentLink ||
      preferred?.balanceInvoiceUrl ||
      secondary?.balanceInvoiceUrl ||
      "",
    invoicePdfUrl:
      preferred?.invoicePdfUrl ||
      secondary?.invoicePdfUrl ||
      preferred?.balanceInvoicePdfUrl ||
      secondary?.balanceInvoicePdfUrl ||
      "",
    balanceInvoiceUrl:
      preferred?.balanceInvoiceUrl || secondary?.balanceInvoiceUrl || "",
    balanceInvoicePdfUrl:
      preferred?.balanceInvoicePdfUrl || secondary?.balanceInvoicePdfUrl || "",

    allocation: preferred?.allocation || secondary?.allocation,
    review: boardSource?.reviewRequestPlan ? boardSource.review : preferred?.review || secondary?.review,
    reviewRequestPlan: boardSource?.reviewRequestPlan || preferred?.reviewRequestPlan || secondary?.reviewRequestPlan,
    eventSheet: preferred?.eventSheet || secondary?.eventSheet,
    userAddress: preferred?.userAddress || secondary?.userAddress,
    actOwnerMusicianId:
      preferred?.actOwnerMusicianId || secondary?.actOwnerMusicianId,
    actId: preferred?.actId || secondary?.actId,
    actData: preferred?.actData || secondary?.actData || null,
    actsSummary:
      Array.isArray(preferred?.actsSummary) && preferred.actsSummary.length
        ? preferred.actsSummary
        : secondary?.actsSummary,
    performanceTimes:
      preferred?.performanceTimes || secondary?.performanceTimes,
    contractUrl: preferred?.contractUrl || secondary?.contractUrl,
    pdfUrl: preferred?.pdfUrl || secondary?.pdfUrl,
    contract: preferred?.contract || secondary?.contract,
    createdAt: preferred?.createdAt || secondary?.createdAt,
    updatedAt: preferred?.updatedAt || secondary?.updatedAt,
  };
};

const choosePreferredRow = (current, incoming) => {
  if (!current) return incoming;
  if (!incoming) return current;

  const currentHasContract = hasContractLink(current);
  const incomingHasContract = hasContractLink(incoming);

  if (incomingHasContract && !currentHasContract)
    return mergeRowData(incoming, current);
  if (currentHasContract && !incomingHasContract)
    return mergeRowData(current, incoming);

  const currentScore = scoreRowCompleteness(current);
  const incomingScore = scoreRowCompleteness(incoming);

  if (incomingScore > currentScore) return mergeRowData(incoming, current);
  if (currentScore > incomingScore) return mergeRowData(current, incoming);

  const currentUpdated =
    new Date(current?.updatedAt || current?.createdAt || 0).getTime() || 0;
  const incomingUpdated =
    new Date(incoming?.updatedAt || incoming?.createdAt || 0).getTime() || 0;

  if (incomingUpdated >= currentUpdated) return mergeRowData(incoming, current);
  return mergeRowData(current, incoming);
};

const normalizeBookingToBoardRow = (booking, actLookup = new Map()) => {
  const doc = booking?.toObject ? booking.toObject() : booking;
  if (!doc) return null;

  const eventDateISO = isoDateOnly(
    doc.eventDate || doc.date || doc.bookingDate,
  );
  const grossValue =
    Number(
      doc?.grossValue ??
        doc?.totals?.fullAmount ??
        doc?.quote?.total ??
        doc?.pricing?.total ??
        doc?.amount ??
        doc?.fee ??
        0,
    ) || 0;

  const depositValue =
    Number(
      doc?.payments?.depositChargedAmount ??
        doc?.payments?.depositAmount ??
        doc?.totals?.depositAmount ??
        doc?.quote?.deposit ??
        doc?.pricing?.deposit ??
        doc?.depositAmount ??
        0,
    ) || 0;

  const safeDeposit =
    depositValue > 0 ? depositValue : calcDepositFromGross(grossValue);
  const actSummary =
    Array.isArray(doc?.actsSummary) && doc.actsSummary.length
      ? doc.actsSummary[0]
      : null;
  const actId = actSummary?.actId || doc?.act || "";
  const actLookupKey = String(actId || "");
  const linkedAct = actLookup.get(actLookupKey) || null;
  const clientFirstNames =
    [doc?.userAddress?.firstName, doc?.userAddress?.lastName]
      .filter(Boolean)
      .join(" ")
      .trim() ||
    doc?.clientName ||
    doc?.bookerName ||
    "";

  const clientEmail =
    doc?.clientEmail || doc?.userAddress?.email || doc?.userEmail || "";

  const clientEmails = clientEmail ? [{ email: clientEmail }] : [];

  const address =
    doc?.address ||
    doc?.venueAddress ||
    doc?.venue ||
    [
      doc?.userAddress?.address1,
      doc?.userAddress?.address2,
      doc?.userAddress?.street,
      doc?.userAddress?.city,
      doc?.userAddress?.county,
      doc?.userAddress?.postcode,
    ]
      .filter(Boolean)
      .join(", ") ||
    "";

  const county =
    doc?.county ||
    doc?.userAddress?.county ||
    doc?.eventSheet?.answers?.venue_county ||
    "";
  const actName =
    actSummary?.actName ||
    actSummary?.name ||
    doc?.actName ||
    doc?.selectedAct?.name ||
    "";
  const actTscName =
    actSummary?.tscName ||
    actSummary?.name ||
    doc?.actTscName ||
    doc?.tscName ||
    doc?.selectedAct?.tscName ||
    actName ||
    "";
  const lineupSelected =
    actSummary?.lineupLabel ||
    actSummary?.lineup?.actSize ||
    doc?.lineupSelected ||
    "";
  const lineupComposition = Array.isArray(doc?.lineupComposition)
    ? doc.lineupComposition
    : Array.isArray(actSummary?.lineup?.bandMembers)
      ? actSummary.lineup.bandMembers.map((m) => m?.instrument).filter(Boolean)
      : Array.isArray(actSummary?.bandMembers)
        ? actSummary.bandMembers.map((m) => m?.instrument).filter(Boolean)
        : [];

  const rawPayments = Array.isArray(doc?.payments) ? doc.payments : [];
  const paymentsMeta = {
    depositAmount: safeDeposit,
    depositChargedAmount: safeDeposit,
    balancePaymentReceived: Boolean(doc?.balancePaid),
    bandPaymentsSent: Boolean(doc?.bandPaymentsSent),
  };

  const assignedMusicians = getRowAssignedMusicians(doc);

  const row = {
    _id: doc?._id,
    sourceBookingId: doc?._id,
    bookingRef: doc?.bookingRef || doc?.bookingId || "",
    bookingId: doc?.bookingId || doc?.bookingRef || "",
    siteAutomationsEnabled: isSiteAutomationEnabled(doc),
    invoiceCompany: doc?.invoiceCompany || doc?.accounting?.invoiceCompany || "TSC",
    sessionId: doc?.sessionId || "",
    clientFirstNames,
    clientEmails,
    eventDateISO,
    enquiryDateISO: isoDateOnly(doc?.createdAt || doc?.updatedAt),
    bookingDateISO: isoDateOnly(doc?.createdAt || doc?.updatedAt),
    songSuggestionsDueDateISO: cleanString(
      doc?.songSuggestionsDueDateISO ||
        doc?.bookingDetails?.songSuggestionsDueDateISO,
    ).slice(0, 10),
    grossValue,
    ...(doc.totals?.bookingTotal != null ? { originalBookingTotal: Number(doc.totals.bookingTotal) } : {}),
    netCommission: Number(doc?.netCommission || 0) || 0,
    musicianCancellationPolicy: doc?.musicianCancellationPolicy,
    agent: normaliseAgent(doc?.agent),
    eventType:
      doc?.eventType ||
      doc?.eventSheet?.answers?.event_type ||
      doc?.eventSheet?.complete?.event_type ||
      "",
    actName,
    actTscName,
    address,
    county,
    lineupSelected: doc?.lineupMode === "bespoke" ? doc.lineupSelected : lineupSelected,
    lineupId: doc?.lineupId || actSummary?.lineupId || "",
    lineupMode: doc?.lineupMode || "standard",
    lineupSlots: doc?.lineupSlots || [],
    lineupComposition,
    assignedMusicians,
    bookingMusicians: assignedMusicians,
    bandLineup: assignedMusicians,
    arrivalTime:
      doc?.arrivalTime ||
      doc?.performanceTimes?.arrivalTime ||
      actSummary?.performance?.arrivalTime ||
      "",
    finishTime:
      doc?.finishTime ||
      doc?.performanceTimes?.finishTime ||
      actSummary?.performance?.finishTime ||
      "",
    bookingDetails: {
      ...(doc?.bookingDetails || { djServicesBooked: false }),
      assignedMusicians:
        doc?.bookingDetails?.assignedMusicians?.length
          ? doc.bookingDetails.assignedMusicians
          : assignedMusicians,
    },
    payments: rawPayments.length ? rawPayments : paymentsMeta,
    accounting: doc?.accounting || null,
    depositInvoice: doc?.depositInvoice || null,
    paymentInstructions: doc?.paymentInstructions || null,
    balancePaid: Boolean(doc?.balancePaid),
    bandPaymentsSent: Boolean(doc?.bandPaymentsSent),

    paymentLink: doc?.paymentLink || doc?.balanceInvoiceUrl || "",
    invoicePdfUrl: doc?.invoicePdfUrl || doc?.balanceInvoicePdfUrl || "",
    balanceInvoiceUrl: doc?.balanceInvoiceUrl || "",
    balanceInvoicePdfUrl: doc?.balanceInvoicePdfUrl || "",

    allocation: doc?.allocation || { status: "in_progress" },
    allocationHolds: doc?.allocationHolds || [],
    review: doc?.review || { requestedCount: 0, received: false },
    reviewRequestPlan: doc?.reviewRequestPlan,
    clientDeadlinePolicy:doc?.clientDeadlinePolicy,
    clientDeadlineISO:doc?.clientDeadlineISO,
    paymentTermsVersion:doc?.paymentTermsVersion,
    secureClientUploads:doc?.secureClientUploads,
    referralDiscountCode: doc?.referralDiscountCode || "",
    eventSheet: doc?.eventSheet || {},
    userEmail: doc?.userEmail || "",
    userAddress: doc?.userAddress || {},
    venue: doc?.venue || "",
    venueAddress: doc?.venueAddress || "",
    actOwnerMusicianId: doc?.actOwnerMusicianId || "",
    actId,
    actsSummary: Array.isArray(doc?.actsSummary) ? doc.actsSummary : [],
    performanceTimes: doc?.performanceTimes || actSummary?.performance || {},
    contractUrl: doc?.contractUrl || "",
    pdfUrl: doc?.pdfUrl || "",
    contract: doc?.contract || null,
    actData: linkedAct
      ? {
          _id: linkedAct?._id,
          name: linkedAct?.name || "",
          tscName: linkedAct?.tscName || "",
          extras: linkedAct?.extras || {},
          paSystem: linkedAct?.paSystem || null,
          lightingSystem: linkedAct?.lightingSystem || null,
        }
      : null,
    createdAt: doc?.createdAt,
    updatedAt: doc?.updatedAt,
  };

  return row;
};

const isTSCAdmin = (user) => {
  const role = String(user?.role || "").toLowerCase();
  const email = String(user?.email || "").toLowerCase();
  return (
    ["admin", "superadmin", "tsc_admin"].includes(role) ||
    email === "hello@thesupremecollective.co.uk"
  );
};

// field-level projection by role
const adminProjection = {}; // full doc
const actOwnerProjection = {
  grossValue: 0,
  netCommission: 0,
  "visibility.grossAndCommissionVisibleToAdminOnly": 0,
};

const ensureWeddingReferralCodes = async (rows = []) => {
  const updates = [];
  rows.forEach((row) => {
    if (!isWeddingBooking(row) || cleanString(row.referralDiscountCode)) return;
    const code = buildWeddingReferralCode(row);
    if (!code) return;
    row.referralDiscountCode = code;
    updates.push({
      updateOne: {
        filter: { _id: row._id, referralDiscountCode: { $in: [null, ""] } },
        update: { $set: { referralDiscountCode: code } },
      },
    });
  });
  if (updates.length) await BookingBoardItem.bulkWrite(updates, { ordered: false });
};

const buildSearchClause = (q) => {
  const term = String(q || "").trim();
  if (!term) return null;

  const rx = new RegExp(escapeRegex(term), "i");

  // Only apply regex to string fields. Do not regex ObjectId fields like
  // BookingBoardItem.bookingId, because that can throw CastError and cause 500s.
  return {
    $or: [
      { clientFirstNames: rx },
      { clientName: rx },
      { bookerName: rx },
      { bookingRef: rx },
      { actName: rx },
      { actTscName: rx },
      { agent: rx },
      { county: rx },
      { address: rx },
      { clientAddress: rx },
      { eventType: rx },
      { venue: rx },
      { venueAddress: rx },
      { userEmail: rx },
      { clientEmail: rx },
      { lineupSelected: rx },
      { eventDateISO: rx },
      { enquiryDateISO: rx },
      { bookingDateISO: rx },
      { "clientEmails.email": rx },
      { "userAddress.firstName": rx },
      { "userAddress.lastName": rx },
      { "userAddress.email": rx },
      { "eventSheet.answers.venue_name": rx },
      { "eventSheet.answers.client_names": rx },
      { "eventSheet.complete.client_names": rx },
      { "actsSummary.actName": rx },
      { "actsSummary.name": rx },
      { "actsSummary.tscName": rx },
      { "actsSummary.lineupLabel": rx },
      { "actsSummary.selectedExtras.name": rx },
      { "bookingDetails.extras.name": rx },
    ],
  };
};

const buildBookingSearchClause = (q) => {
  const term = String(q || "").trim();
  if (!term) return null;

  const rx = new RegExp(escapeRegex(term), "i");

  return {
    $or: [
      { bookingId: rx },
      { bookingRef: rx },
      { clientName: rx },
      { bookerName: rx },
      { clientEmail: rx },
      { userEmail: rx },
      { actName: rx },
      { actTscName: rx },
      { eventType: rx },
      { address: rx },
      { venue: rx },
      { venueAddress: rx },
      { county: rx },
      { "userAddress.firstName": rx },
      { "userAddress.lastName": rx },
      { "userAddress.email": rx },
      { "userAddress.county": rx },
      { "eventSheet.answers.venue_name": rx },
      { "eventSheet.answers.client_names": rx },
      { "eventSheet.complete.client_names": rx },
      { "actsSummary.actName": rx },
      { "actsSummary.name": rx },
      { "actsSummary.tscName": rx },
      { "actsSummary.lineupLabel": rx },
    ],
  };
};

router.get("/mine", musicianAuth, async (req, res) => {
  try {
    const user = req.user || {};
    const userId = toObjectIdString(user?.musicianId || user?._id || user?.id);
    const email = String(user?.email || "").trim().toLowerCase();
    const fullName = String(
      user?.name || [user?.firstName, user?.lastName].filter(Boolean).join(" ") || "",
    ).trim();

    const or = [];

    if (isValidObjectId(userId)) {
      const objectId = new mongoose.Types.ObjectId(userId);
      or.push(
        { "assignedMusicians.musicianId": objectId },
        { "bookingMusicians.musicianId": objectId },
        { "bandLineup.musicianId": objectId },
        { "bookingDetails.assignedMusicians.musicianId": objectId },
      );
    }

    if (email) {
      or.push(
        { "assignedMusicians.email": email },
        { "bookingMusicians.email": email },
        { "bandLineup.email": email },
        { "bookingDetails.assignedMusicians.email": email },
      );
    }

    if (fullName) {
      const exactNameRegex = new RegExp(`^${escapeRegex(fullName)}$`, "i");
      or.push(
        { "assignedMusicians.name": exactNameRegex },
        { "bookingMusicians.name": exactNameRegex },
        { "bandLineup.name": exactNameRegex },
        { "bookingDetails.assignedMusicians.name": exactNameRegex },
      );
    }

    if (!or.length) {
      return res.status(400).json({
        success: false,
        message: "Could not identify musician from token.",
      });
    }

    const rows = await BookingBoardItem.find({ $or: or })
      .sort({ eventDateISO: 1, createdAt: -1 })
      .limit(200)
      .lean();

    const bookings = rows.map(row => ({ ...row, musicianCancellationNotice: musicianCancellationNotice(row) }));
    return res.json({ success: true, rows: bookings, bookings });
  } catch (error) {
    console.error("❌ GET /board/bookings/mine failed:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Could not load your gigs.",
    });
  }
});

// LIST bookings for booking board
router.get("/", musicianAuth, async (req, res) => {
  try {
    const {
  q = "",
  sortBy = "eventDateISO",
  sortDir = "asc",
} = req.query;

const limit = Math.min(Number(req.query.limit || 10000), 10000);
const page = Math.max(Number(req.query.page || 1), 1);
const skip = (page - 1) * limit;

    const user = req.user || {};
    const email = String(user?.email || "").toLowerCase();
    const isAdmin = isTSCAdmin(user);

    // Basic search on board items
    const boardQuery = {};
    const searchClause = buildSearchClause(String(q || "").trim());
    if (searchClause) Object.assign(boardQuery, searchClause);

    // Non-admins only see rows tied to them (best-effort)
    if (!isAdmin && email) {
      const boardVisibilityClause = {
        $or: [
          { userEmail: email },
          { clientEmail: email },
          { "clientEmails.email": email },
          { "assignedMusicians.email": email },
          { "bookingMusicians.email": email },
          { "bandLineup.email": email },
          { "bookingDetails.assignedMusicians.email": email },
        ],
      };

      if (boardQuery.$or) {
        boardQuery.$and = [{ $or: boardQuery.$or }, boardVisibilityClause];
        delete boardQuery.$or;
      } else {
        Object.assign(boardQuery, boardVisibilityClause);
      }
    }

   const boardRowsRaw = await BookingBoardItem.find(
  boardQuery,
  isAdmin ? adminProjection : actOwnerProjection,
)
  .sort({ eventDateISO: sortDir === "desc" ? -1 : 1 })
  .skip(skip)
  .limit(limit)
  .lean();

    await ensureWeddingReferralCodes(boardRowsRaw);

    // Also pull Bookings collection so manual + stripe bookings show up.
    const bookingQuery = {};
    const bookingSearchClause = buildBookingSearchClause(String(q || "").trim());
    if (bookingSearchClause) Object.assign(bookingQuery, bookingSearchClause);

    if (!isAdmin && email) {
      const bookingVisibilityClause = {
        $or: [
          { userEmail: email },
          { clientEmail: email },
          { "userAddress.email": email },
        ],
      };

      if (bookingQuery.$or) {
        bookingQuery.$and = [{ $or: bookingQuery.$or }, bookingVisibilityClause];
        delete bookingQuery.$or;
      } else {
        Object.assign(bookingQuery, bookingVisibilityClause);
      }
    }

   const bookingDocs = await Booking.find(bookingQuery)
  .sort({ eventDate: sortDir === "desc" ? -1 : 1 })
  .skip(skip)
  .limit(limit)
  .lean();

    const actReferences = [...boardRowsRaw, ...bookingDocs]
      .map((row) => actReferenceCandidates(row));
    const actIds = [...new Set(actReferences.flatMap((item) => item.ids))]
      .filter((id) => mongoose.isValidObjectId(id));
    const actNames = [...new Set(actReferences.flatMap((item) => item.names))];
    const actClauses = [];
    if (actIds.length) actClauses.push({ _id: { $in: actIds } });
    if (actNames.length) {
      actClauses.push({ name: { $in: actNames } }, { tscName: { $in: actNames } });
    }
    const linkedActs = actClauses.length
      ? await actModel
          .find({ $or: actClauses })
          .select("_id name tscName extras paSystem lightingSystem")
          .lean()
      : [];
    const actProfileLookup = buildActProfileLookup(linkedActs);

    // Dedupe/merge rows across both sources
    const dedupeMap = new Map();

    for (const rawRow of boardRowsRaw) {
      const row = attachActProfileData(
        { ...rawRow, bookingBoardItemId: rawRow._id },
        actProfileLookup,
      );
      const key = getCanonicalBookingKey(row);
      const existing = dedupeMap.get(key);
      dedupeMap.set(key, choosePreferredRow(existing, row));
    }

    for (const booking of bookingDocs) {
      const normalized = attachActProfileData(
        normalizeBookingToBoardRow(booking),
        actProfileLookup,
      );
      if (!normalized) continue;
      const key = getCanonicalBookingKey(normalized);
      const existing = dedupeMap.get(key);
      dedupeMap.set(key, choosePreferredRow(existing, normalized));
    }

    const rows = [...dedupeMap.values()];

    // Calendar declines are deliberately a confirmation state rather than an
    // allocation status. Decorate the returned assignments so the board can
    // show that warning without prematurely removing the musician.
    const rowBookingRefs = rows
      .map((row) => cleanString(row?.bookingRef || row?.bookingId || row?.sessionId))
      .filter(Boolean);
    if (rowBookingRefs.length) {
      const pendingCalendarDeclines = await AvailabilityModel.find({
        bookingId: { $in: rowBookingRefs },
        $or: [
          { calendarCancellationConfirmationPending: true },
          { calendarStatus: "decline_confirmation_pending" },
        ],
      })
        .select(
          "bookingId musicianId calendarInviteEmail calendarStatus calendarDeclinedAt calendarCancellationConfirmationPending",
        )
        .lean();
      const declinesByBooking = new Map();
      pendingCalendarDeclines.forEach((decline) => {
        const key = cleanString(decline.bookingId).toLowerCase();
        declinesByBooking.set(key, [...(declinesByBooking.get(key) || []), decline]);
      });

      const decorateAssignments = (assignments = [], declines = []) =>
        assignments.map((assignment) => {
          const assignmentId = String(assignment?.musicianId || "");
          const assignmentEmail = cleanString(assignment?.email).toLowerCase();
          const decline = declines.find(
            (item) =>
              (assignmentId && String(item?.musicianId || "") === assignmentId) ||
              (assignmentEmail &&
                cleanString(item?.calendarInviteEmail).toLowerCase() === assignmentEmail),
          );
          return decline
            ? {
                ...assignment,
                calendarStatus: decline.calendarStatus,
                calendarDeclinedAt: decline.calendarDeclinedAt,
                calendarCancellationConfirmationPending: true,
              }
            : assignment;
        });

      rows.forEach((row) => {
        const ref = cleanString(
          row?.bookingRef || row?.bookingId || row?.sessionId,
        ).toLowerCase();
        const declines = declinesByBooking.get(ref) || [];
        if (!declines.length) return;
        row.assignedMusicians = decorateAssignments(row.assignedMusicians, declines);
        row.bookingMusicians = decorateAssignments(row.bookingMusicians, declines);
        row.bandLineup = decorateAssignments(row.bandLineup, declines);
        if (row.bookingDetails) {
          row.bookingDetails = {
            ...row.bookingDetails,
            assignedMusicians: decorateAssignments(
              row.bookingDetails.assignedMusicians,
              declines,
            ),
          };
        }
      });
    }

    // The automation audit needs the persisted delivery history so messages
    // sent outside the live runner (for example, from the booking board) are
    // still excluded from future schedules and shown as already sent.
    if (isAdmin && rows.length) {
      const bookingIds = rows
        .map((row) => row?.bookingBoardItemId || row?._id)
        .filter((id) => mongoose.isValidObjectId(id));
      const bookingRefs = rows
        .map((row) => cleanString(row?.bookingRef || row?.bookingId || row?.sessionId))
        .filter(Boolean);
      const deliveryClauses = [];
      if (bookingIds.length) deliveryClauses.push({ bookingId: { $in: bookingIds } });
      if (bookingRefs.length) deliveryClauses.push({ bookingRef: { $in: bookingRefs } });

      if (deliveryClauses.length) {
        const deliveries = await ClientAutomationDelivery.find({
          status: "sent",
          $or: deliveryClauses,
        })
          .select("bookingId bookingRef automationKey automationNumber status sentAt messageId subject recipient")
          .lean();
        const deliveriesById = new Map();
        const deliveriesByRef = new Map();
        deliveries.forEach((delivery) => {
          const id = String(delivery.bookingId || "");
          const ref = cleanString(delivery.bookingRef).toLowerCase();
          if (id) deliveriesById.set(id, [...(deliveriesById.get(id) || []), delivery]);
          if (ref) deliveriesByRef.set(ref, [...(deliveriesByRef.get(ref) || []), delivery]);
        });
        rows.forEach((row) => {
          const id = String(row?.bookingBoardItemId || row?._id || "");
          const ref = cleanString(row?.bookingRef || row?.bookingId || row?.sessionId).toLowerCase();
          const matched = [...(deliveriesById.get(id) || []), ...(deliveriesByRef.get(ref) || [])];
          row.automationDeliveries = [...new Map(
            matched.map((delivery) => [String(delivery._id), delivery]),
          ).values()];
        });
      }
    }

    rows.forEach(row => { row.musicianCancellationNotice = musicianCancellationNotice(row); });

    // Sort
    const dir = String(sortDir).toLowerCase() === "desc" ? -1 : 1;
    rows.sort((a, b) => {
      if (sortBy === "createdAt") {
        const aTime =
          new Date(a?.createdAt || a?.bookingDateISO || 0).getTime() || 0;
        const bTime =
          new Date(b?.createdAt || b?.bookingDateISO || 0).getTime() || 0;
        return (aTime - bTime) * dir;
      }
      // default: eventDateISO
      const aDate = new Date(a?.eventDateISO || 0).getTime() || 0;
      const bDate = new Date(b?.eventDateISO || 0).getTime() || 0;
      return (aDate - bDate) * dir;
    });

    return res.json({
  success: true,
rows,
  page,
  limit,
  hasMore: false,
});

  } catch (e) {
    console.error("❌ GET /board/bookings failed:", e);
    return res.status(500).json({ success: false, message: e.message });
  }
});

router.post(
  "/import-contract/preview",
  musicianAuth,
  (req, res, next) => {
    if (!isTSCAdmin(req.user)) return res.status(403).json({ success: false, message: "Admin only." });
    upload.fields([
      { name: "contract", maxCount: 1 },
      { name: "invoice", maxCount: 1 },
      { name: "encoreDocuments", maxCount: 8 },
    ])(req, res, error => {
      if (!error) return next();
      return res.status(400).json({ success: false, message: error.code === "LIMIT_FILE_SIZE"
        ? "Each PDF must be 15 MB or smaller."
        : error.code === "LIMIT_FILE_COUNT" || error.code === "LIMIT_UNEXPECTED_FILE"
          ? "Upload up to eight Encore PDFs, or one contract and one supporting PDF."
          : error.message || "Could not upload these PDFs." });
    });
  },
  async (req, res) => {
    try {
      if (!isTSCAdmin(req.user)) {
        return res.status(403).json({ success: false, message: "Admin only." });
      }
      const contractFile = req.files?.contract?.[0];
      const invoiceFile = req.files?.invoice?.[0];
      const encoreFiles = req.files?.encoreDocuments || [];
      if (encoreFiles.length && (contractFile || invoiceFile)) {
        return res.status(400).json({ success: false, message: "Choose one import type at a time." });
      }
      if (!contractFile && !encoreFiles.length) {
        return res.status(400).json({ success: false, message: "Please upload a booking or contract PDF." });
      }
      let draft;
      if (encoreFiles.length) {
        const documents = await Promise.all(encoreFiles.map(async file => ({
          filename: file.originalname,
          text: (await pdfParse(file.buffer)).text,
        })));
        if (documents.some(document => !document.text.trim())) {
          return res.status(422).json({ success: false, message: "One of these PDFs has no readable text. Use Encore's print/save as PDF option rather than a scanned image." });
        }
        draft = parseEncoreBookingBundle(documents);
      } else {
        const [contractResult, invoiceResult] = await Promise.all([
          pdfParse(contractFile.buffer),
          invoiceFile ? pdfParse(invoiceFile.buffer) : Promise.resolve({ text: "" }),
        ]);
        draft = parseBookingContract(contractResult.text, invoiceResult.text);
        draft.importMetadata.contractFilename = contractFile.originalname;
        draft.importMetadata.invoiceFilename = invoiceFile?.originalname || "";
      }

      if (!draft.bookingRef || !draft.eventDateISO || !draft.actName) {
        return res.status(422).json({
          success: false,
          message: "I could not reliably find the booking reference, event date and artist. Please add this booking manually.",
        });
      }

      return res.json({ success: true, draft });
    } catch (error) {
      console.error("❌ contract import preview failed:", error);
      return res.status(400).json({
        success: false,
        message: error?.message || "Could not read the uploaded contract.",
      });
    }
  },
);

router.post("/", musicianAuth, async (req, res) => {
  try {
    if (!isTSCAdmin(req.user)) {
      return res.status(403).json({ success: false, message: "Admin only." });
    }

    const payload = normaliseBespokeLineup(req.body || {});
    const bookingRef = String(
      payload.bookingRef || payload.bookingId || "",
    ).trim();

    if (!bookingRef) {
      return res
        .status(400)
        .json({ success: false, message: "bookingRef is required" });
    }

    const [existingBoardRow, existingBooking] = await Promise.all([
      BookingBoardItem.findOne({ bookingRef }).lean(),
      Booking.findOne({ bookingId: bookingRef }).lean(),
    ]);

    const actReference = {
      ...existingBooking,
      ...existingBoardRow,
      ...payload,
      actsSummary:
        payload.actsSummary?.length
          ? payload.actsSummary
          : existingBoardRow?.actsSummary?.length
            ? existingBoardRow.actsSummary
            : existingBooking?.actsSummary,
    };
    const referencedActId = actReferenceCandidates(actReference).ids.find((id) => (
      mongoose.isValidObjectId(id)
    ));
    let linkedAct = referencedActId
      ? await actModel.findById(referencedActId).lean()
      : null;
    if (!linkedAct && actReferenceCandidates(actReference).names.length) {
      const availableActs = await actModel
        .find({})
        .select("name tscName lineups")
        .lean();
      linkedAct = findBestActProfile(actReference, availableActs);
    }
    const linkedLineup = linkedAct ? findActLineup(linkedAct, actReference) : null;
    const linkedLineupId = linkedLineup
      ? String(linkedLineup.lineupId || linkedLineup._id || "")
      : "";
    const linkedActSummary = linkedAct && linkedLineup
      ? {
          actId: String(linkedAct._id),
          actName: linkedAct.name || linkedAct.tscName || "",
          name: linkedAct.name || "",
          tscName: linkedAct.tscName || "",
          lineupId: linkedLineupId,
          lineupLabel:
            String(payload.lineupSelected || "").trim()
            || linkedLineup.actSize
            || "",
          bandSize:
            Number(payload.bandSize)
            || Number(String(linkedLineup.actSize || "").match(/\d+/)?.[0])
            || linkedLineup.bandMembers?.length
            || 0,
          bandMembers: linkedLineup.bandMembers || [],
          lineup: linkedLineup,
        }
      : null;
    const requestedSiteAutomationsEnabled = readSiteAutomationsEnabled(payload);
    const siteAutomationsEnabled = resolveSiteAutomationsEnabled({
      requestedValue: requestedSiteAutomationsEnabled,
      existingBooking,
      existingBoardRow,
    });
    const isContractReimport =
      /_pdf$/i.test(String(payload?.importMetadata?.source || "")) &&
      Boolean(existingBoardRow);

    const eventDateISO = String(payload.eventDateISO || "").slice(0, 10);
    const eventDate = /^\d{4}-\d{2}-\d{2}$/.test(eventDateISO)
      ? new Date(`${eventDateISO}T00:00:00.000Z`)
      : null;

    const clientEmail = String(
      payload.clientEmail ||
        (Array.isArray(payload.clientEmails)
          ? payload.clientEmails[0]?.email
          : "") ||
        "",
    )
      .trim()
      .toLowerCase();

    const assignedMusicians = resolveBookingAssignmentsForUpsert({
      payload,
      existingBooking,
      existingBoardRow,
    });

    // --------- 1) Upsert Booking (source of truth) ----------
    const bookingPatch = {
      bookingId: bookingRef,
      invoiceCompany:
        bookingBoardInvoiceCompany(payload, existingBoardRow || existingBooking || {}),
      createdManually: true,
      agent: normaliseAgent(payload.agent),
      ...(linkedAct
        ? {
            act: linkedAct._id,
            actId: linkedAct._id,
            lineupId: linkedLineupId,
          }
        : {}),
      ...(linkedActSummary ? { actsSummary: [linkedActSummary] } : {}),
      lineupSelected: payload.lineupSelected || linkedActSummary?.lineupLabel || "",
      lineupComposition: payload.lineupComposition || [],
      lineupMode: payload.lineupMode || "standard",
      lineupSlots: payload.lineupSlots || [],
      bandSize: payload.bandSize ?? linkedActSummary?.bandSize ?? 0,
      ...(siteAutomationsEnabled !== undefined
        ? { siteAutomationsEnabled }
        : {}),

      // keep both; lots of older code still queries booking.date
      eventDate: eventDate || undefined,
      date: eventDate || undefined,
      songSuggestionsDueDateISO: String(
        payload.songSuggestionsDueDateISO || "",
      ).slice(0, 10),

      clientName: String(
        payload.bookerName ||
          payload.clientFirstNames ||
          payload.clientName ||
          "",
      ).trim(),
      clientEmail: clientEmail || undefined,
      userEmail: clientEmail || undefined,
      eventType: normalizeEventType(payload.eventType),

      // money
      amount: Number(payload.grossValue || 0) || 0,
      fee: Number(payload.grossValue || 0) || 0,

      ...(isEncoreBooking(payload) ? { totals: {
        bookingTotal: Number(payload.originalBookingTotal ?? payload.grossValue ?? 0),
        fullAmount: Number(payload.grossValue || 0), depositAmount: 0, chargedAmount: 0,
        remainingAmount: Number(payload.grossValue || 0), currency: "GBP",
      } } : {}),
      accounting: payload.accounting || undefined,
      ...(typeof payload.notes === "string" ? { notes: payload.notes } : {}),

      // invoice/link mirrors
      paymentLink: String(payload.paymentLink || "").trim(),
      invoicePdfUrl: String(
        payload.invoiceUrl || payload.invoicePdfUrl || "",
      ).trim(),

      // balance fields (optional)
      balanceInvoiceUrl: String(payload.balanceInvoiceUrl || "").trim(),
      balanceInvoicePdfUrl: String(payload.balanceInvoicePdfUrl || "").trim(),

      assignedMusicians,
      bookingMusicians: assignedMusicians,
      bandLineup: assignedMusicians,
      bookingDetails: {
        ...(payload.bookingDetails || {}),
        eventType: normalizeEventType(payload.eventType),
        songSuggestionsDueDateISO: String(
          payload.songSuggestionsDueDateISO || "",
        ).slice(0, 10),
        assignedMusicians,
      },
    };

    // A signed contract is useful for filling performance details, but a later
    // written agreement and the live payment record are authoritative. Re-imports
    // must therefore never replace the established contact or financial state.
    if (isContractReimport) {
      if (bookingPatch.notes !== undefined) {
        bookingPatch.notes = mergeImportedBookingNotes(existingBooking?.notes, bookingPatch.notes);
      }
      bookingPatch.clientName = existingBooking?.clientName || bookingPatch.clientName;
      bookingPatch.clientEmail = existingBooking?.clientEmail || bookingPatch.clientEmail;
      bookingPatch.userEmail = existingBooking?.userEmail || bookingPatch.userEmail;
      bookingPatch.amount = existingBooking?.amount ?? bookingPatch.amount;
      bookingPatch.fee = existingBooking?.fee ?? bookingPatch.fee;
      bookingPatch.accounting = existingBooking?.accounting || bookingPatch.accounting;
      bookingPatch.paymentLink = existingBooking?.paymentLink || bookingPatch.paymentLink;
      bookingPatch.invoicePdfUrl = existingBooking?.invoicePdfUrl || bookingPatch.invoicePdfUrl;
      bookingPatch.balanceInvoiceUrl = existingBooking?.balanceInvoiceUrl || bookingPatch.balanceInvoiceUrl;
      bookingPatch.balanceInvoicePdfUrl = existingBooking?.balanceInvoicePdfUrl || bookingPatch.balanceInvoicePdfUrl;
    }

    // remove undefined so we don’t stomp fields
    Object.keys(bookingPatch).forEach(
      (k) => bookingPatch[k] === undefined && delete bookingPatch[k],
    );

    const booking = await Booking.findOneAndUpdate(
      { bookingId: bookingRef },
      { $set: bookingPatch },
      { new: true, upsert: true },
    );

    // --------- 2) Upsert BookingBoardItem (UI row) ----------
    const termsCommunicated=existingBoardRow?.introEmailSentAt || existingBoardRow?.importMetadata?.paymentTermsCommunicatedAt || existingBoardRow?.importMetadata?.introAlreadySent || payload.introEmailSentAt || payload.importMetadata?.introAlreadySent || payload.importMetadata?.paymentTermsCommunicatedAt;
    const paymentTermsVersion = existingBoardRow?.paymentTermsVersion || (!termsCommunicated ? BALANCE_PAYMENT_POLICY : undefined);
    const calculatedInvoiceDueDateISO = balanceDueISO({
      paymentTermsVersion, agent: normaliseAgent(payload.agent),
      invoiceDueDateISO: existingBoardRow?.introEmailSentAt ? existingBoardRow.invoiceDueDateISO : payload.invoiceDueDateISO,
      eventDateISO,
      bookingDateISO: payload.bookingDateISO,
      enquiryDateISO: payload.enquiryDateISO,
      createdAt: existingBoardRow?.createdAt || new Date(),
    });

    if (paymentTermsVersion) await Booking.updateOne({_id:booking._id},{$set:{paymentTermsVersion, ...(calculatedInvoiceDueDateISO ? {balanceDueAt:new Date(`${calculatedInvoiceDueDateISO}T12:00:00Z`)} : {})}});

    const boardPatch = {
      paymentTermsVersion,
      bookingId: booking._id, // ObjectId ref to Booking
      ...(linkedAct ? { actId: linkedAct._id } : {}),
      lineupId: linkedLineupId,
      ...(linkedActSummary ? { actsSummary: [linkedActSummary] } : {}),
      ...(siteAutomationsEnabled !== undefined
        ? { siteAutomationsEnabled }
        : {}),
      invoiceCompany:
        bookingBoardInvoiceCompany(payload, existingBoardRow || existingBooking || {}),

      bookerName: String(payload.bookerName || "").trim(),
      clientFirstNames: String(
        payload.clientFirstNames || payload.bookerName || "",
      ).trim(),
      clientLastName: String(
        payload.clientLastName ||
          splitImportedClientName(payload.bookerName).lastName ||
          "",
      ).trim(),
      bookingRef,

      eventDateISO: eventDateISO || "",
      enquiryDateISO: String(payload.enquiryDateISO || "").slice(0, 10),
      bookingDateISO: String(payload.bookingDateISO || "").slice(0, 10),
      invoiceDueDateISO:
        calculatedInvoiceDueDateISO ||
        String(payload.invoiceDueDateISO || "").slice(0, 10),
      songSuggestionsDueDateISO: String(payload.songSuggestionsDueDateISO || "").slice(0, 10),

      grossValue: Number(payload.grossValue || 0) || 0,
      netCommission: Number(payload.netCommission || 0) || 0,

      agent: normaliseAgent(payload.agent),

      clientEmails: clientEmail ? [{ email: clientEmail }] : [],
      clientEmail,
      clientPhone: String(payload.clientPhone || "").trim(),
      clientAddress: String(payload.clientAddress || "").trim(),
      ...(payload.originalBookingTotal != null ? { originalBookingTotal: Number(payload.originalBookingTotal) } : {}),
      accounting: payload.accounting || undefined,
      eventType: normalizeEventType(payload.eventType),
      actName: String(payload.actName || "").trim(),
      actTscName: String(
        linkedAct?.tscName || payload.actTscName || payload.actName || "",
      ).trim(),
      address: String(payload.address || "").trim(),
      county: String(payload.county || "").trim(),

      bandSize:
        Number(payload.bandSize || 0)
        || linkedActSummary?.bandSize
        || 0,
      lineupSelected: String(payload.lineupSelected || "").trim(),
      lineupMode: payload.lineupMode || "standard",
      lineupSlots: payload.lineupSlots || [],
      lineupComposition: Array.isArray(payload.lineupComposition)
        ? payload.lineupComposition
        : [],
      assignedMusicians,
      bookingMusicians: assignedMusicians,
      bandLineup: assignedMusicians,

      arrivalTime: String(payload.arrivalTime || "").trim(),
      startTime: String(payload.startTime || "").trim(),
      finishTime: String(payload.finishTime || "").trim(),
      performancePlan: String(payload.performancePlan || "").trim(),
      performanceArea: String(payload.performanceArea || "").trim(),
      setupTime: String(payload.setupTime || "").trim(),
      changeTime: String(payload.changeTime || "").trim(),
      paymentInstructions: payload.paymentInstructions || {},
      depositInvoice: payload.depositInvoice || {},
      importMetadata: payload.importMetadata || {},
      ...(typeof payload.notes === "string" ? { notes: payload.notes } : {}),

      bookingDetails: {
        ...(payload.bookingDetails || { djServicesBooked: false }),
        assignedMusicians,
      },
      allocation: payload.allocation || { status: "in_progress" },
      review: payload.review || { requestedCount: 0, received: false },

      updatedAt: new Date(),
    };

    if (isContractReimport) {
      if (boardPatch.notes !== undefined) {
        boardPatch.notes = mergeImportedBookingNotes(existingBoardRow?.notes, boardPatch.notes);
      }
      const preserve = (key) => {
        if (existingBoardRow?.[key] !== undefined && existingBoardRow?.[key] !== null) {
          boardPatch[key] = existingBoardRow[key];
        }
      };
      [
        "bookerName", "clientFirstNames", "clientEmail", "clientEmails", "automationCcEmails",
        "clientPhone", "clientAddress", "contactRole", "agent", "eventType",
        "originalBookingTotal", "grossValue", "netCommission", "accounting", "depositInvoice",
        "paymentInstructions", "invoiceDateISO", "songSuggestionsDueDateISO",
        "invoiceUrl", "invoicePdfUrl", "balanceAmountPence", "balanceStatus",
        "payments",
      ].forEach(preserve);

      // Keep a deliberate manual deadline when the event date has not changed.
      // If the contract changes the date, recalculate it using the central
      // working-day rule instead of carrying the old deadline forward.
      if (
        String(existingBoardRow?.eventDateISO || "").slice(0, 10) ===
          String(eventDateISO || "").slice(0, 10) &&
        existingBoardRow?.invoiceDueDateISO
      ) {
        preserve("invoiceDueDateISO");
      }
    }

    if(!existingBoardRow && !existingBooking && !payload.importMetadata?.introAlreadySent && !payload.introEmailSentAt){
      const deadlineFields=initialClientDeadlineFields(boardPatch);
      Object.assign(boardPatch,deadlineFields);
      if(deadlineFields.clientDeadlineISO)await Booking.updateOne({_id:booking._id},{$set:deadlineFields});
    }
    // New wedding bookings receive the referral sequence by default. Editing an
    // existing booking must preserve any explicitly saved opt-out.
    if (!existingBoardRow && isWeddingBooking(boardPatch) && boardPatch.importMetadata?.referralEmailEnabled === undefined) {
      boardPatch.importMetadata = { ...boardPatch.importMetadata, referralEmailEnabled: true };
    }
    const boardRow = await BookingBoardItem.findOneAndUpdate(
      { bookingRef },
      { $set: boardPatch, $setOnInsert: { createdAt: new Date() } },
      { new: true, upsert: true },
    );

    if (isWeddingBooking(boardRow) && !cleanString(boardRow.referralDiscountCode)) {
      boardRow.referralDiscountCode = buildWeddingReferralCode(boardRow);
      await boardRow.save();
    }

    await enqueueBookingStory(boardRow.toObject()).catch(error => console.error('Story enqueue deferred:', error.message));
    return res.json({
      success: true,
      operation: existingBoardRow ? "updated" : "created",
      row: {
        ...(boardRow?.toObject ? boardRow.toObject() : boardRow),
        sourceBookingId: booking._id, // handy for the frontend
      },
    });
  } catch (e) {
    console.error("❌ POST /board/bookings failed:", e);
    return res.status(400).json({ success: false, message: e.message });
  }
});

router.patch("/:id/mark-paid", musicianAuth, async (req, res) => {
  try {
    if (!isTSCAdmin(req.user)) {
      return res.status(403).json({ success: false, message: "Admin only." });
    }

    let row = await BookingBoardItem.findByIdAndUpdate(
      req.params.id,
      {
        $set: {
          "payments.balancePaymentReceived": true,
          updatedAt: new Date(),
        },
      },
      { new: true },
    );

    if (!row) {
      return res.status(404).json({
        success: false,
        message: "Booking board row not found.",
      });
    }

    const forecast = await syncBoardRowToFinance(
      row.toObject ? row.toObject() : row,
    );

    return res.json({
      success: true,
      row,
      forecast,
    });
  } catch (error) {
    console.error("❌ mark-paid failed:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Could not mark booking paid.",
    });
  }
});

router.get('/:id/whatsapp-handovers', musicianAuth, async (req, res) => {
  if (!isTSCAdmin(req.user)) return res.status(403).json({success:false,message:'Admin only.'});
  try {
    const row = await BookingBoardItem.findById(req.params.id).select('whatsappHandovers').lean();
    if (!row) return res.status(404).json({success:false,message:'Booking not found.'});
    return res.json({success:true,handovers:row.whatsappHandovers || []});
  } catch { return res.status(500).json({success:false,message:'Could not load WhatsApp handovers.'}); }
});

router.post('/:id/whatsapp-handovers/:key/complete', musicianAuth, async (req, res) => {
  if (!isTSCAdmin(req.user)) return res.status(403).json({success:false,message:'Admin only.'});
  if (!['incomingAdded','historyShared','outgoingRemoved'].every(key => req.body?.[key] === true))
    return res.status(400).json({success:false,message:'Confirm the new musician was added, history was shared and the cancelled musician was removed.'});
  try {
    const row = await BookingBoardItem.findById(req.params.id).lean();
    if (!row) return res.status(404).json({success:false,message:'Booking not found.'});
    const {bookingHandoverPlans} = await import('../services/bookingHandoverState.js');
    const task = (row.whatsappHandovers || []).find(item => item.key === req.params.key);
    if (!task) return res.status(404).json({success:false,message:'Handover not found.'});
    if (task.state !== 'completed' && !bookingHandoverPlans(row).some(plan => plan.key === task.key))
      return res.status(409).json({success:false,message:'The lineup has changed. Refresh the booking before completing this handover.'});
    if (task.state !== 'completed') await BookingBoardItem.collection.updateOne({_id:row._id,'whatsappHandovers.key':task.key},
      {$set:{'whatsappHandovers.$.state':'completed','whatsappHandovers.$.completedAt':new Date(),
        'whatsappHandovers.$.completedBy':String(req.user?.email || req.user?.id || req.user?._id || 'admin'),
        'whatsappHandovers.$.checks':{incomingAdded:true,historyShared:true,outgoingRemoved:true}}});
    return res.json({success:true});
  } catch { return res.status(500).json({success:false,message:'Could not save the WhatsApp handover.'}); }
});

router.post("/:id/whatsapp-group", musicianAuth, async (req, res) => {
  try {
    if (!isTSCAdmin(req.user)) {
      return res.status(403).json({ success: false, message: "Admin only." });
    }

    const link = cleanString(req.body?.whatsappGroupLink);
    if (!/^https:\/\/chat\.whatsapp\.com\/[A-Za-z0-9_-]+/i.test(link)) {
      return res.status(400).json({
        success: false,
        message: "Paste a valid WhatsApp group invite link.",
      });
    }

    const row = await BookingBoardItem.findById(req.params.id);
    if (!row) {
      return res.status(404).json({ success: false, message: "Booking not found." });
    }

    const assignments = [row.assignedMusicians, row.bookingMusicians, row.bandLineup]
      .find((items) => Array.isArray(items) && items.length) || [];
    const confirmed = assignments.filter((member) =>
      ["accepted", "confirmed"].includes(cleanString(member?.status).toLowerCase()),
    );
    const expectedCount = effectiveLineupRoles(row).filter(Boolean).length || Number(row.bandSize || 0);
    if (!confirmed.length || (expectedCount > 0 && confirmed.length < expectedCount)) {
      return res.status(409).json({
        success: false,
        message: "The WhatsApp group can be shared once every lineup role is confirmed.",
      });
    }

    const coreBooking = row.bookingId
      ? await Booking.findById(row.bookingId).lean()
      : await Booking.findOne({ bookingId: row.bookingRef }).lean();
    const sheetToken = cleanString(coreBooking?.eventSheet?.bandSheetToken);
    const pdfUrl = sheetToken ? buildBandSheetShareUrl(sheetToken) : cleanString(row.eventSheetLink);
    const actName = cleanString(row.actTscName || row.actName) || "your band";
    const eventDate = cleanString(row.eventDateISO) || "the event date";

    const seen = new Set();
    const delivery = [];
    for (const member of confirmed) {
      const phone = cleanString(member?.phone);
      const phoneKey = phone.replace(/\D/g, "");
      if (!phoneKey || seen.has(phoneKey)) continue;
      seen.add(phoneKey);
      const firstName = cleanString(member?.firstName || member?.name).split(/\s+/)[0] || "there";
      const body = [
        `Hi ${firstName}, the WhatsApp group for ${actName} on ${eventDate} is ready:`,
        link,
        pdfUrl ? `Latest event sheet PDF: ${pdfUrl}` : "",
        "Please join the group so the band can coordinate before the event. 🤍 TSC",
      ].filter(Boolean).join("\n\n");
      try {
        const message = await sendWhatsAppText(phone, body);
        delivery.push({ musicianId: member.musicianId, name: member.name, channel: "whatsapp", status: "sent", sid: message?.sid || "" });
      } catch (whatsappError) {
        try {
          const message = await sendSMSMessage(phone, body);
          delivery.push({ musicianId: member.musicianId, name: member.name, channel: "sms", status: "sent", sid: message?.sid || "" });
        } catch (smsError) {
          delivery.push({ musicianId: member.musicianId, name: member.name, channel: "none", status: "failed", error: smsError?.message || whatsappError?.message || "Delivery failed" });
        }
      }
    }

    const sentCount = delivery.filter((item) => item.status === "sent").length;
    row.whatsappGroupLink = link;
    row.whatsappGroupSetUp = true;
    row.whatsappGroupInviteSentAt = sentCount ? new Date() : null;
    row.whatsappGroupInviteDelivery = { attemptedAt: new Date(), results: delivery };
    await row.save();

    if (coreBooking) {
      await Booking.updateOne(
        { _id: coreBooking._id },
        { $set: { whatsappGroupLink: link } },
      );
      try {
        await updateOrCreateBookingEvent({
          booking: { ...coreBooking, whatsappGroupLink: link },
          assignedMusicians: confirmed,
        });
      } catch (calendarError) {
        console.warn("Could not add WhatsApp group link to calendar", {
          bookingRef: row.bookingRef,
          message: calendarError?.message,
        });
      }
    }

    return res.json({
      success: true,
      message: sentCount
        ? `Group link sent to ${sentCount} confirmed band member${sentCount === 1 ? "" : "s"}.`
        : "The group link was saved, but no messages could be delivered.",
      sentCount,
      failedCount: delivery.filter((item) => item.status === "failed").length,
      delivery,
      row,
    });
  } catch (error) {
    console.error("WhatsApp group invite failed", error);
    return res.status(500).json({ success: false, message: error?.message || "Could not share the WhatsApp group." });
  }
});

router.get("/:id/intro-email/preview", requireStaffAuth, async (req, res) => {
  try {
    if (!isTSCAdmin(req.user)) {
      return res.status(403).json({ success: false, message: "Admin only." });
    }
    const row = await findBookingBoardRow(req.params.id);
    if (!row) {
      return res.status(404).json({ success: false, message: "Booking not found." });
    }
    const email = buildIntroEmail(await withClientUploadLink(row));
    const missing = [
      !email.recipient && "client email",
      !resolveBookedActName({ board: row }) && "act name",
      !cleanString(row.eventType) && "event type",
      !cleanString(row.eventDateISO) && "event date",
      !cleanString(row.bookingRef || row.eventSheetLink) && "event sheet link",
    ].filter(Boolean);
    return res.json({
      success: true,
      preview: {
        to: email.recipient,
        cc: email.cc,
        subject: email.subject,
        html: email.html,
        text: email.text,
        invoiceAttached: Boolean(email.invoiceUrl),
        missing,
        sentAt: row.introEmailSentAt || null,
        sentTo: row.introEmailSentTo || "",
      },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

router.post("/automation-email/test", musicianAuth, async (req, res) => {
  try {
    if (!isTSCAdmin(req.user)) {
      return res.status(403).json({ success: false, message: "Admin only." });
    }

    const requestedSubject = cleanString(req.body?.subject);
    const requestedBody = cleanString(req.body?.body);
    if (!requestedSubject || !requestedBody) {
      return res.status(400).json({
        success: false,
        message: "A subject and email body are required.",
      });
    }

    const { subject, body, attachments } = await prepareAutomationTestMessage({
      ...req.body, subject: requestedSubject, body: requestedBody,
    }, {
      loadBooking: (id) => BookingBoardItem.findById(id).lean(),
      buildMainAttachments: (row) => buildIntroInvoiceAttachments(row, { cloudinaryClient: cloudinary }),
      buildExtrasAttachments: (row) => buildExtrasInvoiceAttachments(row, { cloudinaryClient: cloudinary }),
    });
    const bodyHtml = automationBodyToHtml(body);
    const html = `
      <div style="margin:0;padding:0;background:#ffffff;font-family:Arial,Helvetica,sans-serif;color:#111111;">
        <div style="max-width:720px;margin:0;padding:0;background:#ffffff;">
          <p style="margin:0 0 20px;font-size:16px;line-height:1.7;">${bodyHtml}</p>
          ${buildTscEmailFooter({ audience: req.body?.audience === "musician" ? "musician" : "client" })}
        </div>
      </div>`;

    const result = await sendEmail({
      to: INTRO_EMAIL_TEST_RECIPIENT,
      subject: `[TEST PREVIEW] ${subject}`,
      html,
      text: body,
      attachments,
      forceTo: INTRO_EMAIL_TEST_RECIPIENT,
      forceCc: [],
      forceBcc: [],
    });
    if (!result?.ok) {
      throw new Error(result?.error || "The automation preview could not be sent.");
    }

    return res.json({
      success: true,
      message: `Automation preview sent to ${INTRO_EMAIL_TEST_RECIPIENT}${attachments.length ? " with the issued invoice attached" : ""}.`,
      sentTo: INTRO_EMAIL_TEST_RECIPIENT,
      subject: `[TEST PREVIEW] ${subject}`,
      invoiceAttached: attachments.length > 0,
    });
  } catch (error) {
    return res.status(error.statusCode || 500).json({ success: false, message: error.message });
  }
});

router.post("/:id/intro-email/test", requireStaffAuth, async (req, res) => {
  try {
    if (!isTSCAdmin(req.user)) {
      return res.status(403).json({ success: false, message: "Admin only." });
    }
    const row = await findBookingBoardRow(req.params.id);
    if (!row) {
      return res.status(404).json({ success: false, message: "Booking not found." });
    }
    const email = buildIntroEmail(await withClientUploadLink(row));
    const missing = [
      !email.recipient && "client email",
      !resolveBookedActName({ board: row }) && "act name",
      !cleanString(row.eventType) && "event type",
      !cleanString(row.eventDateISO) && "event date",
      !cleanString(row.bookingRef || row.eventSheetLink) && "event sheet link",
    ].filter(Boolean);
    if (missing.length) {
      return res.status(400).json({
        success: false,
        message: `Complete the following booking fields first: ${missing.join(", ")}.`,
      });
    }
    const attachments = await buildIntroInvoiceAttachments(row, {
      cloudinaryClient: cloudinary,
    });
    const result = await sendEmail({
      to: INTRO_EMAIL_TEST_RECIPIENT,
      subject: email.subject,
      subjectPrefix: "[TEST PREVIEW]",
      html: email.html,
      text: email.text,
      attachments,
    });
    if (!result?.ok) {
      throw new Error(result?.error || "The intro email test could not be sent.");
    }
    return res.json({
      success: true,
      message: `Intro email test sent to ${INTRO_EMAIL_TEST_RECIPIENT}.`,
      sentTo: INTRO_EMAIL_TEST_RECIPIENT,
      messageId: result.messageId || "",
      invoiceAttached: Boolean(email.invoiceUrl),
      bookingSendStateChanged: false,
    });
  } catch (error) {
    console.error("❌ intro email test failed:", error);
    return res.status(500).json({
      success: false,
      message: "The intro email test could not be sent.",
    });
  }
});

router.post("/:id/intro-email/send", requireStaffAuth, async (req, res) => {
  try {
    if (!isTSCAdmin(req.user)) {
      return res.status(403).json({ success: false, message: "Admin only." });
    }
    const row = await findBookingBoardRow(req.params.id, { lean: false });
    if (!row) {
      return res.status(404).json({ success: false, message: "Booking not found." });
    }
    if (row.introEmailSentAt || row.importMetadata?.introAlreadySent === true) {
      return res.status(409).json({
        success: false,
        message: `The intro email was already sent to ${row.introEmailSentTo || "this client"}.`,
      });
    }
    const rowData = row.toObject();
    const email = buildIntroEmail(await withClientUploadLink(rowData));
    const missing = [
      !email.recipient && "client email",
      !resolveBookedActName({ board: row }) && "act name",
      !cleanString(row.eventType) && "event type",
      !cleanString(row.eventDateISO) && "event date",
      !cleanString(row.bookingRef || row.eventSheetLink) && "event sheet link",
    ].filter(Boolean);
    if (missing.length) {
      return res.status(400).json({
        success: false,
        message: `Complete the following booking fields first: ${missing.join(", ")}.`,
      });
    }
    // Validate before sending so an invalid imported row cannot cause an unrecorded delivery.
    await row.validate();
    const attachments = await buildIntroInvoiceAttachments(
      rowData,
      { cloudinaryClient: cloudinary },
    );
    const result = await sendEmail({
      to: email.recipient,
      cc: email.cc,
      bcc: "hello@thesupremecollective.co.uk",
      subject: email.subject,
      html: email.html,
      text: email.text,
      attachments,
    });
    if (!result?.ok) {
      throw new Error(result?.error || "The intro email could not be sent.");
    }
    row.introEmailSentAt = new Date();
    row.introEmailSentTo = email.recipient;
    row.introEmailMessageId = result.messageId || "";
    if (row.importMetadata?.clientAutomationReviewPending) {
      row.importMetadata.clientAutomationReviewPending = false;
      row.markModified("importMetadata");
    }
    await row.save();
    try {
      await ClientAutomationDelivery.findOneAndUpdate(
        {
          automationKey: INTRO_EMAIL_AUTOMATION_KEY,
          bookingId: row._id,
        },
        {
          $set: {
            cc: email.cc,
            automationNumber: INTRO_EMAIL_AUTOMATION_NUMBER,
            bookingRef: cleanString(row.bookingRef),
            recipient: email.recipient,
            subject: email.subject,
            status: "sent",
            attempts: 1,
            attemptedAt: row.introEmailSentAt,
            sentAt: row.introEmailSentAt,
            messageId: row.introEmailMessageId,
            invoiceAttached: attachments.length > 0,
            error: "",
            missingPrerequisites: [],
          },
        },
        { upsert: true, setDefaultsOnInsert: true },
      );
    } catch (deliveryError) {
      // The email has already been delivered, so preserve the successful send
      // and let introEmailSentAt continue to suppress Automation 1.
      console.error("Could not record manual intro email as Automation 1", {
        bookingId: String(row._id),
        message: deliveryError?.message,
      });
    }
    return res.json({
      success: true,
      message: `Intro email sent to ${email.recipient}.`,
      sentAt: row.introEmailSentAt,
      sentTo: row.introEmailSentTo,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

router.post("/:id/cancel", musicianAuth, async (req, res) => {
  try {
    if (!isTSCAdmin(req.user)) {
      return res.status(403).json({ success: false, message: "Admin only." });
    }

    const row = await findBookingBoardRow(req.params.id, { lean: false });
    if (!row) {
      return res.status(404).json({ success: false, message: "Booking not found." });
    }
    if (row.bookingStatus === "cancelled") {
      return res.status(409).json({
        success: false,
        message: "This booking has already been cancelled.",
      });
    }

    const cancellationFeeAmount = Math.max(0, toNumber(req.body?.cancellationFeeAmount));
    const reason = cleanString(req.body?.reason);
    const cancellationContentSid = cleanString(
      process.env.TWILIO_BOOKING_CANCELLATION_SID ||
        "HX2bf547f4a55a23d90adcd430d359076b",
    );
    if (!cancellationContentSid) {
      return res.status(503).json({
        success: false,
        message: "The approved WhatsApp cancellation template is not configured yet.",
      });
    }
    const activeStatuses = new Set(["accepted", "confirmed"]);
    const assigned = [
      ...(Array.isArray(row.assignedMusicians) ? row.assignedMusicians : []),
      ...(Array.isArray(row.bookingMusicians) ? row.bookingMusicians : []),
      ...(Array.isArray(row.bandLineup) ? row.bandLineup : []),
    ];
    const recipients = [...new Map(
      assigned
        .filter((member) => activeStatuses.has(cleanString(member?.status).toLowerCase()))
        .filter((member) => cleanString(member?.phone))
        .map((member) => [cleanString(member.phone).replace(/\D/g, ""), member]),
    ).values()];

    const notifiedMusicians = [];
    for (const musician of recipients) {
      try {
        const result = await sendWhatsAppMessage({
          to: cleanString(musician.phone),
          contentSid: cancellationContentSid,
          allowDefaultContentSid: false,
          requireTemplate: true,
          variables: buildMusicianCancellationWhatsAppVariables(row, musician),
          smsBody: "",
          allowSmsFallback: false,
          source: "booking-cancellation",
        });
        notifiedMusicians.push({
          name: cleanString(musician.name || `${musician.firstName || ""} ${musician.lastName || ""}`),
          email: cleanString(musician.email).toLowerCase(),
          phone: cleanString(musician.phone),
          channel: "whatsapp",
          messageId: cleanString(result?.sid),
          status: "sent",
          error: "",
        });
      } catch (error) {
        notifiedMusicians.push({
          name: cleanString(musician.name || `${musician.firstName || ""} ${musician.lastName || ""}`),
          email: cleanString(musician.email).toLowerCase(),
          phone: cleanString(musician.phone),
          channel: "whatsapp",
          messageId: "",
          status: "failed",
          error: cleanString(error?.message || "WhatsApp delivery failed"),
        });
      }
    }

    const now = new Date();
    const cancelAssignments = (members = []) => members.map((member) => ({
      ...(member?.toObject ? member.toObject() : member),
      status: activeStatuses.has(cleanString(member?.status).toLowerCase())
        ? "cancelled"
        : member?.status,
      paymentStatus: activeStatuses.has(cleanString(member?.status).toLowerCase())
        ? (cancellationFeeAmount > 0 ? "pending" : "cancelled")
        : member?.paymentStatus,
      notes: activeStatuses.has(cleanString(member?.status).toLowerCase())
        ? [cleanString(member?.notes), `Booking cancelled ${now.toISOString().slice(0, 10)}.`].filter(Boolean).join(" ")
        : member?.notes,
    }));

    row.bookingStatus = "cancelled";
    row.siteAutomationsEnabled = false;
    row.cancellation = {
      cancelledAt: now,
      cancelledBy: cleanString(req.user?.email || req.user?.name || req.user?._id),
      reason,
      cancellationFeeAmount,
      calendarCancelledAt: null,
      musiciansNotifiedAt: recipients.length ? now : null,
      notifiedMusicians,
    };
    row.assignedMusicians = cancelAssignments(row.assignedMusicians);
    row.bookingMusicians = cancelAssignments(row.bookingMusicians);
    row.bandLineup = cancelAssignments(row.bandLineup);
    row.bookingDetails = {
      ...(row.bookingDetails?.toObject ? row.bookingDetails.toObject() : row.bookingDetails || {}),
      assignedMusicians: row.assignedMusicians,
    };
    await row.save();

    const linkedBookingId = row.bookingId || row.sourceBookingId;
    const linkedBooking = linkedBookingId && mongoose.isValidObjectId(linkedBookingId)
      ? await Booking.findById(linkedBookingId).select("calendarEventId").lean()
      : null;
    const calendarEventId = cleanString(row.calendarEventId || linkedBooking?.calendarEventId);
    if (calendarEventId) {
      try {
        const { cancelCalendarInvite } = await import("../controllers/googleController.js");
        await cancelCalendarInvite({
          eventId: calendarEventId,
          dateISO: cleanString(row.eventDateISO),
          email: cleanString(recipients[0]?.email),
        });
        row.cancellation.calendarCancelledAt = now;
        await row.save();
      } catch (calendarError) {
        console.warn("⚠️ Booking cancelled but calendar event could not be cancelled:", calendarError?.message || calendarError);
      }
    }

    if (linkedBookingId && mongoose.isValidObjectId(linkedBookingId)) {
      await Booking.updateOne(
        { _id: linkedBookingId },
        {
          $set: {
            status: "cancelled",
            balanceStatus: "cancelled",
            siteAutomationsEnabled: false,
            "bookingDetails.assignedMusicians": row.assignedMusicians,
          },
        },
      );
    }

    const failed = notifiedMusicians.filter((entry) => entry.status === "failed");
    return res.json({
      success: true,
      row: row.toObject(),
      notifiedCount: notifiedMusicians.length - failed.length,
      failedNotifications: failed,
      message: failed.length
        ? `Booking cancelled, but ${failed.length} musician notification${failed.length === 1 ? "" : "s"} failed.`
        : `Booking cancelled and ${notifiedMusicians.length} musician${notifiedMusicians.length === 1 ? "" : "s"} notified.`,
    });
  } catch (error) {
    console.error("❌ booking cancellation failed:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "The booking could not be cancelled.",
    });
  }
});

router.put("/:id/review", musicianAuth, async (req, res) => {
  try {
    if (!isTSCAdmin(req.user)) {
      return res.status(403).json({ success: false, message: "Admin access required." });
    }

    const comment = cleanString(req.body?.comment);
    if (!comment) {
      return res.status(400).json({ success: false, message: "Review text is required." });
    }

    const validId = mongoose.isValidObjectId(req.params.id);
    const booking = validId ? await Booking.findById(req.params.id).lean() : null;
    let boardRow = validId ? await BookingBoardItem.findById(req.params.id) : null;
    if (!boardRow && booking) {
      boardRow = await BookingBoardItem.findOne({
        $or: [
          { sourceBookingId: booking._id },
          { bookingId: booking._id },
          ...(booking.bookingId ? [{ bookingRef: booking.bookingId }] : []),
        ],
      });
    }
    if (!boardRow && !booking) {
      return res.status(404).json({ success: false, message: "Booking row not found." });
    }

    const reviewId =
      cleanString(req.body?.reviewId || boardRow?.review?.reviewId) ||
      new mongoose.Types.ObjectId().toString();
    const bookingData = booking || {};
    const actIdCandidate = cleanString(
      req.body?.actId ||
        boardRow?.actId ||
        boardRow?.actsSummary?.[0]?.actId ||
        bookingData?.actsSummary?.[0]?.actId ||
        bookingData?.act,
    );
    let actId = mongoose.isValidObjectId(actIdCandidate)
      ? new mongoose.Types.ObjectId(actIdCandidate)
      : null;
    if (!actId) {
      const actNames = [
        boardRow?.actTscName,
        boardRow?.actName,
        boardRow?.actsSummary?.[0]?.tscName,
        boardRow?.actsSummary?.[0]?.name,
        bookingData?.actTscName,
        bookingData?.actName,
        bookingData?.actsSummary?.[0]?.tscName,
        bookingData?.actsSummary?.[0]?.name,
      ]
        .map(cleanString)
        .filter(Boolean);
      for (const actName of actNames) {
        const exactName = new RegExp(`^${escapeRegex(actName)}$`, "i");
        const matchedAct = await actModel
          .findOne({ $or: [{ tscName: exactName }, { name: exactName }] })
          .select("_id")
          .lean();
        if (matchedAct?._id) {
          actId = matchedAct._id;
          break;
        }
      }
    }

    const allocationSources = [
      boardRow?.assignedMusicians,
      boardRow?.bookingMusicians,
      boardRow?.bandLineup,
      boardRow?.bookingDetails?.assignedMusicians,
      bookingData?.assignedMusicians,
      bookingData?.bookingMusicians,
      bookingData?.bandLineup,
      bookingData?.bookingDetails?.assignedMusicians,
    ];
    const musicianIds = [
      ...new Set(
        allocationSources
          .flatMap((items) => (Array.isArray(items) ? items : []))
          .filter((item) => !item?.status || item.status === "confirmed")
          .map((item) => cleanString(item?.musicianId || item?._id))
          .filter((id) => mongoose.isValidObjectId(id)),
      ),
    ].map((id) => new mongoose.Types.ObjectId(id));

    const rating = Number(req.body?.rating);
    const requestedSource = cleanString(req.body?.source).toLowerCase();
    const reviewSource = ["google", "internal", "trustpilot", "other"].includes(requestedSource)
      ? requestedSource
      : "other";
    const receivedAt = new Date();
    const sharedReview = {
      reviewId,
      clientFirstName: cleanString(req.body?.clientFirstName),
      clientLastName: cleanString(req.body?.clientLastName),
      clientEmail: cleanString(req.body?.clientEmail).toLowerCase(),
      rating: rating >= 1 && rating <= 5 ? rating : undefined,
      comment,
      eventType: cleanString(req.body?.eventType || boardRow?.eventType),
      eventLocation: cleanString(req.body?.eventLocation || boardRow?.county || boardRow?.address),
      eventDate: req.body?.eventDate || boardRow?.eventDateISO || bookingData?.eventDate || bookingData?.date || undefined,
      eventMedia: Array.isArray(req.body?.eventMedia) ? req.body.eventMedia.filter(Boolean) : [],
      verified: true,
      source: "booking",
      bookingBoardItemId: boardRow?._id,
      bookingId: booking?._id || boardRow?.bookingId,
      actId: actId || undefined,
      createdAt: boardRow?.review?.receivedAt || new Date(),
    };
    const profileReview = { ...sharedReview };
    delete profileReview.clientEmail;

    if (boardRow) {
      boardRow.review = {
        ...(boardRow.review?.toObject ? boardRow.review.toObject() : boardRow.review || {}),
        ...sharedReview,
        source: reviewSource,
        received: true,
        receivedAt,
        nonGoogleReceivedAt:
          reviewSource === "google" ? boardRow?.review?.nonGoogleReceivedAt : receivedAt,
        googleReceivedAt:
          reviewSource === "google" ? receivedAt : boardRow?.review?.googleReceivedAt,
        linkedActId: actId || undefined,
        linkedMusicianIds: musicianIds,
      };
      await boardRow.save();
    }

    await actModel.updateMany(
      { "reviews.reviewId": reviewId },
      { $pull: { reviews: { reviewId } } },
    );
    await musicianModel.updateMany(
      { "reviews.reviewId": reviewId },
      { $pull: { reviews: { reviewId } } },
    );

    if (actId) {
      await actModel.updateOne(
        { _id: actId },
        { $push: { reviews: profileReview } },
      );
    }
    if (musicianIds.length) {
      await musicianModel.updateMany(
        { _id: { $in: musicianIds } },
        { $push: { reviews: profileReview } },
      );
    }

    return res.json({
      success: true,
      row: boardRow,
      linkedAct: Boolean(actId),
      linkedMusicianCount: musicianIds.length,
    });
  } catch (error) {
    console.error("❌ booking review save failed", error);
    return res.status(400).json({ success: false, message: error.message });
  }
});

// Saving a sequence does not send an email. The scheduled runner retains its allowlist gates.
router.post("/:id/birthday-review-sequence", musicianAuth, async (req, res) => {
  if (!isTSCAdmin(req.user)) return res.status(403).json({ success: false, message: "Only an administrator can set up review emails." });
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ success: false, message: "A valid booking is required." });
  try {
    const row = await enableBirthdayReviewSequence({ bookingModel: BookingBoardItem, bookingId: req.params.id });
    return res.json({ success: true, row });
  } catch (error) {
    return res.status(error.status || 400).json({ success: false, message: error.message });
  }
});

router.patch("/:id", musicianAuth, async (req, res) => {
  console.log("🟡 PATCH /board/bookings/:id", {
    id: req.params.id,
    body: req.body,
  });
  try {
    const rawBody = { ...req.body };
    if (Object.keys(rawBody).some(key => ['musicianPaymentAgreement', 'clientPaymentAgreement', 'agreedClientPaymentDateISO', 'starlingLegacyClearances'].some(field => key === field || key.startsWith(`${field}.`)))) return res.status(400).json({ success: false, message: 'Use the musician-payment consent workflow to record agreed payment terms.' });
    const cancellationKeys = Object.keys(rawBody).filter(key => key === "musicianCancellationPolicy" || key.startsWith("musicianCancellationPolicy."));
    if (cancellationKeys.length) {
      if (!isTSCAdmin(req.user)) return res.status(403).json({ success: false, message: "Only an administrator can edit musician cancellation terms." });
      if (cancellationKeys.some(key => key !== "musicianCancellationPolicy")) return res.status(400).json({ success: false, message: "Save the complete cancellation policy." });
      try { rawBody.musicianCancellationPolicy = normaliseMusicianCancellationPolicy(rawBody.musicianCancellationPolicy); }
      catch (error) { return res.status(400).json({ success: false, message: error.message }); }
    }
    if (Object.keys(rawBody).some(key => key === "reviewRequestPlan" || key.startsWith("reviewRequestPlan.")) && !isTSCAdmin(req.user)) {
      return res.status(403).json({ success: false, message: "Only an administrator can edit the review email sequence." });
    }
    const body = { ...normaliseBespokeLineup(protectBookingAssignmentPatch(rawBody)), updatedAt: new Date() };
    if (Object.prototype.hasOwnProperty.call(body, "siteAutomationsEnabled")) {
      const siteAutomationsEnabled = parseSiteAutomationsEnabled(
        body.siteAutomationsEnabled,
      );
      if (siteAutomationsEnabled === undefined) {
        delete body.siteAutomationsEnabled;
      } else {
        body.siteAutomationsEnabled = siteAutomationsEnabled;
      }
    }
    if (Object.prototype.hasOwnProperty.call(body, "eventType")) {
      body.eventType = normalizeEventType(body.eventType);
    }
    if (Object.prototype.hasOwnProperty.call(body, "agent")) {
      body.agent = normaliseAgent(body.agent);
    }
    if (body.bookingDetails?.eventType) {
      body.bookingDetails = {
        ...body.bookingDetails,
        eventType: normalizeEventType(body.bookingDetails.eventType),
      };
    }
    if (body.invoiceCompany || body.accounting?.invoiceCompany) {
      const invoiceCompany =
        String(body.invoiceCompany || body.accounting?.invoiceCompany || "TSC")
          .trim()
          .toUpperCase() === "BMM"
          ? "BMM"
          : "TSC";

      body.invoiceCompany = invoiceCompany;
      body.accounting = {
        ...(body.accounting || {}),
        invoiceCompany,
      };
    }

    // --- EXTRAS & MANUAL ADJUSTMENT PATCH LOGIC ---
    if (Array.isArray(body.extras)) {
      body.extras = body.extras.map((extra) => ({
        ...extra,
        quantity: Number(extra?.quantity || 1) || 1,
        price: Number(extra?.price || 0) || 0,
        appliedMinutes: Number(extra?.appliedMinutes || 0) || 0,
        billableMemberCount: Number(extra?.billableMemberCount || 0) || 0,
      }));
    }

    if (body.manualAdjustmentAmount !== undefined || body.manualAdjustmentLabel !== undefined) {
      body.manualAdjustment = {
        label: String(body.manualAdjustmentLabel || body.manualAdjustment?.label || ""),
        amount: Number(body.manualAdjustmentAmount ?? body.manualAdjustment?.amount ?? 0) || 0,
      };
    }

    if (Array.isArray(body.extras) || body.manualAdjustment) {
      body.bookingDetails = {
        ...(body.bookingDetails || {}),
        ...(Array.isArray(body.extras) ? { extras: body.extras } : {}),
        ...(body.manualAdjustment ? { manualAdjustment: body.manualAdjustment } : {}),
      };
    }

    if (Array.isArray(body.assignedMusicians)) {
      body.assignedMusicians = normaliseAssignedMusicians(body.assignedMusicians);
      body.bookingMusicians = body.assignedMusicians;
      body.bandLineup = body.assignedMusicians;
      body.bookingDetails = {
        ...(body.bookingDetails || {}),
        assignedMusicians: body.assignedMusicians,
      };
    }

    const isAdmin = isTSCAdmin(req.user);

    // Non-admins can only do lightweight row edits
    if (!isAdmin) {
      delete body.originalBookingTotal;
      delete body.grossValue;
      delete body.netCommission;
      delete body.totals;
      delete body.balanceAmountPence;
      delete body.amount;
      delete body.fee;
      delete body.actsSummary;
      delete body.performanceTimes;
      delete body.bookingDetails;
      delete body.accounting;
      delete body.invoiceCompany;
      delete body.extras;
      delete body.manualAdjustment;
      delete body.manualAdjustmentLabel;
      delete body.manualAdjustmentAmount;
      delete body.assignedMusicians;
      delete body.bookingMusicians;
      delete body.bandLineup;
      delete body.siteAutomationsEnabled;
    }

    // First try: treat :id as a real Booking _id
    const bookingDoc = await Booking.findById(req.params.id);
    console.log("🟡 PATCH target:", {
      foundBooking: Boolean(bookingDoc),
      id: req.params.id,
    });
    if (bookingDoc) {
      if (!isAdmin) {
        const reqMusicianId = toObjectIdString(
          req.user?.musicianId || req.user?._id || req.user?.id,
        );
        const reqEmail = String(req.user?.email || "").toLowerCase();

        const bookingEmails = [
          String(bookingDoc?.userEmail || "").toLowerCase(),
          String(bookingDoc?.clientEmail || "").toLowerCase(),
          String(bookingDoc?.userAddress?.email || "").toLowerCase(),
        ].filter(Boolean);

        const rowOwnerIds = [
          toObjectIdString(bookingDoc?.actOwnerMusicianId),
          toObjectIdString(bookingDoc?.userId),
        ].filter(Boolean);

        const canEditOwnBooking =
          (reqMusicianId && rowOwnerIds.includes(reqMusicianId)) ||
          (reqEmail && bookingEmails.includes(reqEmail));

        if (!canEditOwnBooking) {
          return res.status(403).json({
            success: false,
            message: "You can only edit bookings visible to your own account.",
          });
        }
      }

      const savedBooking = await applyBookingPatch(bookingDoc, body);
      const savedBookingDoc = savedBooking?.toObject
        ? savedBooking.toObject()
        : savedBooking;
      const firstAct =
        Array.isArray(savedBookingDoc?.actsSummary) &&
        savedBookingDoc.actsSummary.length
          ? savedBookingDoc.actsSummary[0]
          : null;
      const savedActId = String(
        firstAct?.actId || savedBookingDoc?.act || "",
      ).trim();
      const savedAct = savedActId
        ? await actModel
            .findById(savedActId)
            .select("_id name tscName extras paSystem lightingSystem")
            .lean()
        : null;
      const normalized = normalizeBookingToBoardRow(
        savedBooking,
        new Map(savedAct ? [[String(savedAct._id), savedAct]] : []),
      );

      const mirrorQuery = {
        $or: [
          { sourceBookingId: savedBooking._id },
          { bookingRef: savedBooking.bookingId },
          ...(savedBooking.sessionId ? [{ sessionId: savedBooking.sessionId }] : []),
        ],
      };
      const existingMirrorRow = await BookingBoardItem.findOne(mirrorQuery).lean();
      const mirrorAssignments = resolveBookingAssignmentsForUpsert({
        payload: body,
        existingBooking: savedBookingDoc,
        existingBoardRow: existingMirrorRow,
      });
      const deadlineInputsChanged =
        body.eventDateISO !== undefined ||
        body.eventDate !== undefined ||
        body.date !== undefined ||
        body.bookingDateISO !== undefined ||
        body.enquiryDateISO !== undefined;
      const mirrorInvoiceDueDateISO =
        body.invoiceDueDateISO !== undefined
          ? String(body.invoiceDueDateISO || "").slice(0, 10)
          : deadlineInputsChanged
            ? balanceDueISO({
                ...existingMirrorRow,
                invoiceDueDateISO: undefined,
                eventDateISO: isoDateOnly(
                  savedBooking?.eventDate ||
                    savedBooking?.date ||
                    body.eventDateISO ||
                    existingMirrorRow?.eventDateISO,
                ),
                bookingDateISO:
                  String(body.bookingDateISO || "").slice(0, 10) ||
                  isoDateOnly(savedBooking?.bookingDate) ||
                  existingMirrorRow?.bookingDateISO,
                enquiryDateISO:
                  String(body.enquiryDateISO || "").slice(0, 10) ||
                  existingMirrorRow?.enquiryDateISO,
                createdAt: existingMirrorRow?.createdAt || savedBooking?.createdAt,
              })
            : undefined;

      const mirrorPatch = {
        updatedAt: new Date(),
        ...(body.siteAutomationsEnabled !== undefined
          ? {
              siteAutomationsEnabled: body.siteAutomationsEnabled,
            }
          : {}),
        ...(body.eventDateISO !== undefined || body.eventDate !== undefined || body.date !== undefined
          ? { eventDateISO: isoDateOnly(savedBooking?.eventDate || savedBooking?.date) }
          : {}),
        ...(body.bookingDateISO !== undefined
          ? { bookingDateISO: String(body.bookingDateISO || "").slice(0, 10) }
          : {}),
        ...(body.songSuggestionsDueDateISO !== undefined
          ? { songSuggestionsDueDateISO: String(body.songSuggestionsDueDateISO || "").slice(0, 10) }
          : {}),
        ...(mirrorInvoiceDueDateISO !== undefined
          ? { invoiceDueDateISO: mirrorInvoiceDueDateISO }
          : {}),
        ...(body.enquiryDateISO !== undefined
          ? { enquiryDateISO: String(body.enquiryDateISO || "").slice(0, 10) }
          : {}),
        ...(body.originalBookingTotal != null ? { originalBookingTotal: Number(body.originalBookingTotal) } : {}),
        ...(body.musicianCancellationPolicy !== undefined ? { musicianCancellationPolicy: body.musicianCancellationPolicy } : {}),
        ...(body.agent !== undefined ? { agent: normaliseAgent(body.agent) } : {}),
        ...(body.actName !== undefined ? { actName: body.actName } : {}),
        ...(body.actTscName !== undefined ? { actTscName: body.actTscName } : {}),
        ...(body.address !== undefined ? { address: body.address } : {}),
        ...(body.county !== undefined ? { county: body.county } : {}),
        ...(body.lineupSelected !== undefined ? { lineupSelected: body.lineupSelected } : {}),
        ...(body.lineupMode !== undefined ? { lineupMode: body.lineupMode } : {}),
        ...(body.lineupSlots !== undefined ? { lineupSlots: body.lineupSlots } : {}),
        ...(Array.isArray(body.lineupComposition)
          ? { lineupComposition: body.lineupComposition }
          : {}),
        ...(body.bandSize !== undefined ? { bandSize: Number(body.bandSize || 0) || 0 } : {}),
        ...linkedBookingBoardLinkPatch(body),
        ...(body.arrivalTime !== undefined ? { arrivalTime: body.arrivalTime } : {}),
        ...(body.startTime !== undefined ? { startTime: body.startTime } : {}),
        ...(body.finishTime !== undefined ? { finishTime: body.finishTime } : {}),
        ...(body.performanceArea !== undefined ? { performanceArea: body.performanceArea } : {}),
        ...(body.clientFirstNames !== undefined
          ? { clientFirstNames: String(body.clientFirstNames || "").trim() }
          : {}),
        eventType:
          body.eventType !== undefined
            ? String(body.eventType || "").trim()
            : normalized?.eventType || savedBooking?.eventType || "",
        grossValue:
          Number(
            savedBooking?.totals?.fullAmount ||
              savedBooking?.amount ||
              savedBooking?.fee ||
              0,
          ) || 0,

        clientAddress: body.clientAddress || savedBooking?.clientAddress || "",
        clientEmail: body.clientEmail || savedBooking?.clientEmail || "",
        clientEmails: body.clientEmails || [],
        assignedMusicians: mirrorAssignments,
        bookingMusicians: mirrorAssignments,
        bandLineup: mirrorAssignments,
        accounting: savedBooking?.accounting || body.accounting || {},
        ...(body.payments && isPlainObject(body.payments)
          ? { payments: body.payments }
          : {}),
        invoiceCompany:
          savedBooking?.invoiceCompany ||
          savedBooking?.accounting?.invoiceCompany ||
          body.invoiceCompany ||
          body.accounting?.invoiceCompany ||
          "TSC",

        bookingDetails: {
          ...(normalized?.bookingDetails || savedBooking?.bookingDetails || {}),
          ...(Array.isArray(body.extras) ? { extras: body.extras } : {}),
          ...(body.manualAdjustment ? { manualAdjustment: body.manualAdjustment } : {}),
          assignedMusicians: mirrorAssignments,
        },
        extras: Array.isArray(body.extras)
          ? body.extras
          : Array.isArray(savedBooking?.extras)
            ? savedBooking.extras
            : Array.isArray(savedBooking?.bookingDetails?.extras)
              ? savedBooking.bookingDetails.extras
              : [],
        manualAdjustment:
          body.manualAdjustment ||
          savedBooking?.manualAdjustment ||
          savedBooking?.bookingDetails?.manualAdjustment ||
          { label: "", amount: 0 },
        manualAdjustmentLabel:
          body.manualAdjustment?.label ||
          savedBooking?.manualAdjustment?.label ||
          savedBooking?.bookingDetails?.manualAdjustment?.label ||
          "",
        manualAdjustmentAmount:
          Number(
            body.manualAdjustment?.amount ||
              savedBooking?.manualAdjustment?.amount ||
              savedBooking?.bookingDetails?.manualAdjustment?.amount ||
              0,
          ) || 0,
        actsSummary: Array.isArray(savedBooking?.actsSummary)
          ? savedBooking.actsSummary
          : [],
        performanceTimes: savedBooking?.performanceTimes || {},
        balancePaid: Boolean(savedBooking?.balancePaid),
        bandPaymentsSent: Boolean(savedBooking?.bandPaymentsSent),
        finishTime: normalized?.finishTime || "",
        arrivalTime: normalized?.arrivalTime || "",
        pdfUrl: savedBooking?.pdfUrl || "",
        contractUrl: savedBooking?.contractUrl || "",
      };

      const mirrorResult = await BookingBoardItem.updateMany(
        mirrorQuery,
        { $set: mirrorPatch },
      );

      console.log("🟢 Board mirror update result:", mirrorResult);

      // Return the same merged shape used by GET /board/bookings. Returning
      // only the core Booking here used to replace the live row with its
      // legacy act name, billing address and empty allocation arrays until a
      // later refresh (and could make confirmed musicians appear deleted).
      const roleUpgrade = isAdmin && existingMirrorRow
        ? await reconcileBookingRoleUpgrade(existingMirrorRow._id) : null;
      const updatedMirrorRow = roleUpgrade?.changed ? roleUpgrade.board : existingMirrorRow
        ? {
            ...existingMirrorRow,
            ...mirrorPatch,
            _id: existingMirrorRow._id,
            bookingBoardItemId: existingMirrorRow._id,
          }
        : null;
      const mergedResponseRow = updatedMirrorRow
        ? mergeRowData(normalized, updatedMirrorRow)
        : {
            ...normalized,
            ...(body.agent !== undefined ? { agent: body.agent } : {}),
            ...(body.actName !== undefined ? { actName: body.actName } : {}),
            ...(body.actTscName !== undefined
              ? { actTscName: body.actTscName }
              : {}),
            ...(body.address !== undefined ? { address: body.address } : {}),
            ...(body.county !== undefined ? { county: body.county } : {}),
          };

      return res.json({
        success: true,
        row: {
          ...mergedResponseRow,
          musicianCancellationNotice: musicianCancellationNotice(mergedResponseRow),
          ...(body.payments && isPlainObject(body.payments)
            ? { payments: body.payments }
            : {}),
          ...(body.songSuggestionsDueDateISO !== undefined
            ? {
                songSuggestionsDueDateISO: String(
                  body.songSuggestionsDueDateISO || "",
                ).slice(0, 10),
              }
            : {}),
        },
        source: "booking",
      });
    }

    // Fallback: plain manual BookingBoardItem row
    if (!isAdmin) {
      const existingRow = await BookingBoardItem.findById(req.params.id)
        .select("actOwnerMusicianId userEmail clientEmails")
        .lean();

      const reqMusicianId = toObjectIdString(
        req.user?.musicianId || req.user?._id || req.user?.id,
      );
      const reqEmail = String(req.user?.email || "").toLowerCase();
      const rowOwnerId = toObjectIdString(existingRow?.actOwnerMusicianId);

      const rowEmails = [
        String(existingRow?.userEmail || "").toLowerCase(),
        ...(Array.isArray(existingRow?.clientEmails)
          ? existingRow.clientEmails
          : []
        ).map((e) => String(e?.email || "").toLowerCase()),
      ].filter(Boolean);

      const canEditOwnRow =
        (reqMusicianId && rowOwnerId && reqMusicianId === rowOwnerId) ||
        (reqEmail && rowEmails.includes(reqEmail));

      if (!canEditOwnRow) {
        return res.status(403).json({
          success: false,
          message:
            "You can only edit booking board rows visible to your own account.",
        });
      }
    }

    const { bookingDetails: bodyBookingDetails, ...bodyWithoutBookingDetails } = body;
    delete bodyWithoutBookingDetails.replaceAssignedMusicians;
    if (isBespokeLineup(bodyWithoutBookingDetails)) {
      const existing = await BookingBoardItem.findById(req.params.id).select("actsSummary").lean();
      bodyWithoutBookingDetails.actsSummary = (existing?.actsSummary || []).map((summary, index) => index === 0
        ? updateBespokeSummary(summary, bodyWithoutBookingDetails) : summary);
    }

    const deadlineInputsChanged =
      bodyWithoutBookingDetails.eventDateISO !== undefined ||
      bodyWithoutBookingDetails.eventDate !== undefined ||
      bodyWithoutBookingDetails.date !== undefined ||
      bodyWithoutBookingDetails.bookingDateISO !== undefined ||
      bodyWithoutBookingDetails.enquiryDateISO !== undefined;
    if (
      deadlineInputsChanged &&
      bodyWithoutBookingDetails.invoiceDueDateISO === undefined
    ) {
      const existingDeadlineRow = await BookingBoardItem.findById(req.params.id)
        .select(
          "eventDateISO bookingDateISO enquiryDateISO invoiceDueDateISO createdAt paymentTermsVersion agent",
        )
        .lean();
      const recalculatedInvoiceDueDateISO = balanceDueISO({
        ...existingDeadlineRow,
        ...bodyWithoutBookingDetails,
        invoiceDueDateISO: undefined,
      });
      if (recalculatedInvoiceDueDateISO) {
        bodyWithoutBookingDetails.invoiceDueDateISO =
          recalculatedInvoiceDueDateISO;
      }
    }

    if (bodyWithoutBookingDetails.depositAmount !== undefined) {
      const depositAmount = Number(bodyWithoutBookingDetails.depositAmount || 0) || 0;
      bodyWithoutBookingDetails.payments = {
        ...(isPlainObject(bodyWithoutBookingDetails.payments)
          ? bodyWithoutBookingDetails.payments
          : {}),
        depositAmount,
        depositChargedAmount: depositAmount,
      };
      delete bodyWithoutBookingDetails.depositAmount;
    }

    // BookingBoardItem stores the deposit under payments, not totals. Keeping
    // totals in the request is useful for core bookings, but it must not be the
    // only place a manual board row tries to persist the value.
    delete bodyWithoutBookingDetails.totals;

    const bookingDetailsPatch = {
      ...(bodyBookingDetails || {}),
      ...(Array.isArray(body.extras) ? { extras: body.extras } : {}),
      ...(body.manualAdjustment
        ? { manualAdjustment: body.manualAdjustment }
        : {}),
    };

    const row = await BookingBoardItem.findByIdAndUpdate(
      req.params.id,
      {
        $set: {
          ...bodyWithoutBookingDetails,
          ...(Object.keys(bookingDetailsPatch).length
            ? { bookingDetails: bookingDetailsPatch }
            : {}),
        },
      },
      { new: true },
    );

    if (!row) {
      return res.status(404).json({
        success: false,
        message: "Booking board row not found.",
      });
    }

    if (
      Object.prototype.hasOwnProperty.call(
        bodyWithoutBookingDetails,
        "siteAutomationsEnabled",
      )
    ) {
      await mirrorSiteAutomationSettingToLinkedBookings(
        row,
        bodyWithoutBookingDetails.siteAutomationsEnabled,
      );
    }

    if (isAdmin) {
      const roleUpgrade = await reconcileBookingRoleUpgrade(row._id);
      if (roleUpgrade.changed) row = await BookingBoardItem.findById(row._id);
    }

    if (row.bookingId && bodyWithoutBookingDetails.songSuggestionsDueDateISO !== undefined) {
      await Booking.updateOne(
        { _id: row.bookingId },
        {
          $set: {
            songSuggestionsDueDateISO: String(
              bodyWithoutBookingDetails.songSuggestionsDueDateISO || "",
            ).slice(0, 10),
            "bookingDetails.songSuggestionsDueDateISO": String(
              bodyWithoutBookingDetails.songSuggestionsDueDateISO || "",
            ).slice(0, 10),
          },
        },
      );
    }

    // The public event sheet reads from the linked Booking, not the board row.
    // Keep the booking's structural event type authoritative while preserving
    // every other client-supplied event-sheet answer.
    if (bodyWithoutBookingDetails.eventType !== undefined) {
      const eventType = normalizeEventType(bodyWithoutBookingDetails.eventType);
      const linkedBookingIds = [row.sourceBookingId, row.bookingId].filter((id) =>
        mongoose.isValidObjectId(id),
      );
      const linkedBookingFilters = [
        ...linkedBookingIds.map((id) => ({ _id: id })),
        ...(row.bookingRef ? [{ bookingId: row.bookingRef }] : []),
      ];

      if (linkedBookingFilters.length) {
        await Booking.updateOne(
          { $or: linkedBookingFilters },
          {
            $set: {
              eventType,
              "bookingDetails.eventType": eventType,
              "eventSheet.answers.event_type": eventType,
              updatedAt: new Date(),
            },
          },
        );
      }
    }

    return res.json({
      success: true,
      row: { ...row.toObject(), musicianCancellationNotice: musicianCancellationNotice(row) },
      source: "board",
    });
  } catch (e) {
    return res.status(400).json({
      success: false,
      message: e.message,
    });
  }
});

const syncBoardRowToFinance = async (row) => {
  const eventDateISO = String(row.eventDateISO || "").slice(0, 10);
  const eventMonth = eventDateISO ? eventDateISO.slice(0, 7) : "";

  const grossValue = round2(row.grossValue || 0);
  const depositPaid = round2(
    row?.payments?.depositChargedAmount ||
      row?.payments?.depositAmount ||
      row?.depositAmount ||
      0,
  );

  const acc = row.accounting || {};
  const commissionGross = round2(acc.commissionGross || depositPaid || 0);
  const commissionVat = round2(
    acc.commissionVat || commissionGross * (0.2 / 1.2),
  );
  const commissionNet = round2(
    acc.commissionNet || commissionGross - commissionVat,
  );
  const passThroughGross = round2(
    acc.passThroughGross || Math.max(grossValue - commissionGross, 0),
  );

  const balanceDue = round2(Math.max(grossValue - depositPaid, 0));
  const expectedBalanceDueDateISO = thursdayInWeekBeforeISO(eventDateISO);

  const payload = {
    boardRowId: row._id,
    sourceBookingId: row.bookingId || row.sourceBookingId || null,
    bookingRef: row.bookingRef || String(row._id),
    invoiceCompany: row.invoiceCompany || row.accounting?.invoiceCompany || "TSC",
    clientName: row.clientFirstNames || row.clientName || row.bookerName || "",
    clientEmail:
      row?.clientEmails?.find?.((e) => e?.email)?.email ||
      row.clientEmail ||
      row.userEmail ||
      "",
    eventDateISO,
    eventMonth,
    agent: row.agent || "",
    actName: row.actName || "",
    actTscName: row.actTscName || "",
    grossValue,
    commissionGross,
    commissionVat,
    commissionNet,
    passThroughGross,
    depositPaid,
    balanceDue,
    expectedCashDateISO: expectedBalanceDueDateISO || eventDateISO,
    expectedBalanceDueDateISO,
    status:
      row?.payments?.balancePaymentReceived || row?.balancePaid
        ? "paid"
        : depositPaid > 0
          ? "balance_due"
          : "forecast",
    source: "booking_board",
    rawSnapshot: row,
  };

  return financeForecastBookingModel.findOneAndUpdate(
    {
      $or: [{ boardRowId: row._id }, { bookingRef: payload.bookingRef }],
    },
    { $set: payload },
    { new: true, upsert: true },
  );
};

router.post("/bulk-import-csv", musicianAuth, async (req, res) => {
  try {
    if (!isTSCAdmin(req.user)) {
      return res.status(403).json({ success: false, message: "Admin only." });
    }

    const { csv } = req.body || {};

    if (!csv || typeof csv !== "string") {
      return res.status(400).json({
        success: false,
        message: "CSV string is required in req.body.csv",
      });
    }

    const records = parse(csv, {
      columns: true,
      skip_empty_lines: true,
      trim: true,
      bom: true,
    });

    if (!records.length) {
      return res.status(400).json({
        success: false,
        message: "CSV had no rows.",
      });
    }

    const results = [];
    const errors = [];
    let syncedToFinance = 0;

    for (const [index, row] of records.entries()) {
      try {
        const bookingRef = String(
          row.bookingRef ||
            row["Booking Ref"] ||
            row["Reference"] ||
            row.ref ||
            "",
        ).trim();

        if (!bookingRef) {
          throw new Error("Missing bookingRef / Booking Ref");
        }

        const grossValue =
          Number(row.grossValue || row["Gross"] || row["Gross Value"] || 0) ||
          0;

        const commissionGross =
          Number(row.commissionGross || row["Commission"] || 0) || 0;

        const passThroughGross =
          Number(
            row.passThroughGross ||
              row["Pass-through"] ||
              row["Band Fee"] ||
              Math.max(grossValue - commissionGross, 0),
          ) || 0;

        const vatRate = Number(row.vatRate || row["VAT Rate"] || 0.2) || 0.2;
        const { vat: commissionVat, net: commissionNet } =
          calcVatFromVatInclusiveGross(commissionGross, vatRate);

        const email = String(
          row.clientEmail || row["Client Email"] || row.email || "",
        ).trim();
        const siteAutomationsEnabled = readSiteAutomationsEnabled(row);

        const existingInvoiceCompany = bookingBoardInvoiceCompany({}, await BookingBoardItem.findOne({bookingRef}).select("invoiceCompany accounting.invoiceCompany").lean() || {});
        const boardPatch = {
          bookingRef,
          ...(siteAutomationsEnabled !== undefined
            ? { siteAutomationsEnabled }
            : {}),

          invoiceCompany:
            String(row.invoiceCompany || row["Invoice Company"] || existingInvoiceCompany)
              .trim()
              .toUpperCase() === "BMM"
              ? "BMM"
              : "TSC",

          bookerName: String(row.bookerName || row["Booker Name"] || "").trim(),
          clientFirstNames: String(
            row.clientFirstNames ||
              row["Client Name"] ||
              row["Client First Names"] ||
              "",
          ).trim(),

          clientEmails: email ? [{ email }] : [],
          clientAddress: String(
            row.clientAddress || row["Client Address"] || "",
          ).trim(),

          eventDateISO: normaliseDate(row.eventDateISO || row["Event Date"]),
          enquiryDateISO: String(
            row.enquiryDateISO || row["Enquiry Date"] || "",
          ).slice(0, 10),
          bookingDateISO: String(
            row.bookingDateISO || row["Booking Date"] || "",
          ).slice(0, 10),

          grossValue,
          agent: normaliseAgent(row.agent || row["Agent"]),

          eventType: String(row.eventType || row["Event Type"] || "").trim(),
          actName: String(row.actName || row["Act"] || "").trim(),
          actTscName: String(
            row.actTscName || row["Act TSC Name"] || row["TSC Name"] || "",
          ).trim(),

          address: String(row.address || row["Venue Address"] || "").trim(),
          county: String(row.county || row["County"] || "").trim(),

          lineupSelected: String(
            row.lineupSelected || row["Lineup"] || "",
          ).trim(),
          arrivalTime: String(row.arrivalTime || row["Arrival"] || "").trim(),
          finishTime: String(row.finishTime || row["Finish"] || "").trim(),

          paymentLink: String(
            row.paymentLink || row["Payment Link"] || "",
          ).trim(),
          invoiceUrl: String(row.invoiceUrl || row["Invoice URL"] || "").trim(),
          invoicePdfUrl: String(
            row.invoicePdfUrl || row["Invoice PDF URL"] || "",
          ).trim(),

          accounting: {
            invoiceCompany:
              String(row.invoiceCompany || row["Invoice Company"] || existingInvoiceCompany)
                .trim()
                .toUpperCase() === "BMM"
                ? "BMM"
                : "TSC",
            paymentStage: "",
            vatRate,
            commissionGross: round2(commissionGross),
            commissionVat,
            commissionNet,
            passThroughGross: round2(passThroughGross),
            currency: "GBP",
          },

          payments: {
            depositAmount:
              Number(row.depositPaid || row["Deposit Paid"] || 0) || 0,
            depositChargedAmount:
              Number(row.depositPaid || row["Deposit Paid"] || 0) || 0,
            balancePaymentReceived: false,
            bandPaymentsSent: false,
          },

          assignedMusicians: [],
          bookingMusicians: [],
          bandLineup: [],

          bookingDetails: {
            eventType: String(row.eventType || row["Event Type"] || "").trim(),
            evening: { sets: [] },
            djServicesBooked:
              String(row.djServicesBooked || row["DJ"] || "")
                .trim()
                .toLowerCase() === "yes",
            assignedMusicians: [],
          },

          allocation: { status: "in_progress", gaps: [] },
          review: { requestedCount: 0, received: false, source: "internal" },
          updatedAt: new Date(),
        };

        const saved = await BookingBoardItem.findOneAndUpdate(
          { bookingRef },
          { $set: boardPatch, $setOnInsert: { createdAt: new Date() } },
          { new: true, upsert: true },
        );

        if (siteAutomationsEnabled === false) {
          await mirrorSiteAutomationSettingToLinkedBookings(saved, false);
        }

        const forecast = await syncBoardRowToFinance(
          saved.toObject ? saved.toObject() : saved,
        );

        results.push(saved);
        syncedToFinance += forecast ? 1 : 0;
      } catch (err) {
        errors.push({
          row: index + 2,
          error: err.message,
          raw: row,
        });
      }
    }

    return res.json({
      success: errors.length === 0,
      imported: results.length,
      syncedToFinance,
      failed: errors.length,
      errors,
      rows: results,
    });
  } catch (error) {
    console.error("❌ bulk-import-csv failed:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "CSV import failed.",
    });
  }
});

router.post(
  "/bulk-import-csv-file",
  musicianAuth,
  upload.single("file"),
  async (req, res) => {
    try {
      if (!isTSCAdmin(req.user)) {
        return res.status(403).json({ success: false, message: "Admin only." });
      }

      if (!req.file?.buffer) {
        return res.status(400).json({
          success: false,
          message: "Upload a CSV file using form field name: file",
        });
      }

      const csv = req.file.buffer.toString("utf8");

      const records = parse(csv, {
        columns: true,
        skip_empty_lines: true,
        trim: true,
        bom: true,
      });

      const usableRecords = records.filter(looksLikeRealBookingRow);
const results = [];
const errors = [];
let syncedToFinance = 0;

for (const [index, row] of usableRecords.entries()) {
  try {
    const bookingRef =
      cleanString(row.bookingRef) ||
      cleanString(row.Reference) ||
      `IMPORT-${normaliseDate(row.eventDateISO)}-${cleanString(row.clientFirstNames)
        .replace(/\s+/g, "-")
        .toUpperCase()}`;

    const grossValue = toNumber(
      row.grossValue || row["Subtotal (after deposit taken) / Balance"]
    );

    const commissionGross = toNumber(
      row.commissionGross || row["Musican Fee on gig"]
    );

    const passThroughGross = toNumber(
      row.passThroughGross || row.Travel || Math.max(grossValue - commissionGross, 0)
    );

    const vatRate = 0.2;
    const { vat: commissionVat, net: commissionNet } =
      calcVatFromVatInclusiveGross(commissionGross, vatRate);
    const siteAutomationsEnabled = readSiteAutomationsEnabled(row);

    const existingInvoiceCompany = bookingBoardInvoiceCompany({}, await BookingBoardItem.findOne({bookingRef}).select("invoiceCompany accounting.invoiceCompany").lean() || {});
    const boardPatch = {
      bookingRef,
      ...(siteAutomationsEnabled !== undefined
        ? { siteAutomationsEnabled }
        : {}),
      invoiceCompany:
        String(row.invoiceCompany || row["Invoice Company"] || existingInvoiceCompany)
          .trim()
          .toUpperCase() === "BMM"
          ? "BMM"
          : "TSC",
      clientFirstNames: cleanString(row.clientFirstNames),
      eventDateISO: normaliseDate(row.eventDateISO),
      bookingDateISO: normaliseDate(row.bookingDateISO),
      enquiryDateISO: normaliseDate(row.enquiryDateISO),

    agent: normaliseAgent(row.agent),
      eventType: cleanString(row.eventType),
      actName: cleanString(row.actName),
      county: cleanString(row.county),
      address: cleanString(row.address),

      grossValue,

      accounting: {
        invoiceCompany:
          String(row.invoiceCompany || row["Invoice Company"] || existingInvoiceCompany)
            .trim()
            .toUpperCase() === "BMM"
            ? "BMM"
            : "TSC",
        paymentStage: "",
        vatRate,
        commissionGross: round2(commissionGross),
        commissionVat,
        commissionNet,
        passThroughGross: round2(passThroughGross),
        currency: "GBP",
      },

      payments: {
        depositAmount: 0,
        depositChargedAmount: 0,
        balancePaymentReceived: false,
        bandPaymentsSent: false,
      },

      assignedMusicians: [],
      bookingMusicians: [],
      bandLineup: [],

      bookingDetails: {
        eventType: cleanString(row.eventType),
        evening: { sets: [] },
        djServicesBooked: false,
        assignedMusicians: [],
      },

      allocation: { status: "in_progress", gaps: [] },
      review: { requestedCount: 0, received: false, source: "internal" },
      updatedAt: new Date(),
    };

    const saved = await BookingBoardItem.findOneAndUpdate(
      { bookingRef },
      { $set: boardPatch, $setOnInsert: { createdAt: new Date() } },
      { new: true, upsert: true }
    );

    if (siteAutomationsEnabled === false) {
      await mirrorSiteAutomationSettingToLinkedBookings(saved, false);
    }

    const forecast = await syncBoardRowToFinance(
      saved.toObject ? saved.toObject() : saved
    );

    results.push(saved);
    syncedToFinance += forecast ? 1 : 0;
  } catch (err) {
    errors.push({
      row: index + 2,
      error: err.message,
      raw: row,
    });
  }
}

return res.json({
  success: errors.length === 0,
  totalRowsInCsv: records.length,
  usableRows: usableRecords.length,
  skippedRows: records.length - usableRecords.length,
  imported: results.length,
  syncedToFinance,
  failed: errors.length,
  errors,
  preview: results.slice(0, 5),
});

    } catch (error) {
      console.error("❌ bulk-import-csv-file failed:", error);
      return res.status(500).json({
        success: false,
        message: error.message || "CSV file import failed.",
      });
    }
  }
);

router.post("/bulk-import", musicianAuth, async (req, res) => {
  try {
    const items = Array.isArray(req.body?.bookings)
      ? req.body.bookings
      : Array.isArray(req.body)
        ? req.body
        : [];

    if (!items.length) {
      return res.status(400).json({
        success: false,
        message: "Send an array of bookings, or { bookings: [...] }.",
      });
    }

    const results = [];
    const errors = [];

    for (const [index, item] of items.entries()) {
      try {
        const row = normaliseImportRow(item);

        if (!row.bookingRef) {
          throw new Error("Missing bookingRef/ref/reference.");
        }

        const existingInvoiceRow = await BookingBoardItem.findOne({bookingRef:row.bookingRef}).select("invoiceCompany accounting.invoiceCompany").lean();
        row.invoiceCompany = bookingBoardInvoiceCompany({...item,invoiceCompany:item.invoiceCompany||item.invoice_company},existingInvoiceRow||{});
        row.accounting.invoiceCompany = row.invoiceCompany;
        const saved = await BookingBoardItem.findOneAndUpdate(
          { bookingRef: row.bookingRef },
          {
            $set: row,
            $setOnInsert: { createdAt: new Date() },
          },
          { new: true, upsert: true },
        );

        if (row.siteAutomationsEnabled === false) {
          await mirrorSiteAutomationSettingToLinkedBookings(saved, false);
        }

        results.push(saved);
      } catch (error) {
        errors.push({
          index,
          bookingRef: item?.bookingRef || item?.ref || "",
          error: error.message,
        });
      }
    }

    return res.json({
      success: true,
      imported: results.length,
      failed: errors.length,
      errors,
      rows: results,
    });
  } catch (error) {
    console.error("❌ POST /board/bookings/bulk-import failed:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Bulk import failed.",
    });
  }
});

router.delete("/:id", musicianAuth, async (req, res) => {
  try {
    if (!isTSCAdmin(req.user)) {
      return res.status(403).json({ success: false, message: "Admin only." });
    }

    const row = await BookingBoardItem.findByIdAndDelete(req.params.id).lean();

    if (!row) {
      return res.status(404).json({
        success: false,
        message: "Booking board row not found.",
      });
    }

    await financeForecastBookingModel.deleteMany({
      $or: [
        { boardRowId: row._id },
        { bookingRef: row.bookingRef },
      ],
    });

    return res.json({
      success: true,
      deletedBoardRowId: row._id,
      bookingRef: row.bookingRef,
    });
  } catch (error) {
    console.error("❌ DELETE /board/bookings/:id failed:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Could not delete booking.",
    });
  }
});

export default router;
