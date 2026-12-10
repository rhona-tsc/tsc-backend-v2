import { resolveInvoiceManagementSplit, managementForPaymentStage } from '../utils/invoiceManagementSplit.js';
import {externalClientLink} from '../utils/bookingClientLinks.js';
import { extraPayments, extrasWithPaymentFraction, partialExtrasReceiptRow } from '../utils/extraInvoicePayments.js';
import { balanceDueISO } from '../utils/balanceDueDate.js';
// controllers/invoicesController.js
import { startOfDay, subDays, subHours, isValid, parseISO } from "date-fns";
import { isOriginalBookingExternallyCollected, originalBookingPaymentProvider } from "../utils/encoreSettlement.js";
import Booking from "../models/bookingModel.js";
import { enqueueReminder } from "../services/remindersQueue.js"; // BullMQ / Agenda / node-cron wrapper
import Stripe from "stripe";
import BookingBoardItem from "../models/bookingBoardItem.js";
import PDFDocument from "pdfkit";
import cloudinary from "../config/cloudinary.js";
import path from "path";
import fs from "fs";
import sendEmail from "../utils/sendEmail.js";
import { getDepositPaidToInvoiceCompany, getVerifiedAgentInvoiceCredit } from "../utils/invoiceDeposit.js";
import { resolveInvoiceAmounts } from "../utils/invoiceAmounts.js";
import { createOrReuseBalanceCheckout, fulfilBalanceCheckout, balanceIsPaid } from "../services/bookingBalancePaymentService.js";
import { finalDetailsDueISO } from "../utils/finalDetailsDueDate.js";

const STRIPE_API_VERSION = "2024-06-20";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY_V2, {
  apiVersion: STRIPE_API_VERSION,
});

const bmmStripe = process.env.BMM_STRIPE_SECRET_KEY
  ? new Stripe(process.env.BMM_STRIPE_SECRET_KEY, {
      apiVersion: STRIPE_API_VERSION,
    })
  : stripe;

const getStripeClientForCompany = (invoiceCompany) => {
  const brand = String(invoiceCompany?.brand || invoiceCompany || "TSC")
    .trim()
    .toUpperCase();

  if (brand === "BMM") return bmmStripe;
  return stripe;
};

const looksLikeObjectId = (v) =>
  typeof v === "string" && /^[0-9a-f]{24}$/i.test(v);

const findBookingBoardItem = async (identifier) => {
  const value = String(identifier || "").trim();
  if (!value) return null;

  if (looksLikeObjectId(value)) {
    const direct = await BookingBoardItem.findById(value).lean();
    if (direct) return direct;

    const linked = await BookingBoardItem.findOne({
      $or: [{ bookingId: value }, { sourceBookingId: value }],
    }).lean();
    if (linked) return linked;
  }

  return BookingBoardItem.findOne({ bookingRef: value }).lean();
};

const BMM_VAT_ENROLMENT_DATE_ISO =
  process.env.BMM_VAT_ENROLMENT_DATE_ISO || "2026-02-07";

const getInvoiceCompanyBrand = (row) =>
  String(row?.invoiceCompany || row?.accounting?.invoiceCompany || "TSC")
    .trim()
    .toUpperCase();

const resolveDocumentInvoiceCompanyBrand = ({
  row,
  invoiceType = "main",
  requestedBrand = "",
}) => {
  const requested = String(requestedBrand || "").trim().toUpperCase();
  if (requested === "BMM" || requested === "TSC") return requested;

  if (String(invoiceType || "main").toLowerCase() === "deposit") {
    const depositBrand = String(row?.depositInvoice?.invoiceCompany || "")
      .trim()
      .toUpperCase();
    if (depositBrand === "BMM" || depositBrand === "TSC") {
      return depositBrand;
    }

    const bookingRef = String(row?.bookingRef || row?.bookingId || "")
      .trim()
      .toUpperCase();
    const importedFromContract =
      String(row?.importMetadata?.source || "").toLowerCase() ===
      "contract_pdf";

    if (importedFromContract || /^BBM(?:\s|[-_])/.test(bookingRef)) {
      return "BMM";
    }
  }

  return getInvoiceCompanyBrand(row);
};

const getBookingDateForVat = (row) => {
  const value =
    row?.bookingDateISO ||
    row?.bookingDate ||
    row?.invoiceDateISO ||
    row?.invoiceDate ||
    row?.payments?.boardInvoiceCreatedAt ||
    row?.createdAt ||
    row?.enquiryDateISO ||
    row?.enquiryDate ||
    "";

  if (!value) return null;

  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(value))
    ? new Date(`${value}T00:00:00Z`)
    : new Date(value);

  return Number.isNaN(date.getTime()) ? null : date;
};

const getEffectiveVatRate = (row, fallbackRate = 0) => {
  const storedRate = Number(row?.accounting?.vatRate ?? fallbackRate);

  if (getInvoiceCompanyBrand(row) !== "BMM") {
    return Number.isFinite(storedRate) ? storedRate : 0;
  }

  const bookingDate = getBookingDateForVat(row);
  const enrolmentDate = new Date(`${BMM_VAT_ENROLMENT_DATE_ISO}T00:00:00Z`);

  // A real booking/invoice issue date takes precedence over stale accounting
  // imported from the previous system.
  if (bookingDate) {
    return bookingDate < enrolmentDate ? 0 : Number(fallbackRate || 0);
  }

  return Number.isFinite(storedRate) ? storedRate : 0;
};

// Keep the same origin helper you used elsewhere
const getOrigin = (req) => {
  const env = process.env.FRONTEND_URL && String(process.env.FRONTEND_URL);
  const hdr = req.headers.origin && String(req.headers.origin);
  const fallback = "http://localhost:5174";
  const chosen = env || hdr || fallback;
  try {
    const u = new URL(chosen);
    return `${u.protocol}//${u.host}`;
  } catch {
    return fallback;
  }
};

export const scheduleBalance = async (req, res) => {
  try {
    const {
      bookingId,
      actId,
      customerId, // optional Stripe customer id
      eventDateISO,
      currency = "GBP",
      amountPence,
      metadata = {},
      dueAtISO, // optional; if omitted we compute event - 14 days
    } = req.body;

    if (!bookingId || !eventDateISO || !amountPence) {
      return res
        .status(400)
        .json({ success: false, message: "Missing required fields." });
    }

    const eventDate = parseISO(eventDateISO);
    if (!isValid(eventDate)) {
      return res
        .status(400)
        .json({ success: false, message: "Invalid eventDateISO." });
    }

    const booking = await Booking.findOne({
      $or: [{ bookingId }, { _id: bookingId }],
    });
    if (!booking) {
      return res
        .status(404)
        .json({ success: false, message: "Booking not found." });
    }
    const computedDue = parseISO(balanceDueISO({ ...booking.toObject(), eventDateISO }));
    // The server is authoritative; old browser helpers must not postpone payment.
    const dueAt = booking.paymentTermsVersion ? computedDue : (dueAtISO ? parseISO(dueAtISO) : computedDue);
    if (!isValid(dueAt)) return res.status(400).json({success:false,message:'Invalid balance due date.'});
    if (isOriginalBookingExternallyCollected(booking)) return res.status(409).json({ success: false, message: `Payment arranged through ${originalBookingPaymentProvider(booking)}. Use the extras invoice.` });
    booking.balanceDueAt = dueAt;
    booking.balanceAmountPence = amountPence;
    booking.balanceStatus = "scheduled";
    await booking.save();

    // ── (Optional) Create Stripe draft invoice ────────────────────────────────
    // Only if you want to manage the balance via Stripe Invoices:
    let stripeInvoiceId = null;
    try {
      if (customerId) {
        const inv = await stripe.invoices.create({
          customer: customerId,
          collection_method: "send_invoice",
          currency: currency.toLowerCase(),
          auto_advance: false,
          metadata: { bookingId, ...metadata },
        });

        await stripe.invoiceItems.create({
          customer: customerId,
          amount: amountPence,
          currency: currency.toLowerCase(),
          description: "Balance payment",
          invoice: inv.id,
        });

        stripeInvoiceId = inv.id;
        booking.stripeInvoiceId = inv.id;
        await booking.save();
      }
    } catch (e) {
      console.warn("⚠️ Stripe draft invoice creation failed:", e?.message || e);
    }

    // ── Queue reminders ───────────────────────────────────────────────────────
    // Times: 7d before due, 3d before due, on due (9am), + optional 1d after if unpaid
    const at7d = subDays(dueAt, 7);
    const at3d = subDays(dueAt, 3);
    const onDueMorning = subHours(startOfDay(dueAt), -9); // 09:00 local

    await Promise.all([
      enqueueReminder("BALANCE_REMINDER", {
        bookingId,
        whenISO: at7d.toISOString(),
        kind: "7d",
      }),
      enqueueReminder("BALANCE_REMINDER", {
        bookingId,
        whenISO: at3d.toISOString(),
        kind: "3d",
      }),
      enqueueReminder("BALANCE_REMINDER", {
        bookingId,
        whenISO: onDueMorning.toISOString(),
        kind: "due",
      }),
      enqueueReminder("BALANCE_REMINDER", {
        bookingId,
        whenISO: subHours(onDueMorning, -24).toISOString(),
        kind: "overdue+1d",
      }),
    ]);

    return res.json({
      success: true,
      stripeInvoiceId,
      dueAtISO: dueAt.toISOString(),
    });
  } catch (err) {
    console.error("scheduleBalance error:", err);
    return res
      .status(500)
      .json({ success: false, message: "Failed to schedule balance." });
  }
};

export const getOrCreateBalanceLink = async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    const { idOrRef } = req.params;
    const booking = await Booking.findOne(
      looksLikeObjectId(idOrRef) ? { _id: idOrRef } : { bookingId: idOrRef },
    );
    if (!booking) return res.status(404).json({ success: false, message: "Booking not found." });
    const board = await BookingBoardItem.findOne({ bookingRef: booking.bookingId }).lean();
    if (isOriginalBookingExternallyCollected(booking) || isOriginalBookingExternallyCollected(board || {})) {
      return res.status(409).json({ success: false, message: `Payment arranged through ${originalBookingPaymentProvider(booking) || originalBookingPaymentProvider(board || {})}. Use the extras invoice.` });
    }
    // The amount is calculated from saved booking totals, never a query parameter.
    const client = getStripeClientForCompany(booking.accounting?.invoiceCompany || booking.invoiceCompany);
    const result = await createOrReuseBalanceCheckout(booking, client);
    return res.json({ success: true, ...result });
  } catch (err) {
    console.error("Balance checkout unavailable:", { type: err?.type, code: err?.code });
    return res.status(503).json({ success: false,
      message: "Online balance payment is unavailable right now. Please contact us before making a payment." });
  }
};

export const getBalancePaymentStatus = async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    const { idOrRef } = req.params;
    const booking = await Booking.findOne(
      looksLikeObjectId(idOrRef) ? { _id: idOrRef } : { bookingId: idOrRef },
    );
    if (!booking) return res.status(404).json({ success: false });
    const sessionId = String(req.query?.session_id || "");
    if (!sessionId.startsWith("cs_") || sessionId !== booking.balanceInvoiceId) {
      return res.status(400).json({ success: false, message: "Payment session does not match this booking." });
    }
    const client = getStripeClientForCompany(booking.accounting?.invoiceCompany || booking.invoiceCompany);
    const session = await client.checkout.sessions.retrieve(sessionId);
    const paid = await fulfilBalanceCheckout(session);
    return res.json({ success: true, paid: paid || balanceIsPaid(booking) });
  } catch (err) {
    console.error("Balance verification failed:", { type: err?.type, code: err?.code });
    return res.status(503).json({ success: false, message: "Payment confirmation is pending. Please contact us before paying again." });
  }
};

