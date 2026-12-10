import {clientEventSheetUrl, externalClientLink, clientAutomationReviewPending} from '../utils/bookingClientLinks.js';
import {brandedClientAutomationEmail} from '../utils/brandedClientAutomationEmail.js';
import {hasSeparateDetailsReminders, separateDetailsEmail, referralSendISO, referralEmail} from '../utils/bookingClientSequence.js';
import { balanceDueISO, balanceReminderISO, BALANCE_PAYMENT_POLICY } from '../utils/balanceDueDate.js';
import { automationCc } from "../utils/automationCc.js";
import { AutomationConfig } from "../models/automationConfigModel.js";
import { exclusiveReviewPlan, reviewPlanItems, reviewPlanSchedule, renderReviewPlanEmail } from "../utils/reviewRequestPlan.js";
import { automationBodyToHtml } from "../utils/automationEmailTemplate.js";
import { collisionFreeAddOnDay } from "../utils/addOnAutomationDate.js";
import BookingBoardItem from "../models/bookingBoardItem.js";
import Booking from "../models/bookingModel.js";
import ClientAutomationDelivery from "../models/clientAutomationDeliveryModel.js";
import Act from "../models/actModel.js";
import cloudinary from "../config/cloudinary.js";
import sendEmail from "../utils/sendEmail.js";
import { isEncoreBooking } from "../utils/encoreSettlement.js";
import { buildIntroInvoiceAttachments, buildExtrasInvoiceAttachments } from "../utils/introInvoiceAttachment.js";
import { automation37SendISO } from "../utils/automation37Schedule.js";
import { prepareEventDetailsReminderRule, renderEventDetailsReminderConditions, eventDetailsExtrasState } from "../utils/automation37Extras.js";
import { buildTscEmailFooter, escapeEmailHtml } from "../utils/tscEmailBranding.js";
import { buildBandSheetShareUrl } from "../utils/bandSheetUrl.js";
import { finalDetailsDueISO } from "../utils/finalDetailsDueDate.js";
import { resolveBookedActName } from "../utils/bookingDisplayName.js";
import {hasUnifiedClientDeadline} from '../utils/clientDeadlinePolicy.js';
import {hasBookedDJ,selectEventDetailsReminderRule} from '../utils/eventDetailsReminderVariant.js';
import {withClientUploadLink} from './eventSheetUploadGrantService.js';

export const AUTOMATION_10_KEY = "automation-10-balance-coming-due";
export const AUTOMATION_10_NUMBER = 10;
export const AUTOMATION_4_KEY = "automation-4-vocalists-finalise-setlist";
export const AUTOMATION_4_NUMBER = 4;
export const AUTOMATION_11_KEY = "automation-11-balance-now-due";
export const AUTOMATION_11_NUMBER = 11;
export const AUTOMATION_14_KEY = "automation-14-song-requests-due-today";
export const AUTOMATION_14_NUMBER = 14;
export const AUTOMATION_16_KEY = "automation-16-song-requests-due-soon";
export const AUTOMATION_16_NUMBER = 16;
export const AUTOMATION_21_KEY = "automation-21-act-add-ons";
export const AUTOMATION_21_NUMBER = 21;
export const AUTOMATION_30_KEY = "automation-30-non-google-review-followup";
export const AUTOMATION_30_NUMBER = 30;
export const AUTOMATION_26_KEY = "automation-26-google-review-reminder";
export const AUTOMATION_26_NUMBER = 26;

const clean = (value) => String(value || "").trim();
const lower = (value) => clean(value).toLowerCase();

const isoDate = (value) => {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  const match = clean(value).match(/^(\d{4})-(\d{2})-(\d{2})/);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : "";
};

const shiftISODate = (value, days) => {
  const source = isoDate(value);
  if (!source) return "";
  const date = new Date(`${source}T12:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + Number(days || 0));
  return date.toISOString().slice(0, 10);
};

const finalDueISO = (row = {}) =>
  (row.paymentTermsVersion !== BALANCE_PAYMENT_POLICY && row.contactRole === "agent" && isoDate(row?.invoiceDueDateISO)) || finalDetailsDueISO(row) || isoDate(row?.invoiceDueDateISO);

const firstName = (value) => clean(value).split(/\s+/)[0] || "";

const friendlyDate = (value) => {
  const source = isoDate(value);
  if (!source) return "the event";
  return new Date(`${source}T12:00:00.000Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
};

const joinNames = (names = []) => {
  const unique = [...new Set(names.map(clean).filter(Boolean))];
  if (unique.length < 2) return unique[0] || "there";
  if (unique.length === 2) return `${unique[0]} & ${unique[1]}`;
  return `${unique.slice(0, -1).join(", ")} & ${unique.at(-1)}`;
};

export const londonTodayISO = (now = new Date()) => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/London",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${value.year}-${value.month}-${value.day}`;
};

const ordinalDate = (value) => {
  const source = isoDate(value);
  if (!source) return "the agreed date";
  const date = new Date(`${source}T12:00:00.000Z`);
  const day = date.getUTCDate();
  const lastTwo = day % 100;
  const suffix = lastTwo >= 11 && lastTwo <= 13
    ? "th"
    : ({ 1: "st", 2: "nd", 3: "rd" }[day % 10] || "th");
  const monthYear = date.toLocaleDateString("en-GB", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  return `${day}${suffix} ${monthYear}`;
};

const ordinalEventDate = (value) => {
  const source = isoDate(value);
  if (!source) return "the event date";
  const [dayWithSuffix, ...monthYear] = ordinalDate(source).split(" ");
  return `${dayWithSuffix} of ${monthYear.join(" ")}`;
};

const rowEmails = (row = {}) => [
  row.clientEmail,
  ...(Array.isArray(row.clientEmails) ? row.clientEmails.map((item) => item?.email || item) : []),
].map(lower).filter(Boolean);

export const automation10Schedule = (row, todayISO) => {
  const invoiceDueISO = balanceDueISO(row);
  const today = isoDate(todayISO);
  if (!invoiceDueISO || !today) {
    return { eligible: false, reason: "missing_date", plannedISO: "" };
  }
  const plannedISO = balanceReminderISO(row);
  if (today < plannedISO) {
    return { eligible: false, reason: "not_due", plannedISO };
  }
  if (today >= invoiceDueISO) {
    return { eligible: false, reason: "deadline_reached", plannedISO };
  }
  return {
    eligible: true,
    reason: today === plannedISO ? "planned_date" : "catch_up",
    plannedISO,
    sendISO: today,
  };
};

const songRequestDueISO = (row = {}) => {
  const explicit = isoDate(row.songSuggestionsDueDateISO);
  if (explicit) return explicit;
  const eventISO = isoDate(row.eventDateISO || row.eventDate || row.date);
  if (!eventISO) return "";
  const bookingISO = isoDate(
    row.bookingDateISO || row.enquiryDateISO || row.createdAt,
  );
  if (bookingISO) {
    const event = new Date(`${eventISO}T12:00:00.000Z`);
    const booked = new Date(`${bookingISO}T12:00:00.000Z`);
    const leadDays = Math.round((event.getTime() - booked.getTime()) / 86400000);
    if (leadDays < 35) {
      const oneWeekAfterBooking = shiftISODate(bookingISO, 7);
      if (oneWeekAfterBooking < eventISO) return oneWeekAfterBooking;
      return new Date(booked.getTime() + ((event.getTime() - booked.getTime()) / 2))
        .toISOString()
        .slice(0, 10);
    }
  }
  const event = new Date(`${eventISO}T12:00:00.000Z`);
  event.setUTCMonth(event.getUTCMonth() - 1);
  return event.toISOString().slice(0, 10);
};

export const automation4Schedule = (row, todayISO) => {
  const dueISO = songRequestDueISO(row);
  const today = isoDate(todayISO);
  const eventISO = isoDate(row?.eventDateISO || row?.eventDate || row?.date);
  if (!dueISO || !today) {
    return { eligible: false, reason: "missing_date", plannedISO: "" };
  }
  const plannedISO = shiftISODate(dueISO, 1);
  if (today < plannedISO) {
    return { eligible: false, reason: "not_due", plannedISO };
  }
  if (eventISO && today >= eventISO) {
    return { eligible: false, reason: "event_reached", plannedISO };
  }
  return {
    eligible: true,
    reason: today === plannedISO ? "planned_date" : "catch_up",
    plannedISO,
    sendISO: today,
  };
};

const scheduledWindow = ({ plannedISO, todayISO, lastISO, allowLastDay = true }) => {
  const today = isoDate(todayISO);
  if (!plannedISO || !today) return { eligible: false, reason: "missing_date", plannedISO: plannedISO || "" };
  if (today < plannedISO) return { eligible: false, reason: "not_due", plannedISO };
  if (lastISO && (allowLastDay ? today > lastISO : today >= lastISO)) {
    return { eligible: false, reason: "deadline_reached", plannedISO };
  }
  return {
    eligible: true,
    reason: today === plannedISO ? "planned_date" : "catch_up",
    plannedISO,
    sendISO: today,
  };
};

export const automation16Schedule = (row, todayISO) => {
  const dueISO = songRequestDueISO(row);
  return scheduledWindow({
    plannedISO: shiftISODate(dueISO, -7),
    todayISO,
    lastISO: dueISO,
    allowLastDay: false,
  });
};

export const automation14Schedule = (row, todayISO) => {
  const dueISO = songRequestDueISO(row);
  return scheduledWindow({ plannedISO: dueISO, todayISO, lastISO: dueISO });
};

export const eventDetailsReminderSchedule = (row, number, todayISO) => scheduledWindow({
  plannedISO: Number(number) === 37 ? automation37SendISO(row) : finalDueISO(row),
  todayISO,
  lastISO: finalDueISO(row),
  allowLastDay: Number(number) === 38,
});

export const buildEventDetailsReminderEmail = (row, savedRule) => {
  const rule = prepareEventDetailsReminderRule(savedRule);
  const values = {
    '{{client_first_name}}': clientNames(row),
    '{{invoice_due_date}}': row.importMetadata?.useSavedClientAutomationWording ? `the ${ordinalEventDate(finalDueISO(row))}` : ordinalDate(finalDueISO(row)),
    '{{client_event_sheet_link}}': publicEventSheetUrl(row),
  };
  const render = value => Object.entries(values).reduce((result, [tag, replacement]) => result.split(tag).join(replacement),
    renderEventDetailsReminderConditions(value, row, rule));
  const subject = render(rule.subject);
  const text = render(rule.body);
  if (!subject || !text || /\{\{[^}]+\}\}|\{pulse\.[^}]+\}/.test(`${subject}\n${text}`)) throw new Error('Event sheet reminder has incomplete tags.');
  return { subject, text, html: emailShell(`<p style="margin:0 0 20px;font-size:16px;line-height:1.7;">${automationBodyToHtml(text)}</p>`) };
};

