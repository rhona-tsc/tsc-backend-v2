import { availabilityEnquiryScopeState } from '../services/availabilityEnquiryScope.js';
import {activeAllocationHold} from '../utils/bookingAllocationPolicy.js';
// cron/chaseAndEscalate.js
import EnquiryMessage from "../models/EnquiryMessage.js";
import AvailabilityModel from "../models/availabilityModel.js";
import BookingBoardItem from "../models/bookingBoardItem.js";
import { sendWhatsAppMessage, fetchWhatsAppMessageStatus, toE164 } from "../utils/twilioClient.js";
import { createBookingReminderRunner } from '../services/bookingReminderService.js';
import { findMusicianByIdOrSlug } from '../services/musicianIdentityService.js';
import { createAvailabilityReminderRunner } from "../services/availabilityReminderService.js";
import {
  escalateToNextDeputy,
  reconcilePendingRoleOffer,
  sanitizeFee,
} from "../controllers/allocationController.js";
import {
  validAvailabilityRecipientName,
} from "../utils/enquiryAutomationEligibility.js";

const AVAILABILITY_REMINDER_SID = String(
  process.env.TWILIO_AVAILABILITY_REMINDER_SID ||
    "HXfda06289224c64c8821b3fb5425bf53b",
).trim();

const AVAILABILITY_FINAL_REMINDER_SID = String(
  process.env.TWILIO_AVAILABILITY_FINAL_REMINDER_SID ||
    "HXa063207c0b9e26192622293604b6dac3",
).trim();

const failureEmailFor = ({ firstName, actName, date, phone, reminderLabel }) => ({
  to: String(
    process.env.WHATSAPP_FAILURE_EMAIL ||
      process.env.ALLOCATION_FAILURE_EMAIL ||
      process.env.ADMIN_EMAIL ||
      "rhona@thesupremecollective.co.uk",
  ).trim(),
  subject: `WhatsApp ${reminderLabel} failed: ${firstName} — ${actName}`,
  text: [
    `The ${reminderLabel} WhatsApp could not be delivered. No SMS fallback was sent.`,
    `Musician: ${firstName}`,
    `Act: ${actName}`,
    `Date: ${date}`,
    `Phone: ${phone}`,
  ].join("\n"),
});

const sendRepeatRequest = async ({ msg, firstName }) => {
  const smsBody =
    `Hi ${firstName}, just following up from the above. Booking request for ` +
    `${msg.formattedDate || msg.meta?.MetaISODate} at ` +
    `${msg.formattedAddress || msg.meta?.MetaAddress} with ${msg.meta?.actName || "the band"}. ` +
    `Role: ${msg.duties || "performance"}. Fee: £${sanitizeFee(msg.fee)}. ` +
    `Reply YES (YESBOOK_${msg.enquiryId}) or NO (NOBOOK_${msg.enquiryId}). 🤍 TSC`;

  return sendWhatsAppMessage({
    to: String(msg.phone).startsWith("whatsapp:") ? msg.phone : `whatsapp:${msg.phone}`,
    contentSid: process.env.TWILIO_INSTRUMENTALIST_BOOKING_REQUEST_SID,
    allowDefaultContentSid: false,
    requestId: msg.enquiryId,
    variables: {
      "1": firstName,
      "2": msg.formattedDate || msg.meta?.MetaISODate,
      "3": msg.formattedAddress || msg.meta?.MetaAddress,
      "4": sanitizeFee(msg.fee),
      "5": msg.duties || "performance",
      "6": msg.meta?.actName || "the band",
      "7": msg.enquiryId,
    },
    smsBody,
    allowSmsFallback: false,
    source: "booking-request-reminder",
    requireOpportunityDetails: true,
    opportunityDetails: {
      actName: msg.meta?.actName,
      date: msg.formattedDate || msg.meta?.MetaISODate,
      address: msg.formattedAddress || msg.meta?.MetaAddress,
      duties: msg.duties,
      fee: msg.fee,
    },
    failureEmail: failureEmailFor({
      firstName,
      actName: msg.meta?.actName || "booking",
      date: msg.formattedDate || msg.meta?.MetaISODate || "Not recorded",
      phone: msg.phone,
      reminderLabel: "booking reminder",
    }),
  });
};