export const getOrCreateAddonLink = async (req, res) => {
  try {
    const { idOrRef } = req.params;
    const refreshRequested = String(req.query?.refresh || "") === "1";

    const amountPence = Number(
      req.query?.amountPence || req.query?.expectedAmountPence || 0,
    );

    if (!amountPence || amountPence <= 0) {
      return res
        .status(400)
        .json({ success: false, message: "Missing amountPence." });
    }

    const rawStage = String(req.query?.stage || "full").toLowerCase();
    const stage = rawStage === "deposit" ? "deposit" : "full";
    const paymentStage = stage === "deposit" ? "addon_deposit" : "addon_full";

    const booking = await Booking.findOne(
      looksLikeObjectId(idOrRef) ? { _id: idOrRef } : { bookingId: idOrRef },
    );

    if (!booking) {
      return res
        .status(404)
        .json({ success: false, message: "Booking not found." });
    }

    const existingAmountMatches =
      Number(booking?.addonAmountPence || 0) === Number(amountPence || 0);

    if (booking.addonInvoiceUrl && existingAmountMatches && !refreshRequested) {
      return res.json({ success: true, url: booking.addonInvoiceUrl });
    }

    if (!existingAmountMatches || refreshRequested) {
      booking.addonInvoiceUrl = "";
      booking.addonInvoiceId = "";
    }

    const origin = getOrigin(req);
    const ref = booking.bookingId || String(booking._id);

    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      payment_method_types: ["card"],
      line_items: [
        {
          price_data: {
            currency: (booking?.totals?.currency || "GBP").toLowerCase(),
            product_data: { name: `Add-on payment for ${ref}` },
            unit_amount: amountPence,
          },
          quantity: 1,
        },
      ],
      success_url: `${origin}/event-sheet/${ref}?addonPaid=1&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/event-sheet/${ref}?addonCanceled=1`,
      allow_promotion_codes: true,
      metadata: {
        category: "addon",
        bookingId: ref,
        bookingMongoId: String(booking._id),
        addonAmountPence: String(amountPence),
        paymentStage,
      },
    });

    // NOTE: If your Booking schema is strict and doesn’t include these fields,
    // this save won’t persist them. In that case, add them to the schema.
    booking.addonAmountPence = amountPence;
    booking.addonInvoiceUrl = session.url;
    booking.addonInvoiceId = session.id;
    booking.addonStatus = "sent";
    await booking.save();

    return res.json({ success: true, url: session.url });
  } catch (err) {
    console.error("getOrCreateAddonLink error:", err);
    return res.status(500).json({
      success: false,
      message: "Failed to create or fetch add-on link.",
    });
  }
};

const getOrCreateStripeCustomer = async ({ email, name }) => {
  if (!email) throw new Error("customerEmail is required for invoice flow");

  // try find existing

  const existing = await stripe.customers.list({ email, limit: 1 });

  if (existing?.data?.[0]) return existing.data[0];

  // create new

  return await stripe.customers.create({ email, name: name || undefined });
};

export const createInvoicePayLink = async (req, res) => {
  try {
    const roundInt = (n) => Math.round(Number(n || 0));
    const toLower = (s) => String(s || "").toLowerCase();
    const clampPence = (n) => Math.max(0, roundInt(n));

    const DEPOSIT_RATE = Number(process.env.TSC_DEPOSIT_RATE ?? 0.33);
    const DEFAULT_VAT_RATE = Number(process.env.TSC_VAT_RATE ?? 0.2);

    const {
      bookingIdOrRef,
      stage, // deposit | full | balance | addon_deposit | addon_full
      amountPence,
      currency = "GBP",
      description,
      customerEmail,
      customerName,
      daysUntilDue = 7,
      metadata = {},
      replaceExistingInvoice = true, // default true
    } = req.body || {};

    const stageNorm = String(stage || "")
      .trim()
      .toLowerCase();

    if (
      !bookingIdOrRef ||
      !stageNorm ||
      !amountPence ||
      Number(amountPence) <= 0
    ) {
      return res.status(400).json({
        success: false,
        message: "Missing required fields.",
      });
    }

    if (!customerEmail) {
      return res.status(400).json({
        success: false,
        message: "customerEmail is required.",
      });
    }

    const booking = await Booking.findOne(
      looksLikeObjectId(bookingIdOrRef)
        ? { _id: bookingIdOrRef }
        : { bookingId: bookingIdOrRef },
    );

    if (!booking) {
      return res.status(404).json({
        success: false,
        message: "Booking not found.",
      });
    }

    if (isOriginalBookingExternallyCollected(booking) && !["addon_deposit", "addon_full"].includes(stageNorm)) {
      return res.status(409).json({ success: false, message: `Payment arranged through ${originalBookingPaymentProvider(booking)}. Use the extras invoice.` });
    }
    const VAT_RATE = getEffectiveVatRate(booking, DEFAULT_VAT_RATE);

    // Void old invoice first, if requested
    let voidedInvoice = null;
    if (replaceExistingInvoice) {
      voidedInvoice = await voidExistingStripeInvoiceIfAny(booking);
    }

    const totalPence = clampPence(amountPence);
    let commissionPence = 0;
    let passThroughPence = 0;

    if (stageNorm === "deposit" || stageNorm === "addon_deposit") {
      commissionPence = totalPence;
      passThroughPence = 0;
    } else if (stageNorm === "balance") {
      commissionPence = 0;
      passThroughPence = totalPence;
    } else if (stageNorm === "full" || stageNorm === "addon_full") {
      commissionPence = clampPence(totalPence * DEPOSIT_RATE);
      if (commissionPence > totalPence) commissionPence = totalPence;
      passThroughPence = totalPence - commissionPence;
    } else {
      return res.status(400).json({
        success: false,
        message:
          "Invalid stage. Use deposit | full | balance | addon_deposit | addon_full.",
      });
    }

    if (['full', 'balance'].includes(stageNorm)) {
      const board = await BookingBoardItem.findOne({$or:[{bookingId:booking._id},{sourceBookingId:booking._id},{bookingRef:booking.bookingId}]}).lean();
      const source = board || booking.toObject();
      const fullGross = source.originalBookingTotal ?? source.grossValue ?? source.fee ?? source.amount;
      const basis = resolveInvoiceManagementSplit(source, {storedGross:fullGross});
      const allocated = managementForPaymentStage(basis, {stage:stageNorm,fullGross,amountPence:totalPence});
      if (allocated) ({commissionPence,passThroughPence} = allocated);
    }

    const commissionGross = commissionPence / 100;
    const commissionVat = commissionGross * (VAT_RATE / (1 + VAT_RATE));
    const commissionNet = commissionGross - commissionVat;
    const passThroughGross = passThroughPence / 100;

    const customer = await getOrCreateStripeCustomer({
      email: customerEmail,
      name: customerName,
    });

    const invoice = await stripe.invoices.create({
      customer: customer.id,
      collection_method: "send_invoice",
      days_until_due: Number(daysUntilDue) || 7,
      auto_advance: false,
      currency: toLower(currency),
      footer: [
        "Bank transfer details:",

        "Account name: The Supreme Collective Limited",

        "Sort code: 608371",

        "Account number: 00973473",

        `Reference: ${booking.bookingId}`,
      ].join("\n"),

      custom_fields: [
        { name: "Payment reference", value: booking.bookingId },

        { name: "Payment method", value: "Bank transfer accepted" },
      ],
      metadata: {
        bookingId: booking.bookingId,
        bookingMongoId: String(booking._id),
        stage: stageNorm,
        total_pence: String(totalPence),
        commission_pence: String(commissionPence),
        pass_through_pence: String(passThroughPence),
        replaced_invoice_id: voidedInvoice?.id || "",
        ...metadata,
      },
    });

    const suffix = booking?.bookingId ? ` (${booking.bookingId})` : "";

    // 1) Agency fee line
    if (commissionPence > 0) {
      await stripe.invoiceItems.create({
        customer: customer.id,
        invoice: invoice.id,
        amount: commissionPence,
        currency: toLower(currency),
        description:
          description ||
          `${stageNorm.startsWith("addon") ? "Add-on" : ""} The Supreme Collective agency fee${suffix}`,
        metadata: {
          bookingId: booking.bookingId,
          bookingMongoId: String(booking._id),
          stage: stageNorm,
          bucket: "commission",
          commission_gross: String(commissionGross.toFixed(2)),
          commission_vat: String(commissionVat.toFixed(2)),
          commission_net: String(commissionNet.toFixed(2)),
          ...metadata,
        },
      });
    }

    // 2) Artist fee line
    if (passThroughPence > 0) {
      await stripe.invoiceItems.create({
        customer: customer.id,
        invoice: invoice.id,
        amount: passThroughPence,
        currency: toLower(currency),
        description:
          description ||
          `${stageNorm.startsWith("addon") ? "Add-on" : ""} artist fee${suffix}`,
        metadata: {
          bookingId: booking.bookingId,
          bookingMongoId: String(booking._id),
          stage: stageNorm,
          bucket: "pass_through",
          pass_through_gross: String(passThroughGross.toFixed(2)),
          ...metadata,
        },
      });
    }

    const finalized = await stripe.invoices.finalizeInvoice(invoice.id, {
      auto_advance: true,
    });

    const currencyUpper = String(currency || "GBP").toUpperCase();

    const accountingPatch = {
      paymentStage: stageNorm,
      vatRate: VAT_RATE,
      commissionGross: Number(commissionGross.toFixed(2)),
      commissionVat: Number(commissionVat.toFixed(2)),
      commissionNet: Number(commissionNet.toFixed(2)),
      passThroughGross: Number(passThroughGross.toFixed(2)),
      currency: currencyUpper,
    };

    if (stageNorm === "balance") {
      booking.paymentLink = finalized.hosted_invoice_url || "";
      booking.invoicePdfUrl = finalized.invoice_pdf || "";
      booking.stripeInvoiceId = finalized.id;
      booking.balanceInvoiceId = finalized.id;
      booking.balanceInvoiceUrl = finalized.hosted_invoice_url || "";
      booking.balanceInvoicePdfUrl = finalized.invoice_pdf || "";
      booking.balanceStatus = "sent";
      booking.balancePaid = false;
      booking.accounting = accountingPatch;
    } else if (stageNorm === "addon_deposit" || stageNorm === "addon_full") {
      booking.addonPayments = Array.isArray(booking.addonPayments)
        ? booking.addonPayments
        : [];

      booking.addonPayments.push({
        stage: stageNorm,
        amountPence: totalPence,
        currency: currencyUpper,
        label: description || "",
        checkoutSessionId: "",
        checkoutUrl: finalized.hosted_invoice_url || "",
        paymentIntentId: finalized.payment_intent || "",
        chargeId: "",
        status: "sent",
        metadata: {
          stripeInvoiceId: finalized.id,
          totalPence,
          commissionPence,
          passThroughPence,
          commissionGross: Number(commissionGross.toFixed(2)),
          commissionVat: Number(commissionVat.toFixed(2)),
          commissionNet: Number(commissionNet.toFixed(2)),
          passThroughGross: Number(passThroughGross.toFixed(2)),
        },
      });

      booking.paymentLink = finalized.hosted_invoice_url || "";
      booking.invoicePdfUrl = finalized.invoice_pdf || "";
      booking.stripeInvoiceId = finalized.id;
      booking.accounting = accountingPatch;
    } else {
      booking.stripeInvoiceId = finalized.id;
      booking.invoiceRequested = true;
      booking.paymentLink = finalized.hosted_invoice_url || "";
      booking.invoicePdfUrl = finalized.invoice_pdf || "";
      booking.accounting = accountingPatch;

      if (stageNorm === "full") {
        booking.totals = booking.totals || {};
        booking.totals.fullAmount = Number((totalPence / 100).toFixed(2));
        booking.totals.depositAmount = 0;
      }

      if (stageNorm === "deposit") {
        booking.totals = booking.totals || {};
        booking.totals.depositAmount = Number((totalPence / 100).toFixed(2));
      }
    }

    await booking.save();

    return res.json({
      success: true,
      bookingId: booking.bookingId,
      stage: stageNorm,
      totalPence,
      commissionPence,
      passThroughPence,
      stripeInvoiceId: finalized.id,
      hosted_invoice_url: finalized.hosted_invoice_url,
      invoice_pdf: finalized.invoice_pdf,
      status: finalized.status,
      voidedPreviousInvoiceId: voidedInvoice?.id || null,
    });
  } catch (err) {
    console.error("createInvoicePayLink error:", err);
    return res.status(500).json({
      success: false,
      message: err?.message || "Failed to create invoice.",
    });
  }
};