const midpointISO = (startValue, endValue) => {
  const startISO = isoDate(startValue);
  const endISO = isoDate(endValue);
  if (!startISO || !endISO) return "";
  const start = new Date(`${startISO}T12:00:00.000Z`).getTime();
  const end = new Date(`${endISO}T12:00:00.000Z`).getTime();
  if (end <= start) return "";
  return new Date(start + ((end - start) / 2)).toISOString().slice(0, 10);
};

export const automation21Schedule = (row, todayISO) => {
  const dueISO = finalDueISO(row);
  const introISO = isoDate(row?.introEmailSentAt);
  const today = isoDate(todayISO);
  const deliveries = row?.automationDeliveries || [];
  const sent = number => deliveries.some(delivery => delivery.status === "sent" && Number(delivery.automationNumber) === number);
  const blockedISOs = [introISO, ...deliveries
    .filter(delivery => delivery.status === "sent" && Number(delivery.automationNumber) !== 21)
    .map(delivery => isoDate(delivery.sentAt))];
  const otherRules = [
    [16, automation16Schedule], [14, automation14Schedule], [4, automation4Schedule],
    ...(!isBalancePaid(row) && !isEncoreBooking(row) ? [[10, automation10Schedule], [11, automation11Schedule]] : []),
  ];
  for (const [number, schedule] of otherRules) {
    if (sent(number)) continue;
    const other = schedule(row, today);
    blockedISOs.push(other.plannedISO);
    // Client reminders that are catching up today also take priority. The
    // vocalist follow-up has different recipients, so reserve its planned day.
    if (number !== 4 && other.eligible && other.plannedISO >= today) blockedISOs.push(other.sendISO);
  }
  const options = { introISO, deadlineISO: dueISO, blockedISOs };
  let plannedISO = collisionFreeAddOnDay({ ...options, plannedISO: midpointISO(introISO, dueISO) });
  const originalPlannedISO = plannedISO;
  if (plannedISO && today > plannedISO && today < dueISO) {
    plannedISO = collisionFreeAddOnDay({ ...options, plannedISO: today, notBeforeISO: today });
  }
  if (!plannedISO && introISO && dueISO && today && today < dueISO) {
    return { eligible: false, reason: "no_available_date", plannedISO: "" };
  }
  const result = scheduledWindow({ plannedISO, todayISO, lastISO: dueISO, allowLastDay: false });
  return result.eligible && originalPlannedISO < today ? { ...result, reason: "catch_up" } : result;
};

export const automation11Schedule = (row, todayISO) => scheduledWindow({
  plannedISO: balanceDueISO(row),
  todayISO,
  lastISO: isoDate(row?.eventDateISO || row?.eventDate || row?.date),
  allowLastDay: true,
});

export const automation30Schedule = (row, todayISO) => {
  if (exclusiveReviewPlan(row)) return { eligible: false, reason: "booking_review_plan", plannedISO: "" };
  const review = row?.review || {};
  const receivedISO = isoDate(review.nonGoogleReceivedAt || review.receivedAt);
  const today = isoDate(todayISO);
  if (!receivedISO || !today || review.source === "google" || !clean(review.comment)) {
    return { eligible: false, reason: "missing_non_google_review", plannedISO: receivedISO };
  }
  if (isoDate(review.googleReceivedAt)) {
    return { eligible: false, reason: "google_review_received", plannedISO: receivedISO };
  }
  if (today < receivedISO) {
    return { eligible: false, reason: "not_due", plannedISO: receivedISO };
  }
  return {
    eligible: true,
    reason: today === receivedISO ? "review_received" : "catch_up",
    plannedISO: receivedISO,
    sendISO: today,
  };
};

export const automation26Schedule = (row, todayISO, automation30Delivery) => {
  if (exclusiveReviewPlan(row)) return { eligible: false, reason: "booking_review_plan", plannedISO: "" };
  const review = row?.review || {};
  const sentISO = isoDate(automation30Delivery?.sentAt);
  const today = isoDate(todayISO);
  const plannedISO = shiftISODate(sentISO, 5);
  if (automation30Delivery?.status !== "sent" || !sentISO || !today) {
    return { eligible: false, reason: "automation_30_not_sent", plannedISO: "" };
  }
  if (isoDate(review.googleReceivedAt) || review.source === "google") {
    return { eligible: false, reason: "google_review_received", plannedISO };
  }
  if (!clean(review.comment)) {
    return { eligible: false, reason: "missing_non_google_review", plannedISO };
  }
  if (today < plannedISO) {
    return { eligible: false, reason: "not_due", plannedISO };
  }
  return {
    eligible: true,
    reason: today === plannedISO ? "planned_date" : "catch_up",
    plannedISO,
    sendISO: today,
  };
};

const publicEventSheetUrl = (row) => {
  const base = clean(
    process.env.PUBLIC_SITE_URL ||
      process.env.FRONTEND_URL ||
      "https://thesupremecollective.co.uk",
  ).replace(/\/$/, "");
  return clientEventSheetUrl(row, base);
};

const internalEventSheetUrl = (row) =>
  clean(
    row?.bandEventSheetUrl ||
      row?.eventSheetLink ||
      row?.eventSheet?.url ||
      row?.eventSheet?.link,
  ) ||
  publicEventSheetUrl(row);

const withBandEventSheetUrl = async (row = {}) => {
  if (clean(row.bandEventSheetUrl || row.eventSheetLink)) return row;
  try {
    const coreBooking = row.bookingId
      ? await Booking.findById(row.bookingId).select("eventSheet.bandSheetToken").lean()
      : await Booking.findOne({ bookingId: clean(row.bookingRef) })
        .select("eventSheet.bandSheetToken")
        .lean();
    const token = clean(coreBooking?.eventSheet?.bandSheetToken);
    return token ? { ...row, bandEventSheetUrl: buildBandSheetShareUrl(token) } : row;
  } catch {
    return row;
  }
};

const clientNames = (row = {}) => clean(
  row.clientFirstNames || row.clientName || row.bookerName || "there",
);

const hasDjService = (row = {}) => Boolean(
  row?.bookingDetails?.djServicesBooked || row?.bookedDj || row?.djBooked,
);

const specialRequestLabel = (row = {}) => {
  const isWedding = /wedding/i.test(`${row?.weddingStatus || ""} ${row?.eventType || ""}`);
  if (isWedding) return "First Dance";
  const count = Number(row?.offRepertoireRequestCount || row?.actData?.offRepertoireRequestCount || 1);
  const actName = clean(row?.actTscName || row?.actName || row?.bandName);
  return /r\s*&?\s*b knights/i.test(actName) || count > 1
    ? "Off Repertoire Requests"
    : "Off Repertoire Request";
};

const emailShell = (content) => `
  <div style="margin:0;padding:0;background:#fff;font-family:Arial,Helvetica,sans-serif;color:#111;">
    <div style="max-width:720px;margin:0;background:#fff;padding:0;">
      ${content}
      ${buildTscEmailFooter()}
    </div>
  </div>`;