const sendAvailabilityReminder = async ({ row, final = false }) => {
  const firstName = String(row.contactName || row.musicianName || "").trim().split(/\s+/)[0];
  const actName = String(row.actName || "").trim();
  const date = String(row.formattedDate || row.dateISO || "").trim();
  const address = String(row.formattedAddress || "").trim();
  const duties = String(row.duties || "").trim();
  const fee = String(row.fee || "").replace(/[^0-9.]/g, "");
  const requestId = String(row.requestId || row.enquiryId || "").trim();
  const reminderLabel = final ? "final availability reminder" : "availability reminder";

  if (!validAvailabilityRecipientName(firstName)) {
    throw new Error("Availability reminder blocked: recipient name is missing or invalid");
  }

  return sendWhatsAppMessage({
    to: row.phone,
    contentSid: final ? AVAILABILITY_FINAL_REMINDER_SID : AVAILABILITY_REMINDER_SID,
    allowDefaultContentSid: false,
    requestId,
    variables: {
      "1": firstName,
      "2": actName,
      "3": date,
      "4": address,
      "5": fee,
      "6": duties,
      "7": requestId,
    },
    smsBody: "",
    allowSmsFallback: false,
    source: final ? "availability-final-reminder" : "availability-reminder",
    requireOpportunityDetails: true,
    opportunityDetails: { actName, date, address, duties, fee },
    failureEmail: failureEmailFor({
      firstName,
      actName,
      date,
      phone: row.phone,
      reminderLabel,
    }),
  });
};

export { availabilityEnquiryScopeState as availabilityReminderScopeState };
const availabilityReminderScopeState = availabilityEnquiryScopeState;

export const runAvailabilityChasers = createAvailabilityReminderRunner({
  Availability: AvailabilityModel,
  getScopeState: availabilityReminderScopeState,
  getOriginalDelivery: async row => {
    const original = await fetchWhatsAppMessageStatus(row.messageSidOut);
    return toE164(original.to) === toE164(row.phone)
      ? original : { status: "recipient-mismatch" };
  },
  sendReminder: sendAvailabilityReminder,
  enabled: () => String(process.env.TWILIO_AVAILABILITY_REMINDERS_ENABLED || "true")
    .trim().toLowerCase() !== "false",
});

export const runChaseAndEscalation = createBookingReminderRunner({
  Messages: EnquiryMessage,
  prepare: async msg => {
    if (msg.meta?.urgentSearchJobId) return { active: false };
    const board = msg.bookingBoardItemId
      ? await BookingBoardItem.findById(msg.bookingBoardItemId).lean() : null;
    if (!board || board.bookingStatus === 'cancelled' || board.cancellation?.cancelledAt ||
        activeAllocationHold(board, msg.roleSlotId)) return { active: false };
    const reconciliation = await reconcilePendingRoleOffer(msg);
    if (reconciliation?.resolved) return { active: false };
    const musician = await findMusicianByIdOrSlug(msg.musicianId);
    return { active: true, firstName: musician?.firstName || musician?.basicInfo?.firstName || 'there' };
  },
  getDelivery: async (sid, msg) => {
    const musician = await findMusicianByIdOrSlug(msg.musicianId);
    const phone = toE164(musician?.phone || musician?.phoneNumber || musician?.basicInfo?.phone);
    if (!musician || !phone || phone !== toE164(msg.phone)) return { status: 'contact-changed' };
    if (!sid) return { status: 'unknown' };
    const receipt = await fetchWhatsAppMessageStatus(sid);
    return toE164(receipt.to) === toE164(msg.phone) ? receipt : { status: 'recipient-mismatch' };
  },
  sendReminder: sendRepeatRequest,
  escalate: escalateToNextDeputy,
});