const voidExistingStripeInvoiceIfAny = async (booking) => {
  if (!stripe || !booking) return null;

  const candidateIds = [
    booking.stripeInvoiceId,
    booking.balanceInvoiceId,
    ...(Array.isArray(booking.addonPayments)
      ? booking.addonPayments
          .map((p) => p?.metadata?.stripeInvoiceId || p?.stripeInvoiceId || "")
          .filter(Boolean)
      : []),
  ].filter(Boolean);

  const uniqueIds = [...new Set(candidateIds)];

  for (const invoiceId of uniqueIds) {
    try {
      const existing = await stripe.invoices.retrieve(invoiceId);

      // Only void invoices that are still open/draft/uncollectible.
      // Do not attempt to void paid or already void invoices.
      if (
        existing &&
        ["draft", "open", "uncollectible"].includes(
          String(existing.status || ""),
        )
      ) {
        const voided = await stripe.invoices.voidInvoice(invoiceId);
        console.log("🧾 Voided existing Stripe invoice:", {
          bookingId: booking.bookingId,
          invoiceId,
          statusBefore: existing.status,
          statusAfter: voided?.status,
        });
        return voided;
      }
    } catch (err) {
      console.warn("⚠️ Failed to inspect/void old invoice:", {
        bookingId: booking.bookingId,
        invoiceId,
        error: err?.message || err,
      });
    }
  }

  return null;
};

const round2 = (n) => Math.round(Number(n || 0) * 100) / 100;

const vatFromGross = (gross, vatRate = 0.2) => {
  const vat = round2(gross * (vatRate / (1 + vatRate)));
  return { vat, net: round2(gross - vat) };
};

const getPrimaryEmail = (row) =>
  row?.clientEmails?.find?.((e) => e?.email)?.email ||
  row?.clientEmail ||
  row?.userEmail ||
  row?.userAddress?.email ||
  "";

const getInvoiceCompany = (row) => {
  const invoiceCompany = getInvoiceCompanyBrand(row);

  if (invoiceCompany === "BMM") {
    const vatRate = getEffectiveVatRate(row, 0.2);

    return {
      name: "Bamboo Music Management Ltd",
      address: "71-75 Shelton Street, Covent Garden, London, WC2H 9JQ",
      email: "bamboomusicmgmt@gmail.com",
      companyNumber: "09318270",
      vatNumber: vatRate > 0 ? "517 6408 85" : "",
      brand: "BMM",
      accent: "#43d8e8",
      vatRate,
      bank: {
        accountName: "Bamboo Music Management Ltd",
        bankName: "Mettle (Prepay Technologies)",
        sortCode: "040333",
        accountNumber: "43875024",
      },
    };
  }

  return {
    name: "The Supreme Collective Ltd",
    address: "71-75 Shelton Street, Covent Garden, London, WC2H 9JQ",
    email: "hello@thesupremecollective.co.uk",
    companyNumber: "",
    vatNumber: "",
    brand: "TSC",
    accent: "#ff6667",
    vatRate: 0,
    bank: {
      accountName: "The Supreme Collective Limited",
      bankName: "",
      sortCode: "608371",
      accountNumber: "00973473",
    },
  };
};

const formatMoney = (value) => `£${Number(value || 0).toFixed(2)}`;

const formatInvoiceDate = (value) => {
  if (!value) return "TBC";

  const date =
    value instanceof Date
      ? value
      : /^\d{4}-\d{2}-\d{2}$/.test(String(value))
        ? new Date(`${value}T12:00:00`)
        : new Date(value);

  if (Number.isNaN(date.getTime())) return "TBC";

  return date.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
};

const getDueDateThursdayWeekBefore = (eventDateValue) => {
  if (!eventDateValue) return "";

  const eventDate = /^\d{4}-\d{2}-\d{2}$/.test(String(eventDateValue))
    ? new Date(`${eventDateValue}T12:00:00`)
    : new Date(eventDateValue);

  if (Number.isNaN(eventDate.getTime())) return "";

  const due = new Date(eventDate);
  due.setDate(due.getDate() - 7);

  // Move back to Thursday of that week.
  const diffToThursday = due.getDay() - 4;
  due.setDate(due.getDate() - diffToThursday);

  // Store a stable machine-readable date, not a formatted display value.
  return [
    due.getFullYear(),
    String(due.getMonth() + 1).padStart(2, "0"),
    String(due.getDate()).padStart(2, "0"),
  ].join("-");
};

const getSafeInvoiceDueDate = (row, eventDateValue) => balanceDueISO({ ...row, eventDateISO: eventDateValue });

const firstNonEmpty = (...values) =>
  values.find((value) => String(value || "").trim()) || "";

const getInvoiceLogoPath = (invoiceCompany) => {
  const envLogoPath =
    invoiceCompany?.brand === "BMM"
      ? process.env.BMM_INVOICE_LOGO_PATH || ""
      : process.env.TSC_INVOICE_LOGO_PATH || "";

  const fallbackLogoPath =
    invoiceCompany?.brand === "BMM"
      ? path.resolve(process.cwd(), "BambooMusicManagementInvoiceLogo.png")
      : "";

  return envLogoPath || fallbackLogoPath;
};

// Helper: get invoice extras and manual adjustment
const getInvoiceExtrasAndAdjustment = (row) => {
  const invoiceType = String(row?.invoiceType || "main").toLowerCase();

  const sourceExtras = Array.isArray(row?.extras)
    ? row.extras
    : Array.isArray(row?.bookingDetails?.extras)
      ? row.bookingDetails.extras
      : [];

  const invoiceExtras =
    invoiceType === "extras"
      ? sourceExtras.filter((extra) => extra?.includeOnExtrasInvoice !== false)
      : row?.mainInvoiceIncludesExtras === true
        ? sourceExtras.filter((extra) => extra?.includeOnMainInvoice !== false)
        : [];

  const extrasTotal = round2(
    invoiceExtras.reduce(
      (sum, extra) =>
        sum + Number(extra?.price || 0) * (Number(extra?.quantity || 1) || 1),
      0,
    ),
  );

  const manualAdjustment =
    row?.manualAdjustment || row?.bookingDetails?.manualAdjustment || null;

  const manualAdjustmentAmount =
    invoiceType === "extras"
      ? 0
      : round2(
          Number(row?.manualAdjustmentAmount ?? manualAdjustment?.amount ?? 0) ||
            0,
        );

  const manualAdjustmentLabel = String(
    row?.manualAdjustmentLabel ||
      manualAdjustment?.label ||
      "Manual adjustment",
  ).trim();

  return {
    invoiceExtras,
    extrasTotal,
    manualAdjustment,
    manualAdjustmentAmount,
    manualAdjustmentLabel,
  };
};

// Helper: build extra accounting lines for extras invoice
const getExtraLineGross = (extra) =>
  round2(Number(extra?.price || 0) * (Number(extra?.quantity || 1) || 1));

const isRefundableDepositExtra = (extra) => {
  const text = `${extra?.name || ""} ${extra?.key || ""} ${extra?.category || ""}`.toLowerCase();
  return Boolean(
    extra?.refundableDeposit ||
      text.includes("deposit") ||
      text.includes("refundable"),
  );
};

const buildExtraAccountingLines = (invoiceExtras, vatRate = 0.2) => {
  const lines = [];
  let passThroughGross = 0;
  let managementGross = 0;
  let refundableDepositGross = 0;

  invoiceExtras.forEach((extra) => {
    const description = String(extra?.name || extra?.key || "Extra").trim();
    const qty = String(Number(extra?.quantity || 1) || 1);
    const lineGross = getExtraLineGross(extra);
    if (!description || lineGross === 0) return;

    const explicitPassThrough = round2(Number(extra?.passThroughGross || 0));
    const explicitManagement = round2(Number(extra?.managementGross || 0));
    const hasExplicitSplit = explicitPassThrough > 0 || explicitManagement > 0;
    const refundableDeposit = isRefundableDepositExtra(extra);

    if (hasExplicitSplit) {
      const remainingGross = Math.max(
        0,
        round2(lineGross - explicitPassThrough - explicitManagement),
      );

      if (explicitPassThrough > 0) {
        if (refundableDeposit) refundableDepositGross += explicitPassThrough;
        else passThroughGross += explicitPassThrough;
        lines.push({
          description,
          qty,
          amount: explicitPassThrough,
          bucket: refundableDeposit ? "refundable_deposit" : "pass_through",
        });
      }

      if (remainingGross > 0) {
        if (refundableDeposit) {
          refundableDepositGross += remainingGross;
          lines.push({
            description: `${description} — refundable deposit`,
            qty: "1",
            amount: remainingGross,
            bucket: "refundable_deposit",
          });
        } else {
          passThroughGross += remainingGross;
          lines.push({
            description: `${description} — pass-through balance`,
            qty: "1",
            amount: remainingGross,
            bucket: "pass_through",
          });
        }
      }

      if (explicitManagement > 0) {
        managementGross += explicitManagement;
        lines.push({
          description: `Management fee — ${description}`,
          qty: "1",
          amount: explicitManagement,
          bucket: "management",
        });
      }
      return;
    }

    if (refundableDeposit) {
      refundableDepositGross += lineGross;
      lines.push({
        description,
        qty,
        amount: lineGross,
        bucket: "refundable_deposit",
      });
      return;
    }

    passThroughGross += lineGross;
    lines.push({
      description,
      qty,
      amount: lineGross,
      bucket: "pass_through",
    });
  });

  const managementSplit = vatFromGross(managementGross, vatRate);

  return {
    lines,
    passThroughGross: round2(passThroughGross),
    managementGross: round2(managementGross),
    managementNet: managementSplit.net,
    managementVat: managementSplit.vat,
    refundableDepositGross: round2(refundableDepositGross),
    gross: round2(passThroughGross + managementGross + refundableDepositGross),
  };
};