const emailParagraph = (value) => `<p style="margin:0 0 18px;font-size:15px;line-height:1.8;">${escapeEmailHtml(value)}</p>`;
export const buildClientReviewEmail=(rule,row)=>brandedClientAutomationEmail(renderReviewPlanEmail(rule,row,resolveBookedActName({board:row})||'the band'));
const emailLink = (label, url) => `<p style="margin:0 0 18px;font-size:15px;line-height:1.8;"><a href="${escapeEmailHtml(url)}" style="color:#ff6667;font-weight:700;">${escapeEmailHtml(label)}</a></p>`;

export const buildAutomation16Email = (row) => {
  const names = clientNames(row);
  const requestLabel = specialRequestLabel(row);
  const dueDate = ordinalDate(songRequestDueISO(row));
  const eventSheetUrl = publicEventSheetUrl(row);
  const subject = `Automated Reminder: Song Suggestions & ${requestLabel} Due Soon`;
  const text = [
    `Hi ${names},`, "", "I hope you are doing well.", "",
    `This is a gentle automated reminder that Song Suggestions and the ${requestLabel} are due on the ${dueDate}.`, "",
    `Follow This Link to your Event Sheet: ${eventSheetUrl}`, "",
    `If you have already submitted your Song Suggestions and ${requestLabel} on the Event Sheet please disregard this automated email reminder.`, "",
    "Also, if you would like to run through your Event Sheet with me over the phone, please feel free to book a slot directly in my calendar: https://calendly.com/thesupremecollective/call", "",
    "Warmest wishes,", "Rhona ✨",
  ].join("\n");
  const html = emailShell([
    emailParagraph(`Hi ${names},`), emailParagraph("I hope you are doing well."),
    emailParagraph(`This is a gentle automated reminder that Song Suggestions and the ${requestLabel} are due on the ${dueDate}.`),
    emailLink("Follow This Link to your Event Sheet", eventSheetUrl),
    emailParagraph(`If you have already submitted your Song Suggestions and ${requestLabel} on the Event Sheet please disregard this automated email reminder.`),
    `<p style="margin:0 0 18px;font-size:15px;line-height:1.8;">Also, if you would like to run through your Event Sheet with me over the phone, please feel free to <a href="https://calendly.com/thesupremecollective/call" style="color:#ff6667;font-weight:700;">book a slot directly in my calendar</a>.</p>`,
    emailParagraph("Warmest wishes,\nRhona ✨").replace("\n", "<br />"),
  ].join(""));
  return { subject, text, html };
};

export const buildAutomation14Email = (row) => {
  const names = clientNames(row);
  const requestLabel = specialRequestLabel(row);
  const eventSheetUrl = publicEventSheetUrl(row);
  const subject = `Automated Reminder: Song Suggestions & ${requestLabel} Due Today`;
  const text = [
    `Hi ${names},`, "", `Your song suggestions and ${requestLabel} are due today. Please add them to the Event Sheet if you have not already done so.`, "",
    `Follow This Link to your Event Sheet: ${eventSheetUrl}`, "",
    `If you have already submitted your Song Suggestions and ${requestLabel} on the Event Sheet please disregard this automated email reminder.`, "",
    "Thank you!", "", "Warmest wishes,", "Rhona ✨",
  ].join("\n");
  const html = emailShell([
    emailParagraph(`Hi ${names},`),
    emailParagraph(`Your song suggestions and ${requestLabel} are due today. Please add them to the Event Sheet if you have not already done so.`),
    emailLink("Follow This Link to your Event Sheet", eventSheetUrl),
    emailParagraph(`If you have already submitted your Song Suggestions and ${requestLabel} on the Event Sheet please disregard this automated email reminder.`),
    emailParagraph("Thank you!"),
    emailParagraph("Warmest wishes,\nRhona ✨").replace("\n", "<br />"),
  ].join(""));
  return { subject, text, html };
};

const buildBalancePaymentEmail = (row, dueToday) => {
 const name=clientNames(row);
 const due=ordinalDate(balanceDueISO(row));
 const subject=dueToday ? 'Automated Reminder: Balance Payment Due' : 'Automated Reminder: Balance Payment Coming Due';
 const lines=[`Hi ${name},`,dueToday ? "Just a gentle reminder that the balance for your booking is due today." : `Just a gentle reminder that the balance for your booking is due on ${due}.`,'Please find your invoice attached, including the bank transfer details.','If you have already paid, thank you—please disregard this reminder.','Warmest wishes,','Rhona ✨'];
 return {subject,text:lines.join('\n\n'),html:emailShell(lines.map(emailParagraph).join(''))};
};

export const buildUnifiedDeadlineEmail=(row,dueToday)=>{
 const due=ordinalEventDate(row.clientDeadlineISO||balanceDueISO(row));
 const paid=isBalancePaid(row);
 const encore=isEncoreBooking(row),includeBalance=!paid&&!encore;
 const subject=`Automated Reminder: Song Suggestions, Event Sheet${includeBalance?' & Balance':''} ${dueToday?'Due Today':'Coming Due Soon'}`;
 const tasks=['Song suggestions',/wedding/i.test(row.eventType||'')?'First dance request':`${specialRequestLabel(row)} request`,'Your completed Event Sheet',...(hasBookedDJ(row)?['Advanced DJ Requests']:[]),'Spotify playlists, if needed',...(includeBalance?['The outstanding balance']:[])];
 const intro=`Just a gentle reminder that the following are due ${dueToday?'today':`next week on the ${due}`}:`;
 const invoice=encore?'Payment for your original booking is arranged through Encore.':paid?'Your balance is recorded as paid—thank you.':'Please find your invoice attached, including the bank transfer details.';
 const disregard=`If you have already completed these details${includeBalance?' and paid the balance':''}, thank you, and you can disregard this email.`;
 const call='If you would like to run through your Event Sheet with me over the phone, please feel free to book a slot directly in my calendar: https://calendly.com/thesupremecollective/call';
 const lines=[`Hi ${clientNames(row)},`,'I hope you are doing well.',intro,tasks.map(t=>`- ${t}`).join('\n'),`[Follow This Link to your Event Sheet](${publicEventSheetUrl(row)})`,invoice,disregard,call,"Any questions, please don't hesitate to reach out.",'Warmest wishes,','Rhona ✨'].filter(Boolean);
 const html=emailShell([emailParagraph(lines[0]),emailParagraph(lines[1]),emailParagraph(intro),`<ul style="margin:0 0 20px;padding-left:24px;font-size:15px;line-height:1.8;">${tasks.map(t=>`<li>${escapeEmailHtml(t)}</li>`).join('')}</ul>`,emailLink('Follow This Link to your Event Sheet',publicEventSheetUrl(row)),invoice?emailParagraph(invoice):'',emailParagraph(disregard),`<p style="margin:0 0 18px;font-size:15px;line-height:1.8;">${automationBodyToHtml(call)}</p>`,emailParagraph("Any questions, please don't hesitate to reach out."),emailParagraph('Warmest wishes,\nRhona ✨').replace('\n','<br />')].join(''));
 return {subject,text:lines.join('\n\n'),html};
};

export const buildAutomation11Email = (row) => {
  if(hasUnifiedClientDeadline(row))return buildUnifiedDeadlineEmail(row,true);
  if (row.paymentTermsVersion === BALANCE_PAYMENT_POLICY || hasSeparateDetailsReminders(row)) return buildBalancePaymentEmail(row, true);
  const name = clientNames(row);
  const eventSheetUrl = publicEventSheetUrl(row);
  const subject = "Automated Reminder: Playlist(s), Event Sheet & Balance Now Due";
  const djText = "If you have booked a band member DJing, please note that the Advanced DJ requests are also due today.";
  const text = [
    `Hi ${name},`, "", "I hope you are doing well.", "",
    "This is an automated reminder to flag that the Spotify Playlist section is now due.",
    ...(hasDjService(row) ? ["", djText] : []), "",
    "The Event Sheet should also be completed by today, to ensure the band has everything they need to carry out a successful performance.", "",
    `Follow This Link to your Event Sheet: ${eventSheetUrl}`, "",
    "And finally, the balance should also be settled today. Please kindly find your invoice attached.", "",
    "If you have already submitted your playlist link(s), completed the Event Sheet, and paid the balance, please disregard this automated email.", "",
    "If you would like to run through your Event Sheet with me over the phone, please feel free to book a slot to do that directly in my calendar: https://calendly.com/thesupremecollective/call", "",
    "Warmest wishes,", "Rhona ✨",
  ].join("\n");
  const html = emailShell([
    emailParagraph(`Hi ${name},`), emailParagraph("I hope you are doing well."),
    emailParagraph("This is an automated reminder to flag that the Spotify Playlist section is now due."),
    hasDjService(row) ? emailParagraph(djText) : "",
    emailParagraph("The Event Sheet should also be completed by today, to ensure the band has everything they need to carry out a successful performance."),
    emailLink("Follow This Link to your Event Sheet", eventSheetUrl),
    emailParagraph("And finally, the balance should also be settled today. Please kindly find your invoice attached."),
    emailParagraph("If you have already submitted your playlist link(s), completed the Event Sheet, and paid the balance, please disregard this automated email."),
    `<p style="margin:0 0 18px;font-size:15px;line-height:1.8;">If you would like to run through your Event Sheet with me over the phone, please feel free to <a href="https://calendly.com/thesupremecollective/call" style="color:#ff6667;font-weight:700;">book a slot directly in my calendar</a>.</p>`,
    emailParagraph("Warmest wishes,\nRhona ✨").replace("\n", "<br />"),
  ].join(""));
  return { subject, text, html };
};