// Helper: build board invoice split
export const buildBoardInvoiceSplit = (rowForInvoice, invoiceCompany) => {
  const invoiceType = String(rowForInvoice?.invoiceType || "main").toLowerCase();
  const {
  invoiceExtras,
  extrasTotal,
  manualAdjustmentAmount,
} = getInvoiceExtrasAndAdjustment(rowForInvoice);

  const fullStoredGross = round2(
    rowForInvoice.grossValue ||
      rowForInvoice.totals?.fullAmount ||
      rowForInvoice.amount ||
      rowForInvoice.fee ||
      0,
  );

  const sourceExtras = Array.isArray(rowForInvoice?.extras)
    ? rowForInvoice.extras
    : Array.isArray(rowForInvoice?.bookingDetails?.extras)
      ? rowForInvoice.bookingDetails.extras
      : [];
  const allExtrasTotal = round2(
    sourceExtras.reduce(
      (sum, extra) =>
        sum + Number(extra?.price || 0) * (Number(extra?.quantity || 1) || 1),
      0,
    ),
  );
  const storedGross =
    invoiceType === "main" && rowForInvoice?.mainInvoiceIncludesExtras !== true
      ? round2(
          rowForInvoice.originalBookingTotal ??
            Math.max(
              fullStoredGross -
                allExtrasTotal -
                Number(manualAdjustmentAmount || 0),
              0,
            ),
        )
      : fullStoredGross;

  const accounting = rowForInvoice.accounting || {};
  // Date-based company policy overrides stale accounting saved on the row.
  const vatRate = Number(invoiceCompany.vatRate ?? accounting.vatRate ?? 0);

  if (invoiceType === "extras") {
    const { invoiceExtras } = getInvoiceExtrasAndAdjustment(rowForInvoice);
    const extraAccounting = buildExtraAccountingLines(invoiceExtras, vatRate);
    const payments = extraPayments(invoiceExtras);
    const paidAmount = round2(payments.reduce((sum, payment) => sum + payment.amount, 0));
    const outstanding = buildExtraAccountingLines(extrasWithPaymentFraction(invoiceExtras), vatRate);

    return {
      gross: extraAccounting.gross,
      storedGross,
      extrasTotal: extraAccounting.gross,
      manualAdjustmentAmount: 0,
      invoiceCompany: invoiceCompany.brand,
      invoiceType: "extras",
      vatRate,
      commissionGross: extraAccounting.managementGross,
      commissionNet: extraAccounting.managementNet,
      commissionVat: extraAccounting.managementVat,
      managementGross: extraAccounting.managementGross,
      managementNet: extraAccounting.managementNet,
      managementVat: extraAccounting.managementVat,
      passThroughGross: extraAccounting.passThroughGross,
      refundableDepositGross: extraAccounting.refundableDepositGross,
      extraLines: extraAccounting.lines,
      payments, paidAmount, amountDue: round2(Math.max(0, extraAccounting.gross - paidAmount)),
      outstandingPassThroughGross: outstanding.passThroughGross,
      outstandingManagementGross: outstanding.managementGross,
      outstandingManagementNet: outstanding.managementNet,
      outstandingManagementVat: outstanding.managementVat,
      outstandingRefundableDepositGross: outstanding.refundableDepositGross,
    };
  }

  const managementBasis = resolveInvoiceManagementSplit(rowForInvoice, {storedGross});
  const commissionGross = managementBasis.eligible ? managementBasis.commissionGross : round2(
    accounting.commissionGross ||
      rowForInvoice.netCommission ||
      rowForInvoice.commissionGross ||
      rowForInvoice.commission ||
      rowForInvoice.estimatedCommission ||
      0,
  );

  const passThroughGross = managementBasis.eligible ? managementBasis.passThroughGross : round2(
    accounting.passThroughGross ||
      rowForInvoice.passThroughGross ||
      Math.max(
        storedGross - commissionGross - extrasTotal - manualAdjustmentAmount,
        0,
      ),
  );

  const extraAccounting = buildExtraAccountingLines(
  invoiceExtras,
  vatRate,
);

  const commissionSplit = vatFromGross(commissionGross, vatRate);
  const calculatedGross = round2(
    passThroughGross + commissionGross + extrasTotal + manualAdjustmentAmount,
  );
  const agentCredit = getVerifiedAgentInvoiceCredit(rowForInvoice);
  const amounts = resolveInvoiceAmounts({
    storedGross,
    calculatedGross,
    adjustments: extrasTotal + manualAdjustmentAmount,
    depositPaid: getDepositPaidToInvoiceCompany(rowForInvoice),
  });

 return {
  ...amounts,
  agentCredit,
  amountDue: round2(Math.max(0, amounts.amountDue - agentCredit)),
  storedGross,
  extrasTotal,
  manualAdjustmentAmount,
  invoiceCompany: invoiceCompany.brand,
  invoiceType: "main",
  vatRate,

  // Main booking split
  managementFeeBasis: managementBasis,
  managementGross: commissionGross,
  managementNet: commissionSplit.net,
  managementVat: commissionSplit.vat,
  commissionGross,
  commissionNet: commissionSplit.net,
  commissionVat: commissionSplit.vat,
  passThroughGross,

  // Extras split
  extraPassThroughGross: extraAccounting.passThroughGross,
  extraManagementGross: extraAccounting.managementGross,
  extraManagementNet: extraAccounting.managementNet,
  extraManagementVat: extraAccounting.managementVat,
  extraRefundableDepositGross:
    extraAccounting.refundableDepositGross,

  // Combined invoice totals
  totalSupplierGross: round2(
    passThroughGross +
      extraAccounting.passThroughGross +
      extraAccounting.refundableDepositGross,
  ),

  totalManagementGross: round2(
    commissionGross + extraAccounting.managementGross,
  ),

  totalManagementNet: round2(
    commissionSplit.net + extraAccounting.managementNet,
  ),

  totalManagementVat: round2(
    commissionSplit.vat + extraAccounting.managementVat,
  ),

};

};

const applyDepositInvoiceSplit = (split, row) => {
  const depositGross = Number(row?.depositInvoice?.gross || 0);
  const storedNet = Number(row?.depositInvoice?.net || 0);
  const storedVat = Number(row?.depositInvoice?.vat || 0);
  const calculated = vatFromGross(depositGross, Number(split?.vatRate || 0));
  const hasStoredTaxSplit = storedNet > 0 || storedVat > 0;
  const depositNet = hasStoredTaxSplit ? storedNet : calculated.net;
  const depositVat = hasStoredTaxSplit ? storedVat : calculated.vat;
  Object.assign(split, {
    gross: depositGross,
    amountDue: depositGross,
    storedGross: depositGross,
    depositPaid: 0,
    passThroughGross: 0,
    commissionGross: depositGross,
    commissionNet: depositNet,
    commissionVat: depositVat,
    totalSupplierGross: 0,
    totalManagementGross: depositGross,
    totalManagementNet: depositNet,
    totalManagementVat: depositVat,
  });
  return split;
};

export const makeInvoicePdfBuffer = (row, split, invoiceCompany) =>
  new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margin: 0,
      bufferPages: true,
    });
    const chunks = [];

    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const pageWidth = doc.page.width;
    const pageHeight = doc.page.height;
    const navy = "#071827";
    const card = "#ffffff";
    const text = "#1f2937";
    const muted = "#6b7280";
    const line = "#d1d5db";
    const accent = invoiceCompany?.accent || "#43d8e8";

    const documentType = String(row?.documentType || "invoice").toLowerCase();
    const invoiceType = String(row?.invoiceType || "main").toLowerCase();
    const isExtrasInvoice = invoiceType === "extras";
    const isDepositInvoice = invoiceType === "deposit";
    const currency = String(
      invoiceType === "deposit"
        ? row?.depositInvoice?.currency || row?.accounting?.currency || "GBP"
        : row?.accounting?.currency || row?.depositInvoice?.currency || "GBP",
    ).toUpperCase();
    const formatMoney = (value) => {
      const formatted = new Intl.NumberFormat("en-GB", {
        style: "currency",
        currency,
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }).format(Number(value || 0));
      return currency === "EUR"
        ? `EUR ${Number(value || 0).toLocaleString("en-GB", {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          })}`
        : formatted;
    };
    const isReceipt = documentType === "receipt";
    const chargesVat = Number(split?.vatRate || 0) > 0;
    const baseInvoiceRef = row.bookingRef || row.bookingId || String(row._id);
    const invoiceRef = isExtrasInvoice
      ? `${baseInvoiceRef}-EXTRAS`
      : isDepositInvoice
        ? `${baseInvoiceRef}-DEPOSIT`
        : baseInvoiceRef;
    const mainClientName = firstNonEmpty(
      row.bookerName,
      row.clientName,
      row.booker,
      row.clientFirstNames,
      "Client",
    );
    const clientName = isExtrasInvoice
      ? firstNonEmpty(row.extrasBillingName, mainClientName)
      : mainClientName;
    const eventDate = firstNonEmpty(row.eventDateISO, row.eventDate, row.date);
    const eventDateFormatted = formatInvoiceDate(eventDate);
    const dueDate = isDepositInvoice
      ? firstNonEmpty(row?.depositInvoice?.dueDateISO, row?.invoiceDueDateISO)
      : getSafeInvoiceDueDate(row, eventDate);
    const paymentReference = row.bookingRef || row.bookingId || String(row._id);
    const actDisplayName = firstNonEmpty(
      row.actName,
      row.actTscName,
      row.tscName,
    );
    const mainClientAddress = firstNonEmpty(
      row.clientAddress,
      row.billingAddress,
      row.userAddress?.billingAddress,
      row.userAddress?.address1 &&
        [
          row.userAddress?.address1,
          row.userAddress?.address2,
          row.userAddress?.city,
          row.userAddress?.county,
          row.userAddress?.postcode,
        ]
          .filter(Boolean)
          .join(", "),
    );
    const clientAddress = isExtrasInvoice
      ? firstNonEmpty(row.extrasBillingAddress, mainClientAddress)
      : mainClientAddress;
    const clientEmail = isExtrasInvoice
      ? firstNonEmpty(row.extrasBillingEmail, getPrimaryEmail(row))
      : getPrimaryEmail(row);

    // Dark navy full-page background.
    doc.rect(0, 0, pageWidth, pageHeight).fill(navy);

    // Top banner.
    doc.rect(0, 0, pageWidth, 132).fill(navy);
    const logoPath = getInvoiceLogoPath(invoiceCompany);
    if (logoPath && fs.existsSync(logoPath)) {
      doc.image(logoPath, 50, 28, { fit: [240, 72] });
    } else {
      doc
        .fillColor(accent)
        .font("Helvetica-Bold")
        .fontSize(32)
        .text(
          invoiceCompany?.brand === "BMM" ? "BAMBOO" : "THE SUPREME",
          50,
          36,
        );
      doc
        .font("Helvetica")
        .fontSize(11)
        .text(
          invoiceCompany?.brand === "BMM" ? "MUSIC MANAGEMENT" : "COLLECTIVE",
          52,
          76,
          {
            characterSpacing: 4,
          },
        );
    }

    doc
      .strokeColor(accent)
      .lineWidth(1.5)
      .moveTo(50, 108)
      .lineTo(pageWidth - 50, 108)
      .stroke();

    doc
      .fillColor("#ffffff")
      .font("Helvetica-Bold")
      .fontSize(isDepositInvoice ? 20 : 26)
      .text(
        isReceipt
          ? isDepositInvoice
            ? "DEPOSIT RECEIPT"
            : "RECEIPT"
          : isDepositInvoice
            ? "DEPOSIT INVOICE"
            : "INVOICE",
        pageWidth - 250,
        42,
        {
          width: 200,
          align: "right",
        },
      );

    // Main white invoice card.
    const cardX = 42;
    const cardY = 150;
    const cardW = pageWidth - 84;
    const cardH = pageHeight - 205;
    doc.roundedRect(cardX, cardY, cardW, cardH, 12).fill(card);

    // Company and invoice details.
    doc.fillColor(text).font("Helvetica-Bold").fontSize(12);
    doc.text("From", cardX + 26, cardY + 26);
    doc.font("Helvetica").fontSize(10).fillColor(text);
    doc.text(invoiceCompany.name, cardX + 26, cardY + 46);
    doc.text(invoiceCompany.address, cardX + 26, cardY + 61);
    doc.text(
      [invoiceCompany.phone, invoiceCompany.email].filter(Boolean).join(" | "),
      cardX + 26,
      cardY + 76,
    );
    if (invoiceCompany.companyNumber) {
      doc.text(
        `Company number: ${invoiceCompany.companyNumber}`,
        cardX + 26,
        cardY + 91,
      );
    }
    if (invoiceCompany.vatNumber) {
      doc.text(
        `VAT registration number: ${invoiceCompany.vatNumber}`,
        cardX + 26,
        cardY + 106,
      );
    }

    doc.fillColor(text).font("Helvetica-Bold").fontSize(12);
    doc.text(
      isReceipt ? "Receipt details" : "Invoice details",
      cardX + cardW - 210,
      cardY + 26,
      {
        width: 170,
        align: "right",
      },
    );
    const referenceText = `${isReceipt ? "Receipt" : "Invoice"} ref: ${invoiceRef}`;
    let referenceFontSize = isDepositInvoice ? 8 : 10;
    doc.font("Helvetica").fontSize(referenceFontSize).fillColor(text);
    while (doc.widthOfString(referenceText) > 190 && referenceFontSize > 7) {
      referenceFontSize -= 0.5;
      doc.fontSize(referenceFontSize);
    }
    const referenceHeight = doc.heightOfString(referenceText, { width: 190 });
    const issueDateY = cardY + 46 + Math.max(15, referenceHeight + 4);
    doc.text(
      referenceText,
      cardX + cardW - 230,
      cardY + 46,
      {
        width: 190,
        align: "right",
      },
    );
    doc.fontSize(10);
    doc.text(
      `Issue date: ${formatInvoiceDate(
        row?.invoiceDateISO ||
          row?.bookingDateISO ||
          row?.invoiceDate ||
          row?.bookingDate ||
          new Date(),
      )}`,
      cardX + cardW - 230,
      issueDateY,
      {
        width: 190,
        align: "right",
      },
    );
    doc.text(
      isReceipt
        ? `Payment date: ${formatInvoiceDate(
            isExtrasInvoice
  ? row?.payments?.extrasPaidAt ||
    row?.extrasPaidAt ||
    row?.payments?.paidAt ||
    new Date()
  : row?.payments?.paidAt ||
    row?.paidAt ||
    row?.payments?.invoicePaidAt ||
    row?.payments?.balancePaymentReceivedAt ||
    new Date(),
          )}`
        : `Due date: ${formatInvoiceDate(dueDate) || "TBC"}`,
      cardX + cardW - 230,
      issueDateY + 15,
      {
        width: 190,
        align: "right",
      },
    );

    // Client/event block.
    const detailY = cardY + 145;
    doc
      .strokeColor(line)
      .lineWidth(1)
      .moveTo(cardX + 26, detailY - 18)
      .lineTo(cardX + cardW - 26, detailY - 18)
      .stroke();

    doc
      .fillColor(text)
      .font("Helvetica-Bold")
      .fontSize(12)
      .text("Bill to", cardX + 26, detailY);
    doc.font("Helvetica").fontSize(10).fillColor(text);
    doc.text(clientName, cardX + 26, detailY + 20);
    doc.text(clientEmail, cardX + 26, detailY + 35);
    if (clientAddress) {
      doc.text(clientAddress, cardX + 26, detailY + 50, { width: 230 });
    }

    doc
      .fillColor(text)
      .font("Helvetica-Bold")
      .fontSize(12)
      .text("Event", cardX + 300, detailY);
    doc.font("Helvetica").fontSize(10).fillColor(text);
    doc.text(`Date: ${eventDateFormatted}`, cardX + 300, detailY + 20);
    const eventColumnX = cardX + 300;
    const eventColumnWidth = 190; // was 220

    doc.text(`Act: ${actDisplayName || "TBC"}`, eventColumnX, detailY + 35, {
      width: eventColumnWidth,
    });

    if (row.lineupSelected) {
      doc.text(`Lineup: ${row.lineupSelected}`, eventColumnX, detailY + 50, {
        width: eventColumnWidth,
        lineGap: 1,
      });
    }

       // Invoice table.
    const tableX = cardX + 26;
    const tableY = detailY + 95;
    const tableW = cardW - 52;

    // Extras show the single-item fee before quantity and the accounting split.
    // Main invoices retain their existing five-column layout.
    const unitW = isExtrasInvoice ? 62 : 0;
    const totalOnly = !isExtrasInvoice && !isDepositInvoice && split.totalOnly;
    const splitW = totalOnly ? 0 : isExtrasInvoice ? 64 : 72;
    const qtyW = isExtrasInvoice ? 34 : 38;
    const amountW = isExtrasInvoice ? 72 : 78;
    const descW = tableW - unitW - qtyW - amountW - splitW - splitW;

    doc.roundedRect(tableX, tableY, tableW, 28, 4).fill(navy);
    doc.fillColor("#ffffff").font("Helvetica-Bold").fontSize(9);

    doc.text("Description", tableX + 10, tableY + 9, {
      width: descW - 14,
    });

    if (isExtrasInvoice) {
      doc.text("Single fee", tableX + descW + 4, tableY + 9, {
        width: unitW - 8,
        align: "right",
      });
    }

    const supplierX = isExtrasInvoice
      ? tableX + descW + unitW + qtyW
      : tableX + descW;
    const managementX = supplierX + splitW;
    const qtyX = isExtrasInvoice
      ? tableX + descW + unitW
      : managementX + splitW;
    const amountX = isExtrasInvoice
      ? managementX + splitW
      : qtyX + qtyW;

    doc.text("Qty", qtyX + 4, tableY + 9, {
      width: qtyW - 8,
      align: "right",
    });

    if (!totalOnly) {
      doc.text("Supplier fee", supplierX + 4, tableY + 9, {
        width: splitW - 8,
        align: "right",
      });

      doc.text(
        "Mgmt fee",
        managementX + 4,
        tableY + 9,
        {
          width: splitW - 8,
          align: "right",
        },
      );
    }

    doc.text(
      "Amount",
      amountX + 4,
      tableY + 9,
      {
        width: amountW - 8,
        align: "right",
      },
    );

    const {
      invoiceExtras,
      manualAdjustmentAmount,
      manualAdjustmentLabel,
    } = getInvoiceExtrasAndAdjustment(row);

    let rows = [];

    if (isExtrasInvoice) {
      rows = invoiceExtras
        .map((extra) => {
          const description = String(
            extra?.name || extra?.key || "Extra",
          ).trim();

          const qty = String(Number(extra?.quantity || 1) || 1);

          const quotedGross = round2(
            Number(extra?.price || 0) *
              (Number(extra?.quantity || 1) || 1),
          );

          if (!description || quotedGross === 0) return null;

          const explicitPassThrough = round2(
            Number(extra?.passThroughGross || 0),
          );

          const explicitManagement = round2(
            Number(extra?.managementGross || 0),
          );

          const refundableDeposit = isRefundableDepositExtra(extra);

          const hasExplicitSplit =
            explicitPassThrough > 0 || explicitManagement > 0;

          let passThroughAmount = hasExplicitSplit
            ? explicitPassThrough
            : quotedGross;

          const managementAmount = hasExplicitSplit
            ? explicitManagement
            : 0;

          const splitTotal = round2(
            passThroughAmount + managementAmount,
          );

          // Any amount not explicitly allocated is treated as pass-through.
          if (splitTotal < quotedGross) {
            passThroughAmount = round2(
              passThroughAmount + quotedGross - splitTotal,
            );
          }

          return {
            description,
            unitAmount: round2(Number(extra?.price || 0)),
            qty,
            supplierAmount: passThroughAmount,
            managementAmount,
            amount: quotedGross,
            refundableDeposit,
            paidAmount: Math.min(Math.max(0, Number(extra.paidAmount || 0)), quotedGross),
            paidAt: extra.paidAt,
          };
        })
        .filter(Boolean);
    } else if (totalOnly) {
      rows.push({ description: "Band performance and contracted extras", qty: "1", amount: split.gross });
    } else {
      // Main booking displayed as one row split between supplier and management.
      rows.push({
        description: isDepositInvoice
          ? `Booking deposit${row?.actName ? ` — ${row.actName}` : ""}`
          : split.balanceOnly ? "Outstanding balance for band performance" : "Band performance and music management",
        qty: "1",
        supplierAmount: round2(split.passThroughGross),
        managementAmount: round2(split.commissionGross),
        amount: round2(
          Number(split.passThroughGross || 0) +
            Number(split.commissionGross || 0),
        ),
      });

      // Extras included on the main invoice use the same accounting split
      // as they do on the dedicated extras invoice.
      invoiceExtras.forEach((extra) => {
        const description = String(
          extra?.name || extra?.key || "Extra",
        ).trim();

        const qty = String(Number(extra?.quantity || 1) || 1);

        const quotedGross = round2(
          Number(extra?.price || 0) *
            (Number(extra?.quantity || 1) || 1),
        );

        if (!description || quotedGross === 0) return;

        const explicitPassThrough = round2(
          Number(extra?.passThroughGross || 0),
        );

        const explicitManagement = round2(
          Number(extra?.managementGross || 0),
        );

        const hasExplicitSplit =
          explicitPassThrough > 0 || explicitManagement > 0;

        const refundableDeposit = isRefundableDepositExtra(extra);

        let supplierAmount = hasExplicitSplit
          ? explicitPassThrough
          : quotedGross;

        const managementAmount = hasExplicitSplit
          ? explicitManagement
          : 0;

        const allocatedTotal = round2(
          supplierAmount + managementAmount,
        );

        // Keep the displayed columns equal to the full quoted amount.
        // Any unallocated remainder is treated as supplier/pass-through.
        if (allocatedTotal < quotedGross) {
          supplierAmount = round2(
            supplierAmount + quotedGross - allocatedTotal,
          );
        }

        rows.push({
          description,
          qty,
          supplierAmount,
          managementAmount,
          amount: quotedGross,
          refundableDeposit,
        });
      });

      if (manualAdjustmentAmount !== 0) {
        rows.push({
          description:
            manualAdjustmentLabel || "Manual adjustment",
          qty: "1",
          supplierAmount: manualAdjustmentAmount,
          managementAmount: 0,
          amount: manualAdjustmentAmount,
        });
      }
    }

    let y = tableY + 28;

    rows.forEach((item, index) => {
      const paymentNote = !isReceipt && Number(item.paidAmount || 0) > 0
        ? `Paid ${formatMoney(item.paidAmount)}${item.paidAt ? ` on ${formatInvoiceDate(item.paidAt)}` : ''}` : '';
      const description = `${item.description}${paymentNote ? `\n${paymentNote}` : ''}`;
      doc.font("Helvetica-Bold").fontSize(8.5);
      const rowH = Math.max(30, doc.heightOfString(description, { width: descW - 14 }) + 18);

      doc
        .rect(tableX, y, tableW, rowH)
        .fill(index % 2 === 0 ? "#f9fafb" : "#ffffff");

      doc
        .fillColor(text)
        .font("Helvetica-Bold")
        .fontSize(8.5);

      doc.text(description, tableX + 10, y + 9, {
        width: descW - 14,
      });

      doc
        .font("Helvetica")
        .fontSize(8)
        .fillColor(item.refundableDeposit ? muted : text);

      if (isExtrasInvoice) {
        doc.text(formatMoney(item.unitAmount), tableX + descW + 4, y + 9, {
          width: unitW - 8,
          align: "right",
        });
      }

      doc.fillColor(text).font("Helvetica-Bold").fontSize(8.5);

      doc.text(item.qty, qtyX + 4, y + 9, {
        width: qtyW - 8,
        align: "right",
      });

      doc.font("Helvetica").fontSize(8);

      if (!totalOnly) {
        doc.text(
          item.refundableDeposit
            ? `${formatMoney(item.supplierAmount)} refundable`
            : Number(item.supplierAmount || 0) !== 0
              ? formatMoney(item.supplierAmount)
              : "—",
          supplierX + 4,
          y + 9,
          {
            width: splitW - 8,
            align: "right",
          },
        );

        doc.fillColor(text);

        doc.text(
          Number(item.managementAmount || 0) !== 0
            ? formatMoney(item.managementAmount)
            : "—",
          managementX + 4,
          y + 9,
          {
            width: splitW - 8,
            align: "right",
          },
        );
      }
      doc.font("Helvetica-Bold").fontSize(8.5);

      doc.text(
        formatMoney(item.amount),
        amountX + 4,
        y + 9,
        {
          width: amountW - 8,
          align: "right",
        },
      );

      doc
        .strokeColor(line)
        .moveTo(tableX, y + rowH)
        .lineTo(tableX + tableW, y + rowH)
        .stroke();

      y += rowH;
    });

    // Totals.
    const totalsX = cardX + cardW - 245;
    const totalsY = y + 24;
    doc.fillColor(text).font("Helvetica").fontSize(10);

    let totalsLineY = totalsY;
    let totalLabelY = totalsY + 12;

    if (isExtrasInvoice) {
      let offsetY = totalsY;

      if (Number(split.passThroughGross || 0) !== 0) {
        doc.text("Supplier fees", totalsX, offsetY, { width: 125 });
        doc.text(formatMoney(split.passThroughGross), totalsX + 125, offsetY, {
          width: 90,
          align: "right",
        });
        offsetY += 18;
      }

      if (Number(split.managementGross || 0) !== 0) {
        doc.text(
          chargesVat ? "Management fee VAT-inc" : "Management fee",
          totalsX,
          offsetY,
          { width: 125 },
        );
        doc.text(formatMoney(split.managementGross), totalsX + 125, offsetY, {
          width: 90,
          align: "right",
        });
        offsetY += 18;
        if (chargesVat) {
          doc.text("VAT on management fee", totalsX, offsetY, { width: 125 });
          doc.text(formatMoney(split.managementVat), totalsX + 125, offsetY, {
            width: 90,
            align: "right",
          });
          offsetY += 18;
        }
      }

      if (Number(split.refundableDepositGross || 0) > 0) {
        doc.text("Refundable deposits", totalsX, offsetY, { width: 125 });
        doc.text(formatMoney(split.refundableDepositGross), totalsX + 125, offsetY, { width: 90, align: "right" });
        offsetY += 18;
      }
      if (!isReceipt && Number(split.paidAmount || 0) > 0) {
        doc.text("Invoice total", totalsX, offsetY, { width: 125 });
        doc.text(formatMoney(split.gross), totalsX + 125, offsetY, { width: 90, align: "right" });
        offsetY += 18;
        for (const payment of split.payments || []) {
          const label = `Paid: ${payment.description}${payment.paidAt ? ` (${formatInvoiceDate(payment.paidAt)})` : ''}`;
          doc.fontSize(9);
          const height = Math.max(18, doc.heightOfString(label, { width: 125 }) + 5);
          doc.text(label, totalsX, offsetY, { width: 125 });
          doc.text(`-${formatMoney(payment.amount)}`, totalsX + 125, offsetY, { width: 90, align: "right" });
          offsetY += height;
          doc.fontSize(10);
        }
      }

      totalsLineY = offsetY + 4;
      totalLabelY = offsetY + 16;
   } else {
  let offsetY = totalsY;

  if (totalOnly) {
    doc.text("Booking total", totalsX, offsetY, { width: 125 });
    doc.text(formatMoney(split.gross), totalsX + 125, offsetY, { width: 90, align: "right" });
    offsetY += 18;
  } else {
  doc.text("Supplier / pass-through fees", totalsX, offsetY, {
    width: 125,
  });
  doc.text(
    formatMoney(
      split.totalSupplierGross ?? split.passThroughGross,
    ),
    totalsX + 125,
    offsetY,
    {
      width: 90,
      align: "right",
    },
  );
  offsetY += 18;

  doc.text(
    chargesVat ? "Management fees VAT-inc" : "Management fees",
    totalsX,
    offsetY,
    { width: 125 },
  );
  doc.text(
    formatMoney(
      split.totalManagementGross ?? split.commissionGross,
    ),
    totalsX + 125,
    offsetY,
    {
      width: 90,
      align: "right",
    },
  );
  offsetY += 18;

  if (chargesVat) {
    doc.text("VAT within management fees", totalsX, offsetY, {
      width: 125,
    });
    doc.text(
      formatMoney(split.totalManagementVat ?? split.commissionVat),
      totalsX + 125,
      offsetY,
      { width: 90, align: "right" },
    );
    // The VAT label wraps to two lines in the totals column.
    offsetY += 28;
  }

  if (Number(split.manualAdjustmentAmount || 0) !== 0) {
    doc.text("Manual adjustment", totalsX, offsetY, {
      width: 125,
    });
    doc.text(
      formatMoney(split.manualAdjustmentAmount),
      totalsX + 125,
      offsetY,
      {
        width: 90,
        align: "right",
      },
    );
    offsetY += 18;
  }

  }

  if (Number(split.agentCredit || 0) > 0) {
    doc.text("Agent-held credit", totalsX, offsetY, { width: 125 });
    doc.text(`-${formatMoney(split.agentCredit)}`, totalsX + 125, offsetY, { width: 90, align: "right" });
    offsetY += 18;
  }

  if (Number(split.depositPaid || 0) > 0) {
    doc.text(
      isReceipt ? "Deposit previously paid" : "Deposit already paid",
      totalsX,
      offsetY,
      { width: 125 },
    );
    doc.text(
      `-${formatMoney(split.depositPaid)}`,
      totalsX + 125,
      offsetY,
      {
        width: 90,
        align: "right",
      },
    );
    offsetY += 18;
  }

  totalsLineY = offsetY + 4;
  totalLabelY = offsetY + 16;
}

    doc
      .strokeColor(accent)
      .lineWidth(1.5)
      .moveTo(totalsX, totalsLineY)
      .lineTo(totalsX + 215, totalsLineY)
      .stroke();
    doc.fillColor(text).font("Helvetica-Bold").fontSize(13);
    doc.text(isReceipt ? "Total paid" : "Total due", totalsX, totalLabelY, {
      width: 125,
    });
    doc.text(
      formatMoney(
        isExtrasInvoice && isReceipt ? split.gross : split.amountDue ?? split.gross,
      ),
      totalsX + 125,
      totalLabelY,
      {
      width: 90,
      align: "right",
      },
    );

    // Payment details and VAT note.
    const paymentY = cardY + cardH - 112;
    const vatNoteY = Math.max(paymentY, totalLabelY + 32);

    doc
      .fillColor(text)
      .font("Helvetica-Bold")
      .fontSize(10)
      .text(
        isReceipt ? "Payment received" : "Bank transfer details",
        cardX + 26,
        paymentY,
      );

    doc.fillColor(text).font("Helvetica").fontSize(9);
    if (isReceipt) {
      doc.text(`Received from: ${clientName}`, cardX + 26, paymentY + 16);
      doc.text(
        `Payment reference: ${paymentReference}`,
        cardX + 26,
        paymentY + 30,
      );
      doc.text(
        `Payment received: ${formatInvoiceDate(
          isExtrasInvoice
            ? row?.payments?.extrasPaidAt ||
                row?.extrasPaidAt ||
                row?.payments?.paidAt ||
                new Date()
            : row?.payments?.paidAt ||
                row?.paidAt ||
                row?.payments?.invoicePaidAt ||
                row?.payments?.balancePaymentReceivedAt ||
                new Date(),
        )}`,
        cardX + 26,
        paymentY + 44,
      );
      doc.text(
        `Amount received: ${formatMoney(
          isExtrasInvoice ? split.gross : split.amountDue ?? split.gross,
        )}`,
        cardX + 26,
        paymentY + 58,
      );
    } else {
      const customBank = row?.paymentInstructions || {};
      const bankDetails = Object.keys(customBank).length
        ? customBank
        : invoiceCompany.bank || {};
      const bankLines = [
        `Account holder: ${bankDetails.accountName || invoiceCompany.name}`,
        ...(bankDetails.bankName ? [`Bank: ${bankDetails.bankName}`] : []),
        ...(bankDetails.sortCode || bankDetails.accountNumber
          ? [`Sort code: ${bankDetails.sortCode || ""} | Account: ${bankDetails.accountNumber || ""}`] : []),
        ...(bankDetails.iban ? [`IBAN: ${bankDetails.iban}`] : []),
        ...(bankDetails.swiftBic ? [`SWIFT/BIC: ${bankDetails.swiftBic}`] : []),
        `Payment reference: ${bankDetails.paymentReference || paymentReference}`,
      ];
      doc.fontSize(8.5);
      bankLines.forEach((line, index) => doc.text(line, cardX + 26, paymentY + 16 + index * 12, { width: 290 }));
    }

    doc
      .fillColor(muted)
      .font("Helvetica")
      .fontSize(8)
      .text(
        !chargesVat
          ? isReceipt
            ? "Thank you, payment has been received."
            : "Please use the payment reference above so we can match your payment quickly."
          : isReceipt
          ? isExtrasInvoice
            ? "Thank you, payment has been received. This receipt relates to additional services and/or equipment hire for the event."
            : "Thank you, payment has been received. VAT is charged only on the music management element. The band fee is shown separately as a pass-through artist fee."
          : isExtrasInvoice
            ? `Please use the payment reference above so we can match your payment quickly. VAT is charged only on the management fee element. Supplier fees${Number(split.refundableDepositGross || 0) > 0 ? ' and refundable deposits are' : ' are'} shown separately in the table.`
            : "Please use the payment reference above so we can match your payment quickly. VAT is charged only on the music management element. The band fee is shown separately as a pass-through artist fee.",
        cardX + 270,
        vatNoteY,
        { width: cardW - 296 },
      );

    doc
      .fillColor("#ffffff")
      .font("Helvetica")
      .fontSize(8)
      .text(
        `${invoiceCompany.name} • ${invoiceCompany.email}`,
        50,
        pageHeight - 34,
        {
          width: pageWidth - 100,
          align: "center",
        },
      );

    doc.end();
  });