const CLIENT_PRICE_MULTIPLIER = 1.33;
const normalizeExtraKey = (value) => lower(value)
  .replace(/[^a-z0-9]+/g, "_")
  .replace(/^_+|_+$/g, "");
const formatPounds = (value) => `£${Math.round(Number(value || 0)).toLocaleString("en-GB")}`;
const canonicalCountyKey = (value) => {
  const county = normalizeExtraKey(value);
  return ["london", "central_london"].includes(county) ? "greater_london" : county;
};
const countyTravelFee = (row = {}) => {
  const county = canonicalCountyKey(
    row.county || row.userAddress?.county || row.eventSheet?.answers?.venue_county || row.bookingDetails?.county,
  );
  if (!county) return 0;
  const sources = [row.actData, row.act, row.selectedAct, row.actsSummary?.[0]?.actData].filter(Boolean);
  for (const source of sources) {
    for (const collection of [source.countyTravelSettings, source.countyFees]) {
      if (!collection || typeof collection !== "object") continue;
      const entries = collection instanceof Map ? [...collection.entries()] : Object.entries(collection);
      const match = entries.find(([key]) => canonicalCountyKey(key) === county)?.[1];
      if (match && typeof match === "object" && match.available === false) continue;
      const fee = Number(typeof match === "object" ? match?.fee : match || 0);
      if (fee > 0) return fee;
    }
  }
  return 0;
};
const bookedPerformerCount = (row = {}) => {
  const lineupCount = Array.isArray(row.lineupComposition)
    ? row.lineupComposition.filter(Boolean).length
    : 0;
  if (lineupCount) return lineupCount;
  const selectedCount = Number(clean(row.lineupSelected).match(/\d+/)?.[0] || 0);
  if (selectedCount) return selectedCount;
  return assignedMusicians(row).length;
};

export const actAddOnOptions = (row = {}) => {
  const rawExtras = row?.actData?.extras || {};
  const entries = rawExtras instanceof Map ? [...rawExtras.entries()] : Object.entries(rawExtras);
  const extras = new Map(entries.map(([key, value]) => [normalizeExtraKey(key), {
    price: Number(value?.price || 0),
    complimentary: value?.complimentary === true,
  }]));
  const find = (...keys) => keys.map(normalizeExtraKey).map((key) => extras.get(key)).find(Boolean);
  const used = new Set(["max_dj_hours", "background_music_playlist"]);
  const lines = [];
  const record = (keys) => keys.forEach((key) => used.add(normalizeExtraKey(key)));
  const addSimple = (label, ...keys) => {
    const extra = find(...keys); record(keys);
    if (extra && !extra.complimentary && extra.price > 0) lines.push(`- ${label}: ${formatPounds(extra.price * CLIENT_PRICE_MULTIPLIER)}`);
  };
  const addLineup = (label, ...keys) => {
    const extra = find(...keys); record(keys); const performers = bookedPerformerCount(row);
    if (extra && !extra.complimentary && extra.price > 0 && performers) lines.push(`- ${label} (${performers}-piece): ${formatPounds(extra.price * performers * CLIENT_PRICE_MULTIPLIER)}`);
  };
  const addPerMember = (label, unit, ...keys) => {
    const extra = find(...keys); record(keys);
    if (extra && !extra.complimentary && extra.price > 0) lines.push(`- ${label}: ${formatPounds(extra.price * CLIENT_PRICE_MULTIPLIER)} per band member${unit ? ` ${unit}` : ""}`);
  };
  addLineup("Additional 30-minute performance", "extra_30min_performance_per_band_member");
  addLineup("Additional 40-minute performance", "extra_40min_performance_per_band_member");
  addLineup("Additional 45-minute performance", "extra_45min_performance_per_band_member");
  addLineup("Additional 60-minute performance", "extra_60min_performance_per_band_member");
  addPerMember("Early arrival", "per hour", "early_arrival_60min_per_band_member");
  addPerMember("Late stay", "per hour", "late_stay_60min_per_band_member");
  addPerMember("Additional song request", "", "extra_song_request_per_band_member");
  addPerMember("Israeli dancing (20 minutes)", "", "israeli_dancing_20mins_per_band_member");
  addSimple("Up to 3 hours of manned playlist service", "up_to_3_hours_manned_playlist");
  addSimple("Up to 3 hours of band-member DJing", "up_to_3_hours_band_member_dj");
  addSimple("Additional DJing per 30 minutes", "extra_djing_per_30_mins", "extra_djing_per_30_min");
  addSimple("DJ with live sax (3 x 30 minutes)", "dj_live_sax_3x30mins");
  addSimple("PA and sound engineering for another act", "sound_engineering_for_another_act_with_your_acts_pa");
  {
    const keys = ["speedy_setup_60mins_roadie_and_engineer_duties_only_travel_added_on_top_later_for_additional_team_member"];
    const extra = find(...keys); record(keys);
    if (extra && !extra.complimentary && extra.price > 0) lines.push(`- Speedy 60-minute setup and soundcheck: ${formatPounds((extra.price + countyTravelFee(row)) * CLIENT_PRICE_MULTIPLIER)}`);
  }
  addSimple("Wired microphone hire for speeches", "wired_mic_for_speeches");
  {
    const keys = ["wireless_mic_for_speeches"];
    const extra = find(...keys); record(keys);
    if (extra && !extra.complimentary) lines.push(`- Wireless microphone hire for speeches: ${formatPounds(100 * CLIENT_PRICE_MULTIPLIER)}`);
  }
  entries.forEach(([originalKey, value]) => {
    const key = normalizeExtraKey(originalKey);
    if (used.has(key) || value?.complimentary === true || Number(value?.price || 0) <= 0) return;
    const label = clean(originalKey).replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
    lines.push(`- ${label}: ${formatPounds(Number(value.price) * CLIENT_PRICE_MULTIPLIER)}`);
  });
  const actName = resolveBookedActName({ board: row }) || clean(row.bandName) || "the act";
  return lines.length
    ? `Add-ons available for ${actName}:\n${lines.join("\n")}`
    : `Please ask me if you would like a tailored add-on quote for ${actName}.`;
};

export const buildAutomation21Email = (row) => {
  const names = clientNames(row);
  const actName = resolveBookedActName({ board: row }) || clean(row.bandName) || "the band";
  const eventType = clean(row.eventType || "event");
  const options = actAddOnOptions(row);
  const subject = `${names}, Take Your Event to the Next Level with these Options! 🎉`;
  const text = [
    `Hello ${names},`, "",
    `Thank you for choosing ${actName} for your upcoming ${eventType}! We’re looking forward to delivering an unforgettable performance. As you continue planning, we’d like to share some additional services that can add an extra touch to your event:`, "",
    options, "",
    "These options are designed to enhance your event and create an unforgettable experience for your client and their guests. Let me know if you’d like to explore any of these add-ons further!", "",
    "Warmest wishes,", "Rhona ✨",
  ].join("\n");
  const optionsHtml = options.split("\n").map((line, index) => index === 0
    ? `<p style="margin:0 0 10px;font-size:15px;line-height:1.8;"><strong>${escapeEmailHtml(line)}</strong></p>`
    : `<div style="margin:0 0 6px;font-size:15px;line-height:1.6;">${escapeEmailHtml(line)}</div>`).join("");
  const html = emailShell([
    emailParagraph(`Hello ${names},`),
    emailParagraph(`Thank you for choosing ${actName} for your upcoming ${eventType}! We’re looking forward to delivering an unforgettable performance. As you continue planning, we’d like to share some additional services that can add an extra touch to your event:`),
    `<div style="margin:0 0 18px;">${optionsHtml}</div>`,
    emailParagraph("These options are designed to enhance your event and create an unforgettable experience for your client and their guests. Let me know if you’d like to explore any of these add-ons further!"),
    emailParagraph("Warmest wishes,\nRhona ✨").replace("\n", "<br />"),
  ].join(""));
  return { subject, text, html };
};