export const createBoardInvoice = async (req, res) => {
  try {
    const {
      bookingId,
      invoiceCompany: invoiceCompanyFromRequest,
      documentType = "invoice",
      invoiceType = "main",
      includePaymentLink = false,
      includeExtras,
      paymentDate,
      sendReceipt = false,
    } = req.body;

    const documentStamp = `${Date.now()}`;
    const documentTypeNorm = String(documentType || "invoice").toLowerCase();
    const invoiceTypeNorm = String(invoiceType || "main").toLowerCase();
    const isExtrasInvoice = invoiceTypeNorm === "extras";
    const isDepositInvoice = invoiceTypeNorm === "deposit";
    const isReceipt = documentTypeNorm === "receipt";
    const now = new Date();
    const requestedPaidAt = paymentDate
      ? new Date(`${String(paymentDate).slice(0, 10)}T12:00:00.000Z`)
      : now;

    if (isReceipt && Number.isNaN(requestedPaidAt.getTime())) {
      return res.status(400).json({ success: false, message: "A valid payment date is required." });
    }

    if (!bookingId) {
      return res.status(400).json({
        success: false,
        message: "bookingId is required",
      });
    }

    const row = await findBookingBoardItem(bookingId);

    if (!row) {
      return res.status(404).json({
        success: false,
        message: "Booking board row not found",
      });
    }

    if (isOriginalBookingExternallyCollected(row) && !isExtrasInvoice) {
      return res.status(409).json({ success: false, message: `The original booking payment is arranged through ${originalBookingPaymentProvider(row)}. Use an extras invoice for direct client charges.` });
    }
    if (isDepositInvoice && Number(row?.depositInvoice?.gross || 0) <= 0) {
      return res.status(400).json({
        success: false,
        message:
          "No deposit amount is recorded for this booking. Update the deposit before generating its invoice.",
      });
    }

    // Historical imports use the booking date as the original invoice issue
    // date. Only fall back to the current date when no usable date exists.
    const invoiceDateISO =
      (isDepositInvoice && row?.depositInvoice?.issueDateISO
        ? String(row.depositInvoice.issueDateISO).slice(0, 10)
        : "") ||
      getBookingDateForVat(row)?.toISOString().slice(0, 10) ||
      now.toISOString().slice(0, 10);

 if (isReceipt) {
  const isPaid = isExtrasInvoice
    ? Boolean(
        row?.extrasPaid ||
          row?.extrasStatus === "paid" ||
          row?.payments?.extrasPaymentReceived ||
          row?.payments?.extrasInvoicePaid,
      )
    : isDepositInvoice
      ? String(row?.depositInvoice?.status || "").toLowerCase() === "paid"
    : Boolean(
        row?.payments?.balancePaymentReceived ||
          row?.payments?.invoicePaid ||
          row?.balancePaid ||
          row?.balanceStatus === "paid",
      );

  if (!isPaid) {
    return res.status(400).json({
      success: false,
      message: isExtrasInvoice
        ? "Extras invoice must be marked as paid before generating an extras receipt."
        : "Invoice must be marked as paid before generating a receipt.",
    });
  }
}

    const eventDate = firstNonEmpty(row.eventDateISO, row.eventDate, row.date);
    const finalDueDate =
      (isDepositInvoice && row?.depositInvoice?.dueDateISO
        ? String(row.depositInvoice.dueDateISO).slice(0, 10)
        : "") || getSafeInvoiceDueDate(row, eventDate);

    const rowForInvoice = {
      ...row,
      mainInvoiceIncludesExtras:
        invoiceTypeNorm === "main"
          ? typeof includeExtras === "boolean"
            ? includeExtras
            : row?.mainInvoiceIncludesExtras === true
          : false,
      ...(isReceipt
        ? {
            paidAt: isExtrasInvoice ? row?.paidAt : requestedPaidAt,
            extrasPaidAt: isExtrasInvoice ? requestedPaidAt : row?.extrasPaidAt,
            payments: {
              ...(row?.payments || {}),
              ...(isExtrasInvoice
                ? { extrasPaidAt: requestedPaidAt }
                : {
                    paidAt: requestedPaidAt,
                    invoicePaidAt: requestedPaidAt,
                    balancePaymentReceivedAt: requestedPaidAt,
                  }),
            },
          }
        : {}),
      documentType: documentTypeNorm,
      invoiceType: invoiceTypeNorm,
      invoiceDateISO,
      invoiceDueDateISO: finalDueDate,
      invoiceCompany:
        resolveDocumentInvoiceCompanyBrand({
          row,
          invoiceType: invoiceTypeNorm,
          requestedBrand: invoiceCompanyFromRequest,
        }),
    };

    const invoiceCompany = getInvoiceCompany(rowForInvoice);

    const split = buildBoardInvoiceSplit(rowForInvoice, invoiceCompany);
    if (isDepositInvoice) {
      applyDepositInvoiceSplit(split, rowForInvoice);
    }
    if (!isReceipt && !isExtrasInvoice && !isDepositInvoice && !row.invoicePdfUrl && !row.invoiceUrl && !split.managementFeeBasis?.eligible) {
      return res.status(409).json({success:false,code:'MUSICIAN_FEES_REQUIRED',message:'Complete the approved musician fees before generating the management-fee invoice split.'});
    }

    const actDisplayName = firstNonEmpty(
  rowForInvoice.actName,
  rowForInvoice.actTscName,
  rowForInvoice.tscName,
);

    console.log("🧾 Invoice debug:", {
      documentType: documentTypeNorm,
      invoiceType: invoiceTypeNorm,
      isExtrasInvoice,
      bookingRef: rowForInvoice.bookingRef,
      invoiceDateISO,
      finalDueDate,
      actDisplayName: firstNonEmpty(
        rowForInvoice.actName,
        rowForInvoice.actTscName,
        rowForInvoice.tscName,
      ),
      actTscName: rowForInvoice.actTscName,
      actName: rowForInvoice.actName,
      tscName: rowForInvoice.tscName,
      extrasTotal: split.extrasTotal,
      manualAdjustmentAmount: split.manualAdjustmentAmount,
      storedGross: split.storedGross,
      calculatedGross: split.gross,
    });

    const pdfBuffer = await makeInvoicePdfBuffer(
      rowForInvoice,
      split,
      invoiceCompany,
    );

    if (
      !pdfBuffer?.length ||
      !pdfBuffer.slice(0, 4).toString().includes("%PDF")
    ) {
      throw new Error("Generated invoice buffer is not a valid PDF.");
    }

    console.log("🧾 PDF buffer debug:", {
      documentType: documentTypeNorm,
      length: pdfBuffer?.length,
      firstBytes: pdfBuffer?.slice(0, 20).toString(),
      isPdf: pdfBuffer?.slice(0, 4).toString() === "%PDF",
    });

    const publicIdPrefix = isReceipt
      ? isExtrasInvoice
        ? "extras-receipt"
        : isDepositInvoice
          ? "deposit-receipt"
          : "receipt"
      : isExtrasInvoice
        ? "extras-invoice"
        : isDepositInvoice
          ? "deposit-invoice"
          : "invoice";

    const uploadResult = await new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        {
          folder: "booking-board-invoices",
          resource_type: "raw",
          public_id: `${publicIdPrefix}-${rowForInvoice.bookingRef || rowForInvoice._id}-${documentStamp}.pdf`,
          overwrite: false,
          invalidate: true,
          type: "upload",
        },
        (error, result) => {
          console.log("☁️ Cloudinary invoice/receipt upload result:", result);
          if (error) {
            console.error("❌ Cloudinary invoice/receipt upload error:", error);
            reject(error);
          } else {
            resolve(result);
          }
        },
      );

      stream.end(pdfBuffer);
    });

    const documentUrl = uploadResult.secure_url;
    const browserDocumentUrl = documentUrl;

    let cardPaymentUrl = "";
    let cardPaymentSessionId = "";

    if (includePaymentLink && !isReceipt) {
      const paymentStripe = getStripeClientForCompany(invoiceCompany);
      const origin = getOrigin(req);
      const amountPence = Math.max(
        0,
        Math.round(
          Number(
            split.amountDue ?? split.gross,
          ) * 100,
        ),
      );
      const ref = rowForInvoice.bookingRef || String(rowForInvoice._id);
      const billingEmail = isExtrasInvoice
        ? firstNonEmpty(
            rowForInvoice.extrasBillingEmail,
            getPrimaryEmail(rowForInvoice),
          )
        : getPrimaryEmail(rowForInvoice);
      const customerEmail = String(billingEmail || "")
        .split(",")
        .map((email) => email.trim())
        .find(Boolean);

      if (!amountPence) {
        throw new Error(
          "Cannot create card payment link because invoice total is zero.",
        );
      }

      const paymentSplit = isExtrasInvoice && split.paidAmount > 0 ? {
        ...split, managementGross: split.outstandingManagementGross, managementVat: split.outstandingManagementVat,
        commissionGross: split.outstandingManagementGross, commissionNet: split.outstandingManagementNet,
        commissionVat: split.outstandingManagementVat, passThroughGross: split.outstandingPassThroughGross,
        refundableDepositGross: split.outstandingRefundableDepositGross,
      } : split;
      const checkoutMetadata = {
        category: "board_invoice",
        payment_stage: "board_invoice",
        paymentStage: "board_invoice",
        invoiceType: invoiceTypeNorm,
        bookingId: ref,
        booking_ref: ref,
        boardRowId: String(rowForInvoice._id),
        bookingMongoId: String(
          rowForInvoice.sourceBookingId || rowForInvoice.bookingId || "",
        ),
        invoiceCompany: invoiceCompany.brand,
        amount_pence: String(amountPence),
        management_gross: String(Number(paymentSplit.managementGross || 0).toFixed(2)),
        management_vat: String(Number(paymentSplit.managementVat || 0).toFixed(2)),
        refundable_deposit_gross: String(
          Number(paymentSplit.refundableDepositGross || 0).toFixed(2),
        ),
        commission_gross: String(Number(paymentSplit.commissionGross || 0).toFixed(2)),
        commission_vat: String(Number(paymentSplit.commissionVat || 0).toFixed(2)),
        commission_net: String(Number(paymentSplit.commissionNet || 0).toFixed(2)),
        pass_through_gross: String(
          Number(paymentSplit.passThroughGross || 0).toFixed(2),
        ),
      };

      const session = await paymentStripe.checkout.sessions.create({
        mode: "payment",
        payment_method_types: ["card"],
        customer_email: customerEmail || undefined,
        line_items: [
          {
            price_data: {
              currency: String(
                split.currency || rowForInvoice?.accounting?.currency || "GBP",
              ).toLowerCase(),
              product_data: {
                name: `Invoice ${ref}`,
                description: `${actDisplayName || rowForInvoice.actName || "Booking"} - ${invoiceCompany.name}`,
              },
              unit_amount: amountPence,
            },
            quantity: 1,
          },
        ],
        success_url: `${origin}/admin/booking-board?invoicePaid=1&bookingRef=${encodeURIComponent(ref)}&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${origin}/admin/booking-board?invoiceCanceled=1&bookingRef=${encodeURIComponent(ref)}`,
        metadata: checkoutMetadata,
        payment_intent_data: {
          metadata: checkoutMetadata,
        },
      });

      cardPaymentUrl = session.url || "";
      cardPaymentSessionId = session.id || "";
    }

    console.log("🧾 Invoice/receipt delivery URLs:", {
      secure_url: uploadResult.secure_url,
      forced_download_url: documentUrl,
      browser_document_url: browserDocumentUrl,
      includePaymentLink,
      cardPaymentSessionId,
      hasCardPaymentUrl: Boolean(cardPaymentUrl),
      documentType: documentTypeNorm,
      invoiceType: invoiceTypeNorm,
      documentStamp,
      invoiceDateISO,
      finalDueDate,
      invoiceCompany: invoiceCompany.brand,
      vatRate: split.vatRate,
    });

    const boardSetPatch = isReceipt
      ? isExtrasInvoice
        ? {
            invoiceCompany: invoiceCompany.brand,
            extrasReceiptUrl: browserDocumentUrl,
            extrasReceiptPdfUrl: browserDocumentUrl,
            extrasReceiptCreatedAt: now,
            extrasPaid: true,
            extrasStatus: "paid",
            extrasPaidAt: requestedPaidAt,
            "payments.extrasPaymentReceived": true,
            "payments.extrasInvoicePaid": true,
            "payments.extrasReceiptPdfUrl": browserDocumentUrl,
            "payments.extrasReceiptCreatedAt": now,
            "payments.extrasPaidAt": requestedPaidAt,
            extrasAccounting: split,
          }
        : isDepositInvoice
          ? {
              invoiceCompany: invoiceCompany.brand,
              "depositInvoice.receiptUrl": browserDocumentUrl,
              "depositInvoice.receiptPdfUrl": browserDocumentUrl,
              "depositInvoice.receiptCreatedAt": now,
              "depositInvoice.paidAt": requestedPaidAt,
              "depositInvoice.status": "paid",
            }
        : {
            invoiceCompany: invoiceCompany.brand,
            receiptUrl: browserDocumentUrl,
            receiptPdfUrl: browserDocumentUrl,
            receiptCreatedAt: now,
            balancePaid: true,
            balanceStatus: "paid",
            paidAt: requestedPaidAt,
            "payments.balancePaymentReceived": true,
            "payments.invoicePaid": true,
            "payments.boardReceiptPdfUrl": browserDocumentUrl,
            "payments.receiptPdfUrl": browserDocumentUrl,
            "payments.receiptCreatedAt": now,
            "payments.paidAt": requestedPaidAt,
            "payments.invoicePaidAt": requestedPaidAt,
            "payments.balancePaymentReceivedAt": requestedPaidAt,
            accounting: split,
          }
      : isDepositInvoice
        ? {
            invoiceCompany: invoiceCompany.brand,
            "depositInvoice.issueDateISO": invoiceDateISO,
            "depositInvoice.dueDateISO": finalDueDate,
            "depositInvoice.invoiceUrl": browserDocumentUrl,
            "depositInvoice.invoicePdfUrl": browserDocumentUrl,
            "depositInvoice.invoiceCreatedAt": now,
            "depositInvoice.status": "issued",
          }
        : isExtrasInvoice
        ? {
            invoiceCompany: invoiceCompany.brand,
            extrasInvoiceDateISO: invoiceDateISO,
            extrasInvoiceDueDateISO: finalDueDate,
            extrasInvoiceUrl: browserDocumentUrl,
            extrasInvoicePdfUrl: browserDocumentUrl,
            extrasStatus: "sent",
            extrasPaid: false,
            "payments.extrasInvoicePdfUrl": browserDocumentUrl,
            "payments.extrasInvoiceCreatedAt": now,
            ...(cardPaymentUrl
              ? {
                  "payments.extrasInvoiceUrl": cardPaymentUrl,
                  "payments.extrasInvoiceId": cardPaymentSessionId,
                }
              : {}),
            extrasAccounting: split,
          }
        : {
            invoiceCompany: invoiceCompany.brand,
            mainInvoiceIncludesExtras:
              rowForInvoice.mainInvoiceIncludesExtras === true,
            invoiceDateISO,
            invoiceDueDateISO: finalDueDate,
            invoiceUrl: browserDocumentUrl,
            invoicePdfUrl: browserDocumentUrl,
            "payments.boardInvoicePdfUrl": browserDocumentUrl,
            "payments.boardInvoiceCreatedAt": now,
            ...(cardPaymentUrl
              ? {
                  "payments.balanceInvoiceUrl": cardPaymentUrl,
                  "payments.balanceInvoiceId": cardPaymentSessionId,
                }
              : {}),
            accounting: split,
          };

    const updated = await BookingBoardItem.findByIdAndUpdate(
      row._id,
      { $set: boardSetPatch },
      { new: true },
    );

    // Booking.payments can be an array in the main Booking model, so do not use
    // dotted payments.* updates here. Keep receipt/invoice document URLs at the
    // top level on Booking, and store nested payments.* fields only on BookingBoardItem.
    const bookingSetPatch = isReceipt
      ? isExtrasInvoice
        ? {
            invoiceCompany: invoiceCompany.brand,
            extrasReceiptUrl: browserDocumentUrl,
            extrasReceiptPdfUrl: browserDocumentUrl,
            extrasReceiptCreatedAt: now,
            extrasPaid: true,
            extrasStatus: "paid",
            extrasPaidAt: requestedPaidAt,
            extrasAccounting: split,
          }
        : isDepositInvoice
          ? {
              invoiceCompany: invoiceCompany.brand,
              "depositInvoice.receiptUrl": browserDocumentUrl,
              "depositInvoice.receiptPdfUrl": browserDocumentUrl,
              "depositInvoice.receiptCreatedAt": now,
              "depositInvoice.paidAt": requestedPaidAt,
              "depositInvoice.status": "paid",
            }
        : {
            invoiceCompany: invoiceCompany.brand,
            receiptUrl: browserDocumentUrl,
            receiptPdfUrl: browserDocumentUrl,
            receiptCreatedAt: now,
            balancePaid: true,
            balanceStatus: "paid",
            paidAt: requestedPaidAt,
            accounting: split,
          }
      : isDepositInvoice
        ? {
            invoiceCompany: invoiceCompany.brand,
            "depositInvoice.issueDateISO": invoiceDateISO,
            "depositInvoice.dueDateISO": finalDueDate,
            "depositInvoice.invoiceUrl": browserDocumentUrl,
            "depositInvoice.invoicePdfUrl": browserDocumentUrl,
            "depositInvoice.invoiceCreatedAt": now,
            "depositInvoice.status": "issued",
          }
        : isExtrasInvoice
        ? {
            invoiceCompany: invoiceCompany.brand,
            extrasInvoiceDateISO: invoiceDateISO,
            extrasInvoiceDueDateISO: finalDueDate,
            extrasInvoiceUrl: browserDocumentUrl,
            extrasInvoicePdfUrl: browserDocumentUrl,
            extrasStatus: "sent",
            extrasPaid: false,
            ...(cardPaymentUrl
              ? {
                  extrasPaymentLink: cardPaymentUrl,
                  extrasStripeSessionId: cardPaymentSessionId,
                }
              : {}),
            extrasAccounting: split,
          }
        : {
            invoiceCompany: invoiceCompany.brand,
            mainInvoiceIncludesExtras:
              rowForInvoice.mainInvoiceIncludesExtras === true,
            invoiceDateISO,
            invoiceDueDateISO: finalDueDate,
            invoiceUrl: browserDocumentUrl,
            invoicePdfUrl: browserDocumentUrl,
            ...(cardPaymentUrl
              ? {
                  paymentLink: cardPaymentUrl,
                  balanceInvoiceUrl: cardPaymentUrl,
                  balanceInvoiceId: cardPaymentSessionId,
                  balanceStatus: "sent",
                  balancePaid: false,
                }
              : {}),
            accounting: split,
          };

    await Booking.findOneAndUpdate(
      {
        $or: [
          { _id: row.sourceBookingId },
          { _id: row.bookingId },
          { bookingId: row.bookingRef },
          { bookingRef: row.bookingRef },
        ].filter((x) => Object.values(x)[0]),
      },
      { $set: bookingSetPatch },
    );

    let receiptEmailResult = null;
    if (isReceipt && sendReceipt) {
      const recipient = isExtrasInvoice
        ? firstNonEmpty(rowForInvoice.extrasBillingEmail, getPrimaryEmail(rowForInvoice))
        : getPrimaryEmail(rowForInvoice);
      const reference = rowForInvoice.bookingRef || String(rowForInvoice._id);
      receiptEmailResult = await sendEmail({
        to: recipient,
        subject: `Payment receipt ${reference}${isExtrasInvoice ? " - extras" : ""}`,
        text: `Hi ${firstNonEmpty(rowForInvoice.clientFirstNames, rowForInvoice.bookerName, "there")},\n\nThank you. Please find attached your payment receipt for booking ${reference}. The payment was received on ${formatInvoiceDate(requestedPaidAt)}.\n\nWarmest wishes,\nThe Supreme Collective`,
        attachments: [
          {
            filename: `receipt-${reference}${isExtrasInvoice ? "-extras" : ""}.pdf`,
            content: pdfBuffer,
            contentType: "application/pdf",
          },
        ],
      });
    }

    return res.json({
      success: true,
      documentType: documentTypeNorm,
      invoiceType: invoiceTypeNorm,
      invoiceUrl: isReceipt
        ? updated?.invoiceUrl
        : isExtrasInvoice
          ? updated?.invoiceUrl
          : browserDocumentUrl,
      invoicePdfUrl: isReceipt
        ? updated?.invoicePdfUrl
        : isExtrasInvoice
          ? updated?.invoicePdfUrl
          : browserDocumentUrl,
      receiptUrl: isReceipt
        ? isExtrasInvoice
          ? updated?.receiptUrl
          : browserDocumentUrl
        : updated?.receiptUrl,
      receiptPdfUrl: isReceipt
        ? isExtrasInvoice
          ? updated?.receiptPdfUrl
          : browserDocumentUrl
        : updated?.receiptPdfUrl,
      extrasInvoiceUrl: isReceipt
        ? updated?.extrasInvoiceUrl
        : isExtrasInvoice
          ? browserDocumentUrl
          : updated?.extrasInvoiceUrl,
      extrasInvoicePdfUrl: isReceipt
        ? updated?.extrasInvoicePdfUrl
        : isExtrasInvoice
          ? browserDocumentUrl
          : updated?.extrasInvoicePdfUrl,
      extrasReceiptUrl: isReceipt
        ? isExtrasInvoice
          ? browserDocumentUrl
          : updated?.extrasReceiptUrl
        : updated?.extrasReceiptUrl,
      extrasReceiptPdfUrl: isReceipt
        ? isExtrasInvoice
          ? browserDocumentUrl
          : updated?.extrasReceiptPdfUrl
        : updated?.extrasReceiptPdfUrl,
      previewUrl: isReceipt
        ? `/api/invoices/board-receipt/${row._id}${invoiceTypeNorm !== "main" ? `?invoiceType=${invoiceTypeNorm}` : ""}`
        : `/api/invoices/board-invoice/${row._id}${
            invoiceTypeNorm !== "main"
              ? `?invoiceType=${invoiceTypeNorm}`
              : rowForInvoice.mainInvoiceIncludesExtras === true
                ? "?includeExtras=1"
                : ""
          }`,
      invoiceCompany: invoiceCompany.brand,
      invoiceDateISO,
      invoiceDueDateISO: finalDueDate,
      paymentUrl: cardPaymentUrl,
      cardPaymentUrl,
      cardPaymentSessionId,
      receiptEmailResult,
      row: updated,
    });
  } catch (error) {
    console.error("createBoardInvoice error:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "Could not create invoice",
    });
  }
};