export const buildAutomation30Email = (row) => {
  const names = clientNames(row);
  const actName = clean(row.actTscName || row.actName || row.bandName || "the band");
  const reviewText = clean(row?.review?.comment);
  const subject = "Three Shakes of a Lambs Tail! 💖";
  const text = [
    `Hi ${names},`, "",
    `Thank you again for giving ${actName} a review!`, "",
    `${actName} would absolutely love it if you could convert your fantastic review below into a Google Review. Simply copy your review, click the link below, and paste it into the box on the other end of that link.`, "",
    `“${reviewText}”`, "",
    "https://g.page/r/CesVpcolTfSxEB0/review", "",
    "We'll be sharing your review on Instagram in due course, and if you've provided social media details in your Event Sheet, we'll be sure to tag you. If you'd like to connect with us on Instagram you can find us at @thesupremecollective.", "",
    "If I can help with anything, please don't hesitate.", "",
    "Super warmest wishes,", `Rhona & ${actName} x`,
  ].join("\n");
  const html = emailShell([
    emailParagraph(`Hi ${names},`),
    emailParagraph(`Thank you again for giving ${actName} a review!`),
    emailParagraph(`${actName} would absolutely love it if you could convert your fantastic review below into a Google Review. Simply copy your review, click the link below, and paste it into the box on the other end of that link.`),
    `<blockquote style="margin:0 0 18px;padding:12px 16px;border-left:4px solid #ff6667;background:#fff7f7;font-size:15px;line-height:1.8;">${escapeEmailHtml(reviewText)}</blockquote>`,
    emailLink("Leave your Google review", "https://g.page/r/CesVpcolTfSxEB0/review"),
    emailParagraph("We'll be sharing your review on Instagram in due course, and if you've provided social media details in your Event Sheet, we'll be sure to tag you. If you'd like to connect with us on Instagram you can find us at @thesupremecollective."),
    emailParagraph("If I can help with anything, please don't hesitate."),
    emailParagraph(`Super warmest wishes,\nRhona & ${actName} x`).replace("\n", "<br />"),
  ].join(""));
  return { subject, text, html };
};

export const buildAutomation26Email = (row) => {
  const names = clientNames(row);
  const actName = clean(row.actTscName || row.actName || row.bandName || "the band");
  const reviewText = clean(row?.review?.comment);
  const subject = "Thank you so much for your review, one more ask! 💖";
  const text = [
    `Hi ${names},`, "",
    "Thank you for the review that you recently sent! Reviews mean so much to us here at The Supreme Collective.", "",
    "As you know, picking a band is tricky business, so we rely heavily on our clients letting other people know what their experience was like.", "",
    "It would be utterly awesome if you could copy your fabulous review below, click through to our Google Review page, and make your review public.", "",
    `“${reviewText}”`, "",
    "https://g.page/r/CesVpcolTfSxEB0/review", "",
    "We'll be sharing your review on Instagram in due course, and if you've provided social media details in your Event Sheet, we'll be sure to tag you. You can find us at @thesupremecollective.", "",
    "I hope our paths cross again in the not-so-distant future. It's been a pleasure!", "",
    "Super warmest wishes,", `Rhona & ${actName} x`,
  ].join("\n");
  const html = emailShell([
    emailParagraph(`Hi ${names},`),
    emailParagraph("Thank you for the review that you recently sent! Reviews mean so much to us here at The Supreme Collective."),
    emailParagraph("As you know, picking a band is tricky business, so we rely heavily on our clients letting other people know what their experience was like."),
    emailParagraph("It would be utterly awesome if you could copy your fabulous review below, click through to our Google Review page, and make your review public."),
    `<blockquote style="margin:0 0 18px;padding:12px 16px;border-left:4px solid #ff6667;background:#fff7f7;font-size:15px;line-height:1.8;">${escapeEmailHtml(reviewText)}</blockquote>`,
    emailLink("Leave your Google review", "https://g.page/r/CesVpcolTfSxEB0/review"),
    emailParagraph("We'll be sharing your review on Instagram in due course, and if you've provided social media details in your Event Sheet, we'll be sure to tag you. You can find us at @thesupremecollective."),
    emailParagraph("I hope our paths cross again in the not-so-distant future. It's been a pleasure!"),
    emailParagraph(`Super warmest wishes,\nRhona & ${actName} x`).replace("\n", "<br />"),
  ].join(""));
  return { subject, text, html };
};

export const buildAutomation10Email = (row) => {
  if(hasUnifiedClientDeadline(row))return buildUnifiedDeadlineEmail(row,false);
  if (row.paymentTermsVersion === BALANCE_PAYMENT_POLICY || hasSeparateDetailsReminders(row)) return buildBalancePaymentEmail(row, false);
  const name = clientNames(row);
  const dueDate = ordinalDate(finalDueISO(row));
  const eventSheetUrl = publicEventSheetUrl(row);
  const hasDj = Boolean(
    row?.bookingDetails?.djServicesBooked || row?.bookedDj || row?.djBooked,
  );
  const subject = "Automated Reminder: Playlist(s), Event Sheet & Balance Coming Due";
  const lines = [
    `Hi ${name || "there"},`,
    "",
    "I hope you are doing well.",
    "",
    `Just a gentle reminder that the Spotify playlist(s) are due next week on ${dueDate}.`,
    ...(hasDj ? ["", "As a band-member DJ service is booked, the advance DJ requests are also due on this date."] : []),
    "",
    "The Event Sheet should also be complete by this date, to ensure the band has everything they need to carry out a successful performance.",
    "",
    `Follow This Link to your Event Sheet: ${eventSheetUrl}`,
    "",
    "Finally, the balance should also be settled by this date. The issued invoice is attached and includes the BACS details.",
    "",
    "If you have already submitted your playlist link(s), completed the Event Sheet, and paid the balance, please disregard this email.",
    "",
    "If you would like to run through your Event Sheet with me over the phone, please feel free to book a slot directly in my calendar: https://calendly.com/thesupremecollective/call",
    "",
    "Warmest wishes,",
    "Rhona ✨",
  ];
  const text = lines.join("\n");
  const paragraph = (value) => `<p style="margin:0 0 18px;font-size:15px;line-height:1.8;">${escapeEmailHtml(value)}</p>`;
  const html = `
    <div style="margin:0;padding:0;background:#fff;font-family:Arial,Helvetica,sans-serif;color:#111;">
      <div style="max-width:720px;margin:0;background:#fff;padding:0;">
        ${paragraph(`Hi ${name || "there"},`)}
        ${paragraph("I hope you are doing well.")}
        ${paragraph(`Just a gentle reminder that the Spotify playlist(s) are due next week on ${dueDate}.`)}
        ${hasDj ? paragraph("As a band-member DJ service is booked, the advance DJ requests are also due on this date.") : ""}
        ${paragraph("The Event Sheet should also be complete by this date, to ensure the band has everything they need to carry out a successful performance.")}
        <p style="margin:0 0 18px;font-size:15px;line-height:1.8;"><strong>EVENT SHEET:</strong> <a href="${escapeEmailHtml(eventSheetUrl)}" style="color:#ff6667;font-weight:700;">Follow This Link to your Event Sheet</a></p>
        ${paragraph("Finally, the balance should also be settled by this date. The issued invoice is attached and includes the BACS details.")}
        ${paragraph("If you have already submitted your playlist link(s), completed the Event Sheet, and paid the balance, please disregard this email.")}
        <p style="margin:0 0 18px;font-size:15px;line-height:1.8;">If you would like to run through your Event Sheet with me over the phone, please feel free to <a href="https://calendly.com/thesupremecollective/call" style="color:#ff6667;font-weight:700;">book a slot directly in my calendar</a>.</p>
        <p style="margin:0 0 18px;font-size:15px;line-height:1.7;">Warmest wishes,<br />Rhona ✨</p>
        ${buildTscEmailFooter()}
      </div>
    </div>`;
  return { subject, text, html, eventSheetUrl };
};