export const serveBoardReceiptPdf = async (req, res) => {
  try {
    const row = await findBookingBoardItem(req.params.id);

    if (!row) return res.status(404).send("Receipt not found");

    const invoiceTypeNorm = String(req.query?.invoiceType || "main").toLowerCase();
    if (isOriginalBookingExternallyCollected(row) && invoiceTypeNorm !== "extras") {
      return res.status(409).send(`The original booking payment is arranged through ${originalBookingPaymentProvider(row)}. Use the extras invoice.`);
    }

    let rowForInvoice = {
      ...row,
      documentType: "receipt",
      invoiceType: invoiceTypeNorm,
      mainInvoiceIncludesExtras:
        invoiceTypeNorm === "main" && row?.mainInvoiceIncludesExtras === true,
      invoiceCompany:
        resolveDocumentInvoiceCompanyBrand({
          row,
          invoiceType: invoiceTypeNorm,
        }),
    };

    if (invoiceTypeNorm === 'extras') {
      rowForInvoice = partialExtrasReceiptRow(rowForInvoice, getInvoiceExtrasAndAdjustment(rowForInvoice).invoiceExtras);
      if (!rowForInvoice) return res.status(409).send('No extras payment is recorded for this receipt.');
    }
    const invoiceCompany = getInvoiceCompany(rowForInvoice);
    const split = buildBoardInvoiceSplit(rowForInvoice, invoiceCompany);
    if (invoiceTypeNorm === "deposit") {
      applyDepositInvoiceSplit(split, rowForInvoice);
    }

    const pdfBuffer = await makeInvoicePdfBuffer(
      rowForInvoice,
      split,
      invoiceCompany,
    );

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `inline; filename="receipt-${row.bookingRef || row._id}.pdf"`,
    );

    return res.send(pdfBuffer);
  } catch (error) {
    console.error("serveBoardReceiptPdf error:", error);
    return res.status(500).send("Could not load receipt");
  }
};