const assignedMusicians = (row = {}) => {
  const seen = new Set();
  return [
    ...(Array.isArray(row.assignedMusicians) ? row.assignedMusicians : []),
    ...(Array.isArray(row.bookingMusicians) ? row.bookingMusicians : []),
    ...(Array.isArray(row.bandLineup) ? row.bandLineup : []),
    ...(Array.isArray(row.bookingDetails?.assignedMusicians)
      ? row.bookingDetails.assignedMusicians
      : []),
  ].filter((member) => {
    const key = lower(member?.email || member?.musicianId || member?._id || member?.name);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

export const vocalistRecipients = (row = {}) => assignedMusicians(row)
  .filter((member) => /vocal|singer/i.test(`${member?.role || ""} ${member?.instrument || ""}`))
  .map((member) => ({
    email: lower(member?.email),
    firstName: firstName(member?.firstName || member?.name),
  }))
  .filter((member) => member.email);

export const buildAutomation4Email = (row) => {
  const vocalists = vocalistRecipients(row);
  const names = joinNames(vocalists.map((member) => member.firstName));
  const clientName = clean(row?.clientFirstNames || row?.bookerName || "the client");
  const eventType = clean(row?.eventType || "event");
  const eventDate = friendlyDate(row?.eventDateISO || row?.eventDate);
  const eventSheetUrl = internalEventSheetUrl(row);
  const draftSetlistUrl = clean(row?.draftSetlistLink);
  const whatsappUrl = clean(row?.whatsappGroupLink);
  const subject = `Time to Finalise The Setlist for ${clientName}'s ${eventType} on ${eventDate}`;
  const lines = [
    `Hi ${names},`,
    "",
    "Hope you're well!",
    "",
    `It's time to check the song suggestions and requests from the Event Sheet, make any amendments needed to the draft setlist, and note any key changes directly in the spreadsheet. Once you're done, please let the band know in the WhatsApp group so everyone has ample time to prepare for the gig.`,
    "",
    `Follow This Link to your Event Sheet: ${eventSheetUrl}`,
    `DRAFT SETLIST: ${draftSetlistUrl}`,
    `WHATSAPP GROUP: ${whatsappUrl}`,
    "",
    "If the song suggestions aren't on the Event Sheet, or the draft setlist hasn't populated correctly, please flag this with me and I'll get it resolved for you.",
    "",
    "Many thanks!",
    "Rhona ✨",
  ];
  const link = (label, url) => `<p style="margin:0 0 10px;font-size:15px;line-height:1.8;"><strong>${label}:</strong> <a href="${escapeEmailHtml(url)}" style="color:#ff6667;font-weight:700;">Open ${escapeEmailHtml(label.toLowerCase())}</a></p>`;
  const html = `
    <div style="margin:0;padding:0;background:#fff;font-family:Arial,Helvetica,sans-serif;color:#111;">
      <div style="max-width:720px;margin:0;background:#fff;padding:0;">
        <p style="margin:0 0 18px;font-size:15px;line-height:1.8;">Hi ${escapeEmailHtml(names)},</p>
        <p style="margin:0 0 18px;font-size:15px;line-height:1.8;">Hope you're well!</p>
        <p style="margin:0 0 18px;font-size:15px;line-height:1.8;">It's time to check the song suggestions and requests from the Event Sheet, make any amendments needed to the draft setlist, and note any key changes directly in the spreadsheet. Once you're done, please let the band know in the WhatsApp group so everyone has ample time to prepare for the gig.</p>
        ${link("EVENT SHEET", eventSheetUrl)}
        ${link("DRAFT SETLIST", draftSetlistUrl)}
        ${link("WHATSAPP GROUP", whatsappUrl)}
        <p style="margin:18px 0;font-size:15px;line-height:1.8;">If the song suggestions aren't on the Event Sheet, or the draft setlist hasn't populated correctly, please flag this with me and I'll get it resolved for you.</p>
        <p style="margin:0 0 18px;font-size:15px;line-height:1.7;">Many thanks!<br />Rhona ✨</p>
        ${buildTscEmailFooter()}
      </div>
    </div>`;
  return {
    subject,
    text: lines.join("\n"),
    html,
    recipients: vocalists.map((member) => member.email),
  };
};

const missingAutomation4Prerequisites = (row = {}) => [
  !clean(row.draftSetlistLink) ? "Draft setlist link" : "",
  !clean(row.whatsappGroupLink) ? "WhatsApp group link" : "",
].filter(Boolean);

const automationAlertRecipient = () => clean(
  process.env.CLIENT_AUTOMATION_ALERT_EMAIL ||
    process.env.ADMIN_EMAIL ||
    "hello@thesupremecollective.co.uk",
);

const buildBlockedAutomation4Alert = (row, missing) => {
  const bookingRef = clean(row?.bookingRef || "Unknown booking");
  const subject = `Automation held: vocalist setlist invite · ${bookingRef}`;
  const missingList = missing.join(" and ");
  const text = [
    "Hi Rhona,",
    "",
    `Invite for Vocalists to Finalise Setlist tried to run for ${bookingRef}, but it was not sent because the ${missingList} ${missing.length === 1 ? "is" : "are"} missing.`,
    "",
    "Add the missing link(s) on the Booking Board row. The vocalist email will then join the queue automatically for the next automation run.",
    "",
    `Client/contact: ${clean(row?.clientFirstNames || row?.bookerName || "Not recorded")}`,
    `Act: ${clean(row?.actTscName || row?.actName || "Not recorded")}`,
    `Event date: ${friendlyDate(row?.eventDateISO || row?.eventDate)}`,
  ].join("\n");
  const html = `
    <div style="font-family:Arial,Helvetica,sans-serif;color:#111;max-width:720px;">
      <p>Hi Rhona,</p>
      <p><strong>Invite for Vocalists to Finalise Setlist</strong> tried to run for <strong>${escapeEmailHtml(bookingRef)}</strong>, but it was not sent because the <strong>${escapeEmailHtml(missingList)}</strong> ${missing.length === 1 ? "is" : "are"} missing.</p>
      <p>Add the missing link(s) on the Booking Board row. The vocalist email will then join the queue automatically for the next automation run.</p>
      <p>Client/contact: ${escapeEmailHtml(clean(row?.clientFirstNames || row?.bookerName || "Not recorded"))}<br />Act: ${escapeEmailHtml(clean(row?.actTscName || row?.actName || "Not recorded"))}<br />Event date: ${escapeEmailHtml(friendlyDate(row?.eventDateISO || row?.eventDate))}</p>
    </div>`;
  return { subject, text, html };
};

export const APPROVED_CLIENT_AUTOMATION_EMAILS = [
  "heatherhooper112@gmail.com",
  "f.a.podd@gmail.com",
  "susie@tigproductions.co.uk",
  "james@tlfservices.co.uk",
  "georgia.hyndman@ukimediaevents.com",
  "reception@fireangeltech.com",
  "meganltompkins2716@hotmail.com",
  "sarah.murphy11@hotmail.co.uk",
  "sue_young1576@hotmail.com",
  "two.brewers@brunningandprice.co.uk",
  "jadelapper@hotmail.co.uk",
  "laramcleod@hotmail.co.uk",
  "katyrobertson8880@googlemail.com",
  "danielandisabelle.wedding@gmail.com",
  "oliviaandrob2211@gmail.com",

  "berrimanjoe@gmail.com",
  "bethandnicwedding2027@outlook.com",
  "eliya.ferguson@me.com",
  "hrcurtismitchell@outlook.com",
  "jenny_marr@hotmail.co.uk",
  "lauren_weston@hotmail.com",
  "lottiefrancis@hotmail.co.uk",
  "paulbeck3001@gmail.com",
  "thealiuwedding2027@gmail.com",
  "amyemoore93@hotmail.co.uk",
  "ramirezj2p2@gmail.com",
  "dan.knott117@gmail.com",
  "gracie0108@btinternet.com",
  "sophiaponte27@gmail.com",
  "harryandyasemin@gmail.com",
  "amber.balmforth@btinternet.com",
  "jackterencephilo@gmail.com",
  "rodgson543@gmail.com",
  "elise.skelding@gmail.com",
  "india.cornish@icloud.com",
  "jack.williams2692@gmail.com",
  "lauraearps@icloud.com",
  "mattzander17@gmail.com",
  "samwhitworth1@hotmail.co.uk",
  "sarahmaymcfadzean@gmail.com",
];

export const APPROVED_CLIENT_AUTOMATION_BOOKING_REFS = [
  "260508260869",
  "kPjj6",
  "BBM 497 DESIGN",
  "260927276335",
  "260915275050",
  "260922275836",
  "260115241436",
  "261011277662",
  "UUZfW",
  "BBM 499 BREWERS",
  "CONTRACT_A88462",
  "BBM 306 MCLEOD",
  "LMM32609",
  "2Ehgo",
  "260201244092",

  "0bCcU",
  "260423253782",
  "261018278454",
  "260215246482",
  "260628266731",
  "260410252559",
  "260104240090",
  "IMPORT-2027-06-26-PAUL-BECK",
  "260913274759",
  "260226247911",
  "260509260996",
  "260513261564",
  "260904273958",
  "260523262669",
  "260614265037",
  "260928276431",
  "1BY7H",
  "260124242755",
  "260903273890",
  "LMM31639",
  "260508260938",
  "260811271384",
  "260628266751",
  "260919275543",
];

const configuredAllowlist = () => new Set([
  ...APPROVED_CLIENT_AUTOMATION_EMAILS,
  ...clean(process.env.CLIENT_AUTOMATION_EMAIL_ALLOWLIST)
    .split(",")
    .map(lower)
    .filter(Boolean),
]);

const configuredBookingRefs = () => new Set(
  [
    ...APPROVED_CLIENT_AUTOMATION_BOOKING_REFS,
    ...clean(process.env.CLIENT_AUTOMATION_BOOKING_REF_ALLOWLIST).split(","),
  ]
    // External references can be case-sensitive (for example Encore UUZfW).
    .map((value) => clean(value))
    .filter(Boolean),
);

export const clientAutomationAllowlistSnapshot = () => ({
  emails: configuredAllowlist(),
  bookingRefs: configuredBookingRefs(),
});

const isBalancePaid = (row = {}) => Boolean(
  row.balancePaid ||
    row.balancePaymentReceived ||
    row.invoicePaid ||
    row.payments?.balancePaymentReceived ||
    row.payments?.invoicePaid,
);

const claimDelivery = async ({
  deliveryModel,
  row,
  recipient,
  scheduledForISO,
  subject,
  automationKey = AUTOMATION_10_KEY,
  automationNumber = AUTOMATION_10_NUMBER,
}) => {
  const existing = await deliveryModel.findOne({
    automationKey,
    bookingId: row._id,
  });
  if (existing?.status === "sent") return null;
  if (existing?.status === "sending") {
    const attemptedAt = existing.attemptedAt ? new Date(existing.attemptedAt).getTime() : 0;
    const staleBefore = Date.now() - (30 * 60 * 1000);
    if (attemptedAt && attemptedAt >= staleBefore) return null;
  }
  if (existing) {
    existing.status = "sending";
    existing.attempts = Number(existing.attempts || 0) + 1;
    existing.attemptedAt = new Date();
    existing.error = "";
    existing.scheduledForISO = scheduledForISO;
    existing.subject = subject;
    existing.recipient = recipient;
    existing.missingPrerequisites = [];
    existing.blockSignature = "";
    existing.blockedNotifiedAt = null;
    await existing.save();
    return existing;
  }
  try {
    return await deliveryModel.create({
      automationKey,
      automationNumber,
      bookingId: row._id,
      bookingRef: clean(row.bookingRef),
      recipient,
      subject,
      scheduledForISO,
      status: "sending",
      attempts: 1,
      attemptedAt: new Date(),
    });
  } catch (error) {
    if (error?.code === 11000) return null;
    throw error;
  }
};

const holdAutomation4ForMissingLinks = async ({
  deliveryModel,
  emailSender,
  row,
  recipient,
  scheduledForISO,
  subject,
  missing,
}) => {
  const signature = missing.map(lower).sort().join("|");
  let delivery = await deliveryModel.findOne({
    automationKey: AUTOMATION_4_KEY,
    bookingId: row._id,
  });
  if (delivery?.status === "sent") return { held: false, alreadySent: true, notified: false };
  if (
    delivery?.status === "blocked" &&
    delivery?.blockSignature === signature &&
    delivery?.blockedNotifiedAt
  ) {
    return { held: true, alreadySent: false, notified: false };
  }
  if (!delivery) {
    try {
      delivery = await deliveryModel.create({
        automationKey: AUTOMATION_4_KEY,
        automationNumber: AUTOMATION_4_NUMBER,
        bookingId: row._id,
        bookingRef: clean(row.bookingRef),
        recipient,
        subject,
        scheduledForISO,
        status: "blocked",
        missingPrerequisites: missing,
        blockSignature: signature,
      });
    } catch (error) {
      if (error?.code === 11000) return { held: true, alreadySent: false, notified: false };
      throw error;
    }
  } else {
    delivery.status = "blocked";
    delivery.recipient = recipient;
    delivery.subject = subject;
    delivery.scheduledForISO = scheduledForISO;
    delivery.missingPrerequisites = missing;
    delivery.blockSignature = signature;
    delivery.blockedNotifiedAt = null;
    delivery.error = "";
    await delivery.save();
  }

  const alert = buildBlockedAutomation4Alert(row, missing);
  const result = await emailSender({
    to: automationAlertRecipient(),
    subject: alert.subject,
    html: alert.html,
    text: alert.text,
  });
  if (!result?.ok) {
    delivery.error = clean(result?.error || "The missing-link alert was rejected.").slice(0, 1000);
    await delivery.save();
    throw new Error(delivery.error);
  }
  delivery.blockedNotifiedAt = new Date();
  delivery.messageId = result.messageId || "";
  await delivery.save();
  return { held: true, alreadySent: false, notified: true };
};

export const runClientAutomations = async ({
  now = new Date(),
  bookingModel = BookingBoardItem,
  deliveryModel = ClientAutomationDelivery,
  emailSender = sendEmail,
  attachmentBuilder = buildIntroInvoiceAttachments,
  extrasAttachmentBuilder = buildExtrasInvoiceAttachments,
  cloudinaryClient = cloudinary,
  actProfileModel = Act,
  automationConfigModel = AutomationConfig,
  clientLinkBuilder = withClientUploadLink,
} = {}) => {
  if (clean(process.env.CLIENT_AUTOMATIONS_ENABLED).toLowerCase() !== "true") {
    return { enabled: false, considered: 0, sent: 0, skipped: 0, failed: 0 };
  }
  const allowlist = configuredAllowlist();
  if (!allowlist.size) {
    return { enabled: true, considered: 0, sent: 0, skipped: 0, failed: 0, reason: "empty_allowlist" };
  }
  const todayISO = londonTodayISO(now);
  const bookingRefs = configuredBookingRefs();
  const notBefore = isoDate(process.env.CLIENT_AUTOMATIONS_NOT_BEFORE);
  if (notBefore && todayISO < notBefore) {
    return { enabled: true, considered: 0, sent: 0, skipped: 0, failed: 0, reason: "not_before" };
  }

  const query = {
    siteAutomationsEnabled: { $ne: false },
    $or: [
      { clientEmail: { $in: [...allowlist] } },
      { "clientEmails.email": { $in: [...allowlist] } },
    ],
  };
  if (bookingRefs.size) query.bookingRef = { $in: [...bookingRefs] };
  const rows = await bookingModel.find(query).lean();
  const reviewConfig = rows.some(row => reviewPlanItems(row).length || isEncoreBooking(row) || hasSeparateDetailsReminders(row) || row.importMetadata?.referralEmailEnabled)
    ? await automationConfigModel.findOne({ key: "client-email-rules" }).lean() : null;
  const summary = {
    enabled: true,
    considered: rows.length,
    sent: 0,
    blocked: 0,
    alertsSent: 0,
    skipped: 0,
    failed: 0,
  };

  const loadActProfile = async (row) => {
    if (row?.actData?.extras && Object.keys(row.actData.extras).length) return row;
    const actName = clean(row?.actTscName || row?.actName || row?.bandName);
    if (!actName || !actProfileModel?.findOne) return row;
    const query = actProfileModel.findOne({ $or: [{ tscName: actName }, { name: actName }] });
    const profile = typeof query?.lean === "function" ? await query.lean() : await query;
    if (!profile) return row;
    return {
      ...row,
      actData: {
        ...profile,
        extras: profile.extras || {},
        countyFees: profile.countyFees || {},
        countyTravelSettings: profile.countyTravelSettings || {},
      },
    };
  };

  for (const row of rows) {
    if (clientAutomationReviewPending(row)) { summary.skipped += 1; continue; }
    const deliveryQuery = typeof deliveryModel.find === "function"
      ? deliveryModel.find({ bookingId: row._id, status: "sent" }) : null;
    const priorDeliveries = deliveryQuery ? await deliveryQuery.lean() : row.automationDeliveries || [];
    const schedulingRow = { ...row, automationDeliveries: [...priorDeliveries] };
    const recipient = rowEmails(row).find((email) => allowlist.has(email));
    const sendClientAutomation = async ({
      automationKey,
      automationNumber,
      schedule,
      email,
      attachInvoice = false,
      extrasOnly = false,
    }) => {
      if(row.importMetadata?.clientAutomationMode==='reviews_only' && !reviewPlanItems(row).some(item=>Number(item.automationNumber)===Number(automationNumber))) {summary.skipped+=1;return;}
      if (!recipient || !schedule.eligible || schedulingRow.automationDeliveries.some(item => item.status === 'sent' && Number(item.automationNumber) === Number(automationNumber))) {
        summary.skipped += 1;
        return;
      }
      // Pre-event reminders are not catch-up mail: never send a past scheduled reminder on activation.
      if([10,11,14,16,36,37,38].includes(Number(automationNumber)) && schedule.plannedISO < todayISO) {summary.skipped+=1;return;}
      const delivery = await claimDelivery({
        deliveryModel,
        row,
        recipient,
        scheduledForISO: schedule.sendISO,
        subject: email.subject,
        automationKey,
        automationNumber,
      });
      if (!delivery) {
        summary.skipped += 1;
        return;
      }
      try {
        if(row.secureClientUploads && !externalClientLink(row,'eventSheet')) {
          const original=clientEventSheetUrl(row);
          if(email.text?.includes(original) || email.html?.includes(original)){
            const linked=await clientLinkBuilder(row),secure=clientEventSheetUrl(linked);
            email={...email,text:email.text?.split(original).join(secure),html:email.html?.split(original).join(escapeEmailHtml(secure))};
          }
        }
        const linkedInvoice = !extrasOnly && row.importMetadata?.invoiceAttachmentPolicy === 'link_only' && externalClientLink(row, 'invoice') && !row.importMetadata?.attachOriginalClientInvoice;
        if (attachInvoice && linkedInvoice) {
          email = {...email, text: email.text.replace(/invoice attached/gi, 'invoice linked below').replace(/attached invoice/gi, 'linked invoice') + `\n\nOpen your invoice: ${linkedInvoice}`, html: email.html.replace(/invoice attached/gi, 'invoice linked below').replace(/attached invoice/gi, 'linked invoice') + emailLink('Open your invoice', linkedInvoice)};
        }
        const attachments = attachInvoice && !linkedInvoice
          ? await (extrasOnly ? extrasAttachmentBuilder : attachmentBuilder)(row, { cloudinaryClient })
          : [];
        if (attachInvoice && !linkedInvoice && !attachments.length) {
          throw new Error("No issued invoice PDF is recorded for this booking.");
        }
        const result = await emailSender({
          to: recipient,
          cc: automationCc(row, recipient),
          bcc: "hello@thesupremecollective.co.uk",
          subject: email.subject,
          html: email.html,
          text: email.text,
          ...(attachments.length ? { attachments } : {}),
        });
        if (!result?.ok) throw new Error(result?.error || "Email provider rejected the message.");
        delivery.status = "sent";
        delivery.sentAt = new Date();
        delivery.messageId = result.messageId || "";
        delivery.invoiceAttached = attachments.length > 0;
        delivery.cc = automationCc(row, recipient);
        await delivery.save();
        summary.sent += 1;
        schedulingRow.automationDeliveries.push({ automationNumber, status: "sent", sentAt: todayISO });
      } catch (error) {
        delivery.status = "failed";
        delivery.error = clean(error?.message).slice(0, 1000);
        await delivery.save();
        summary.failed += 1;
      }
    };

    for (const item of reviewPlanItems(row)) {
      const number = Number(item.automationNumber);
      const rule = reviewConfig?.rules?.find(candidate => Number(candidate.sourceNumber) === number);
      const schedule = reviewPlanSchedule(schedulingRow, number, todayISO);
      if (!rule || rule.enabled === false || !schedule.eligible) {
        summary.skipped += 1;
        continue;
      }
      try {
        const email = buildClientReviewEmail(rule,row);
        await sendClientAutomation({
          automationKey: `automation-${number}-booking-review-request`,
          automationNumber: number,
          schedule,
          email,
        });
      } catch {
        summary.failed += 1;
      }
    }

    if(row.importMetadata?.clientAutomationMode==='reviews_only')continue;

    if ((isBalancePaid(row) && !hasUnifiedClientDeadline(row)) || isEncoreBooking(row)) summary.skipped += 1;
    else await sendClientAutomation({
      automationKey: AUTOMATION_10_KEY,
      automationNumber: AUTOMATION_10_NUMBER,
      schedule: automation10Schedule(row, todayISO),
      email: buildAutomation10Email(row),
      attachInvoice: !isBalancePaid(row),
    });

    if(!hasUnifiedClientDeadline(row)) await sendClientAutomation({
      automationKey: AUTOMATION_16_KEY,
      automationNumber: AUTOMATION_16_NUMBER,
      schedule: automation16Schedule(row, todayISO),
      email: buildAutomation16Email(row),
    });

    if(!hasUnifiedClientDeadline(row)) await sendClientAutomation({
      automationKey: AUTOMATION_14_KEY,
      automationNumber: isEncoreBooking(row) ? 36 : AUTOMATION_14_NUMBER,
      schedule: automation14Schedule(row, todayISO),
      email: buildAutomation14Email(row),
    });

    if (hasSeparateDetailsReminders(row) && !isEncoreBooking(row)) {
      for (const number of [37,38]) {
        const rule=selectEventDetailsReminderRule(row,number,reviewConfig?.rules||[]);
        if(!rule || rule.enabled===false){summary.skipped+=1;continue;}
        const email=separateDetailsEmail(row,number,rule);
        await sendClientAutomation({automationKey:`automation-${number}-event-sheet-playlist`,automationNumber:number,schedule:eventDetailsReminderSchedule(row,number,todayISO),email});
      }
    }
    const referralISO=referralSendISO(row);
    const referralRule=reviewConfig?.rules?.find(rule=>Number(rule.sourceNumber)===23);
    if(referralISO && referralRule?.enabled!==false && referralRule) {
      const email=referralEmail(row,referralRule,resolveBookedActName({board:row})||'the band');
      await sendClientAutomation({automationKey:'automation-23-wedding-referral',automationNumber:23,schedule:scheduledWindow({plannedISO:referralISO,todayISO,lastISO:shiftISODate(referralISO,30)}),email:{...email,html:emailShell(automationBodyToHtml(email.text))}});
    }

    if (isEncoreBooking(row)) {
      for (const number of [37, 38]) {
        const rule = selectEventDetailsReminderRule(row,number,reviewConfig?.rules||[]);
        if (!rule || rule.enabled === false) continue;
        const schedule = eventDetailsReminderSchedule(row, number, todayISO);
        if (!schedule.eligible) { summary.skipped += 1; continue; }
        try {
          await sendClientAutomation({
            automationKey: `automation-${number}-event-sheet-playlist`, automationNumber: number,
            schedule, email: hasUnifiedClientDeadline(row) ? buildUnifiedDeadlineEmail(row, number === 38) : buildEventDetailsReminderEmail(row, rule),
            attachInvoice: eventDetailsExtrasState(row, rule).shouldAttachInvoice, extrasOnly: true,
          });
        } catch { summary.failed += 1; }
      }
    }

    await sendClientAutomation({
      automationKey: AUTOMATION_30_KEY,
      automationNumber: AUTOMATION_30_NUMBER,
      schedule: automation30Schedule(row, todayISO),
      email: buildAutomation30Email(row),
    });

    const automation30Delivery = await deliveryModel.findOne({
      automationKey: AUTOMATION_30_KEY,
      bookingId: row._id,
    });
    await sendClientAutomation({
      automationKey: AUTOMATION_26_KEY,
      automationNumber: AUTOMATION_26_NUMBER,
      schedule: automation26Schedule(row, todayISO, automation30Delivery),
      email: buildAutomation26Email(row),
    });

    const addOnSchedule = automation21Schedule(schedulingRow, todayISO);
    const skipPastAddOn = row.importMetadata?.skipPastClientAutomations === true && addOnSchedule.reason === 'catch_up';
    if (addOnSchedule.eligible && !skipPastAddOn) {
      try {
        const enrichedRow = await loadActProfile(row);
        const options = actAddOnOptions(enrichedRow);
        if (/^Please ask me/i.test(options)) {
          throw new Error("No act add-on pricing is available for this booking.");
        }
        await sendClientAutomation({
          automationKey: AUTOMATION_21_KEY,
          automationNumber: AUTOMATION_21_NUMBER,
          schedule: addOnSchedule,
          email: buildAutomation21Email(enrichedRow),
        });
      } catch {
        summary.failed += 1;
      }
    } else {
      summary.skipped += 1;
    }

    if ((isBalancePaid(row) && !hasUnifiedClientDeadline(row)) || isEncoreBooking(row)) summary.skipped += 1;
    else await sendClientAutomation({
      automationKey: AUTOMATION_11_KEY,
      automationNumber: AUTOMATION_11_NUMBER,
      schedule: automation11Schedule(row, todayISO),
      email: buildAutomation11Email(row),
      attachInvoice: !isBalancePaid(row),
    });

    const vocalistSchedule = automation4Schedule(row, todayISO);
    if (!vocalistSchedule.eligible) {
      summary.skipped += 1;
      continue;
    }
    const vocalistRow = await withBandEventSheetUrl(row);
    const vocalistEmail = buildAutomation4Email(vocalistRow);
    if (!vocalistEmail.recipients.length) {
      summary.skipped += 1;
      continue;
    }
    const missing = missingAutomation4Prerequisites(row);
    if (missing.length) {
      try {
        const hold = await holdAutomation4ForMissingLinks({
          deliveryModel,
          emailSender,
          row,
          recipient: vocalistEmail.recipients.join(", "),
          scheduledForISO: vocalistSchedule.sendISO,
          subject: vocalistEmail.subject,
          missing,
        });
        if (hold.alreadySent) summary.skipped += 1;
        else {
          summary.blocked += 1;
          if (hold.notified) summary.alertsSent += 1;
        }
      } catch {
        summary.failed += 1;
      }
      continue;
    }
    const vocalistDelivery = await claimDelivery({
      deliveryModel,
      row,
      recipient: vocalistEmail.recipients.join(", "),
      scheduledForISO: vocalistSchedule.sendISO,
      subject: vocalistEmail.subject,
      automationKey: AUTOMATION_4_KEY,
      automationNumber: AUTOMATION_4_NUMBER,
    });
    if (!vocalistDelivery) {
      summary.skipped += 1;
      continue;
    }
    try {
      const result = await emailSender({
        to: vocalistEmail.recipients,
        bcc: "hello@thesupremecollective.co.uk",
        subject: vocalistEmail.subject,
        html: vocalistEmail.html,
        text: vocalistEmail.text,
      });
      if (!result?.ok) throw new Error(result?.error || "Email provider rejected the message.");
      vocalistDelivery.status = "sent";
      vocalistDelivery.sentAt = new Date();
      vocalistDelivery.messageId = result.messageId || "";
      await vocalistDelivery.save();
      summary.sent += 1;
    } catch (error) {
      vocalistDelivery.status = "failed";
      vocalistDelivery.error = clean(error?.message).slice(0, 1000);
      await vocalistDelivery.save();
      summary.failed += 1;
    }
  }
  return summary;
};