export const serveBoardInvoicePdf = async (req, res) => {
  try {
    const row = await findBookingBoardItem(req.params.id);

    if (!row) return res.status(404).send("Invoice not found");

    const invoiceTypeNorm = String(req.query?.invoiceType || "main").toLowerCase();
    const sharedInvoice = externalClientLink(row, 'invoice');
    if (invoiceTypeNorm === 'main' && sharedInvoice) return res.redirect(302, sharedInvoice);
    if (isOriginalBookingExternallyCollected(row) && invoiceTypeNorm !== "extras") {
      return res.status(409).send(`The original booking payment is arranged through ${originalBookingPaymentProvider(row)}. Use the extras invoice.`);
    }

    const eventDate = firstNonEmpty(row.eventDateISO, row.eventDate, row.date);
    const finalDueDate =
      (invoiceTypeNorm === "deposit" && row?.depositInvoice?.dueDateISO
        ? String(row.depositInvoice.dueDateISO).slice(0, 10)
        : "") || getSafeInvoiceDueDate(row, eventDate);

    const rowForInvoice = {
      ...row,
      documentType: "invoice",
      invoiceType: invoiceTypeNorm,
      mainInvoiceIncludesExtras:
        invoiceTypeNorm === "main" &&
        (String(req.query?.includeExtras || "") === "1" ||
          (req.query?.includeExtras == null &&
            row?.mainInvoiceIncludesExtras === true)),
      invoiceDueDateISO: finalDueDate,
      invoiceCompany:
        resolveDocumentInvoiceCompanyBrand({
          row,
          invoiceType: invoiceTypeNorm,
        }),
    };

    const invoiceCompany = getInvoiceCompany(rowForInvoice);

    const split = buildBoardInvoiceSplit(rowForInvoice, invoiceCompany);
    if (invoiceTypeNorm === "deposit") {
      applyDepositInvoiceSplit(split, rowForInvoice);
    }

    const pdfBuffer = await makeInvoicePdfBuffer(
      rowForInvoice,
      split,
      invoiceCompany,
    );

    if (!pdfBuffer?.length || pdfBuffer.slice(0, 4).toString() !== "%PDF") {
      throw new Error("Generated invoice buffer is not a valid PDF.");
    }

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `inline; filename="invoice-${row.bookingRef || row._id}.pdf"`,
    );
    res.setHeader("Cache-Control", "no-store");

    return res.send(pdfBuffer);
  } catch (error) {
    console.error("serveBoardInvoicePdf error:", error);
    return res.status(500).send("Could not load invoice");
  }
};
