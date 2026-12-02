import { reserveVenueInvitation } from '../services/venueInvitationDelivery.js';
import express from "express";
import Venue from "../models/venueModel.js";
import VenueClaim from "../models/venueClaimModel.js";
import Booking from "../models/bookingModel.js";
import authUser from "../middleware/auth.js";
import multer from "multer";
import cloudinary from "../config/cloudinary.js";
import { countyFromAddress, parseVenueEventSheet, roomNameFrom } from "../services/venueEventSheetParser.js";
import { getPublicPerformanceHistory } from '../services/publicPerformanceHistory.js';
import crypto from "crypto";
import validator from "validator";
import { sendEmail } from "../utils/sendEmail.js";
import { publishVenueSubmission, validateVenueSubmission } from '../services/venueSelfService.js';
import { venueInvitation } from '../services/venueInvitation.js';
import VenuePostGigDelivery from '../models/venuePostGigDeliveryModel.js';
import { runVenuePostGig } from '../services/venuePostGig.js';
import { getVenueEmailPreferences, venuePreferencesUrl } from '../services/venueEmailPreferences.js';
import BookingBoardItem from '../models/bookingBoardItem.js';

const router = express.Router();
const clean = (v) => String(v ?? "").trim();
const first = (...values) => values.map(clean).find(Boolean) || "";
const valueFrom = (obj, keys) => first(...keys.map((key) => obj?.[key]));
const postcodeFrom = (value) => (clean(value).toUpperCase().match(/\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/) || [""])[0].replace(/\s+/g, " ");
const normaliseKey = (name, address) => {
  const pc = postcodeFrom(address);
  const base = pc || `${clean(name)} ${clean(address)}`;
  return base.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
};
const uniqueStrings = (values) => [...new Set((values || []).map(clean).filter(Boolean))];
const publicSiteBase = clean(process.env.FRONTEND_URL || "https://thesupremecollective.co.uk").replace(/\/+$/, "");
const claimTokenHash = (token) => crypto.createHash("sha256").update(clean(token)).digest("hex");
const escapeHtml = (value) => clean(value).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character]));
const publicEditableFields = ["name", "address", "postcode", "county", "website", "publicDescription", "publicEmail", "publicPhone", "enquiryUrl", "googleMapsUrl", "what3wordsUrl", "photoAlt", "photoSourceUrl", "socialFacebook", "socialInstagram", "socialTikTok", "socialYouTube", "socialOther", "parking"];
const publicRoomFields = ["name", "performanceArea", "changingRoom", "soundLimitations", "soundLimiterDb", "curfewAndCloseTime", "paAndLighting", "powerAndStage", "capacity"];
const sanitiseClaimChanges = (input = {}) => {
  const changes = {};
  for (const field of publicEditableFields) if (Object.hasOwn(input, field)) changes[field] = clean(input[field]).slice(0, field === "publicDescription" ? 3000 : field === "socialOther" ? 2500 : 500);
  if (Object.hasOwn(input, 'rooms')) changes.rooms = (Array.isArray(input.rooms) ? input.rooms : []).slice(0, 20).map((room) => ({
    _id: clean(room?._id),
    ...Object.fromEntries(publicRoomFields.filter((field) => Object.hasOwn(room || {}, field)).map((field) => [field, clean(room[field]).slice(0, 1500)])),
  }));
  return changes;
};
const COUNTY_CORRECTIONS = new Map([
  ["berlshire", "Berkshire"], ["cambridegshire", "Cambridgeshire"], ["essec", "Essex"],
  ["greater lodnon", "Greater London"], ["kents", "Kent"], ["ocfordshire", "Oxfordshire"],
  ["london", "Greater London"], ["manchester", "Greater Manchester"],
]);
const normaliseCounty = (value) => {
  const county = clean(value).replace(/\s+/g, " ");
  return COUNTY_CORRECTIONS.get(county.toLowerCase()) || county;
};
const eventSheetUpload = multer({
  storage: multer.memoryStorage(),
  limits: { files: 50, fileSize: 15 * 1024 * 1024 },
  fileFilter: (_req, file, callback) => callback(null, file.mimetype === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" || file.originalname.toLowerCase().endsWith(".docx")),
});
const venuePhotoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { files: 1, fileSize: 8 * 1024 * 1024 },
  fileFilter: (_req, file, callback) =>
    callback(null, /^image\/(?:jpeg|png|webp|avif)$/i.test(file.mimetype)),
});

const uploadVenuePhoto = (file, venueId) =>
  new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder: "tsc/venues",
        public_id: `venue-${venueId}-${Date.now()}`,
        resource_type: "image",
        transformation: [
          { width: 1600, height: 1000, crop: "fill", gravity: "auto" },
          { quality: "auto", fetch_format: "auto" },
        ],
      },
      (error, result) => (error ? reject(error) : resolve(result)),
    );
    stream.end(file.buffer);
  });

function extractAct(booking) {
  const candidates = [booking?.items?.[0], booking?.acts?.[0], booking?.lineup, booking?.bookingDetails];
  for (const item of candidates) {
    if (!item) continue;
    const actName = first(item.actName, item.name, item.title, item?.act?.name, item?.act?.tscName);
    if (actName) return { actName, actId: first(item.actId, item?._id, item?.act?._id) };
  }
  return { actName: "", actId: "" };
}

function extractedVenue(booking) {
  const answers = booking?.eventSheet?.answers || {};
  const complete = booking?.eventSheet?.complete || {};
  const name = first(
    valueFrom(answers, ["venue_name", "venueName"]),
    valueFrom(complete, ["venue_name", "venueName"]),
    booking?.venue,
    booking?.bookingDetails?.venue,
  );
  const address = first(
    valueFrom(answers, ["venue_address", "venueAddress", "location", "address"]),
    booking?.venueAddress,
    booking?.address,
    name,
  );
  const roomName = first(
    valueFrom(answers, ["venue_room", "room_name", "performance_room", "room"]),
    valueFrom(complete, ["venue_room", "room_name", "performance_room", "room"]),
    roomNameFrom([], first(
      valueFrom(answers, ["room_area", "performance_area", "room_and_area", "venue_room_notes"]),
      valueFrom(complete, ["room_area", "performance_area", "room_and_area", "venue_room_notes"]),
    )),
  );
  const pin = valueFrom(answers, ["venue_pin", "venuePin", "google_maps_pin", "location_pin"]);
  const { actName, actId } = extractAct(booking);
  return {
    name: name || address,
    address,
    postcode: postcodeFrom(address),
    county: first(
      valueFrom(answers, ["venue_county", "county"]),
      valueFrom(complete, ["venue_county", "county"]),
      countyFromAddress(address),
    ),
    googleMapsUrl: /google\.(com|co\.uk)\/maps/i.test(pin) ? pin : "",
    what3wordsUrl: /what3words|w3w\.co/i.test(pin) ? pin : "",
    loadingPinUrl: pin,
    parking: valueFrom(answers, ["parking", "parking_details", "venue_parking", "parking_notes"]),
    parkingPinUrl: valueFrom(answers, ["parking_pin", "parkingPin"]),
    generalDirections: valueFrom(answers, ["special_directions", "directions", "loading_directions", "access_notes"]),
    supplierRequirements: valueFrom(answers, ["supplier_requirements", "supplier_forms", "venue_supplier_forms"]),
    room: {
      name: roomName,
      performanceArea: valueFrom(answers, ["room_area", "performance_area", "room_and_area", "venue_room_notes"]),
      accessAndLoading: valueFrom(answers, ["special_directions", "loading_directions", "access_notes"]),
      changingRoom: valueFrom(answers, ["changing_room", "green_room", "changingRoom"]),
      soundLimitations: valueFrom(answers, ["sound_limitations", "sound_restrictions", "sound_limiter"]),
      soundLimiterDb: valueFrom(answers, ["sound_limiter_db", "db_limit"]),
      curfewAndCloseTime: valueFrom(answers, ["venue_close_time", "curfew", "close_time"]),
      paAndLighting: valueFrom(answers, ["pa_system_lights", "pa_and_lighting", "pa_lighting"]),
      capacity: valueFrom(answers, ["room_size_guests", "guest_count", "capacity"]),
    },
    visit: {
      bookingId: booking?.bookingId || String(booking?._id || ""),
      eventDate: booking?.eventDate || booking?.date,
      actId,
      actName,
      roomName,
      clientName: first(booking?.clientName, answers.client_names),
      sourceUrl: booking?.eventSheetLink || "",
    },
  };
}

async function mergeBooking(booking) {
  const data = extractedVenue(booking);
  if (!data.name) return { skipped: true };
  const key = normaliseKey(data.name, data.address);
  if (!key) return { skipped: true };
  let venue = await Venue.findOne({ normalizedKey: key });
  if (!venue) venue = new Venue({ name: data.name, normalizedKey: key, rooms: [] });
  venue.name ||= data.name;
  venue.address ||= data.address;
  venue.postcode ||= data.postcode;
  venue.county ||= normaliseCounty(data.county);
  venue.googleMapsUrl ||= data.googleMapsUrl;
  venue.what3wordsUrl ||= data.what3wordsUrl;
  venue.loadingPinUrl ||= data.loadingPinUrl;
  venue.parking ||= data.parking;
  venue.parkingPinUrl ||= data.parkingPinUrl;
  venue.generalDirections ||= data.generalDirections;
  venue.supplierRequirements ||= data.supplierRequirements;
  if (data.name !== venue.name) venue.aliases = uniqueStrings([...(venue.aliases || []), data.name]);
  const source = { kind: "booking", sourceId: data.visit.bookingId, title: data.visit.clientName, url: data.visit.sourceUrl, eventDate: data.visit.eventDate };
  if (!venue.sources.some((s) => s.kind === source.kind && s.sourceId === source.sourceId)) venue.sources.push(source);
  if (!venue.visits.some((v) => v.bookingId === data.visit.bookingId)) venue.visits.push(data.visit);
  let room = venue.rooms.find((r) => clean(r.name).toLowerCase() === clean(data.room.name).toLowerCase());
  if (!room) { venue.rooms.push({ ...data.room, sources: [source] }); room = venue.rooms[venue.rooms.length - 1]; }
  else {
    for (const field of ["performanceArea", "accessAndLoading", "changingRoom", "soundLimitations", "soundLimiterDb", "curfewAndCloseTime", "paAndLighting", "capacity"]) { if (!venue.claimedAt || !publicRoomFields.includes(field)) room[field] ||= data.room[field]; }
    if (!room.sources.some((s) => s.kind === source.kind && s.sourceId === source.sourceId)) room.sources.push(source);
  }
  await venue.save();
  return { venue, skipped: false };
}

const publicVenue = (venue) => ({
  _id: venue._id,
  name: venue.name,
  address: venue.address,
  postcode: venue.postcode,
  county: venue.county,
  website: venue.website || (!venue.claimedAt ? venue.homepageUrl : ""),
  socialFacebook: venue.socialFacebook,
  socialInstagram: venue.socialInstagram,
  socialTikTok: venue.socialTikTok,
  socialYouTube: venue.socialYouTube,
  socialOther: venue.socialOther,
  publicDescription: venue.publicDescription,
  publicEmail: venue.publicEmail,
  publicPhone: venue.publicPhone,
  enquiryUrl: venue.enquiryUrl,
  photoUrl: venue.photoUrl,
  filmingHistory: (venue.filmingHistory || []).map(item => ({ eventDate: item.eventDate, year: item.year, note: item.note })),
  photoAlt: venue.photoAlt || (venue.name ? `${venue.name} wedding venue` : "Wedding venue"),
  googleMapsUrl: venue.googleMapsUrl,
  what3wordsUrl: venue.what3wordsUrl,
  parking: venue.parking,
  rooms: (venue.rooms || []).map((room) => ({
    _id: room._id,
    name: room.name,
    performanceArea: room.performanceArea,
    changingRoom: room.changingRoom,
    soundLimitations: room.soundLimitations,
    soundLimiterDb: room.soundLimiterDb,
    curfewAndCloseTime: room.curfewAndCloseTime,
    paAndLighting: room.paAndLighting,
    powerAndStage: room.powerAndStage,
    capacity: room.capacity,
  })),
  actsPerformed: uniqueStrings((venue.visits || []).map((visit) => visit.actName)),
  lastVerifiedAt: venue.lastVerifiedAt,
  reviewStatus: venue.reviewStatus,
  claimedAt: venue.claimedAt,
  venueVerified: Boolean(venue.claimedAt),
  partnershipStatus: ["recommended", "preferred"].includes(venue.partnershipStatus) ? venue.partnershipStatus : "",
  updatedAt: venue.updatedAt,
});

const publicClaimSnapshot = (venue) => sanitiseClaimChanges({
  ...venue,
  website: venue.website || (!venue.claimedAt ? venue.homepageUrl : "") || "",
  rooms: venue.rooms || [],
});

router.post("/public/:id/claim-request", async (req, res) => {
  try {
    const venue = await Venue.findOne({ _id: req.params.id, publicListingSuppressed: { $ne: true } }).select("_id name").lean();
    if (!venue) return res.status(404).json({ success: false, message: "Venue not found" });
    const contactEmail = clean(req.body?.contactEmail).toLowerCase();
    const contactName = clean(req.body?.contactName);
    if (!validator.isEmail(contactEmail)) return res.status(400).json({ success: false, message: "Enter a valid work email address" });
    const existing = await VenueClaim.findOne({ venueId: venue._id, contactEmail, status: { $in: ["requested", "invited", "submitted"] } });
    if (existing) return res.json({ success: true, message: "Your request is already waiting for review" });
    await VenueClaim.create({
      venueId: venue._id,
      contactName,
      contactEmail,
      contactRole: clean(req.body?.contactRole).slice(0, 150),
      requestMessage: clean(req.body?.requestMessage).slice(0, 2000),
      partnershipInterest: Boolean(req.body?.partnershipInterest),
    });
    return res.status(201).json({ success: true, message: "Thanks — we will verify your request and email a secure editing link" });
  } catch (error) { return res.status(500).json({ success: false, message: error.message }); }
});

router.get("/claim/:token", async (req, res) => {
  try {
    const claim = await VenueClaim.findOne({ tokenHash: claimTokenHash(req.params.token) }).populate("venueId");
    if (!claim || !claim.venueId || claim.venueId.publicListingSuppressed) return res.status(404).json({ success: false, message: "This editing link is not valid" });
    if (claim.status === "expired") { claim.status = "invited"; claim.expiresAt = undefined; await claim.save(); }
    if (!["invited", "approved", "rejected"].includes(claim.status)) return res.status(409).json({ success: false, message: claim.status === "submitted" ? "These updates have already been submitted for review" : "This editing link is not currently available" });
    return res.json({ success: true, venue: { _id: claim.venueId._id, ...publicClaimSnapshot(claim.venueId.toObject()), photoUrl: claim.venueId.photoUrl }, contactName: claim.contactName, contactEmail: claim.contactEmail, partnershipInterest: claim.partnershipInterest, partnershipMessage: claim.partnershipMessage, historicalCorrectionRequest: claim.historicalCorrectionRequest || '' });
  } catch (error) { return res.status(500).json({ success: false, message: error.message }); }
});

router.post("/claim/:token", venuePhotoUpload.single("photo"), async (req, res) => {
  try {
    const claim = await VenueClaim.findOne({ tokenHash: claimTokenHash(req.params.token), status: { $in: ["invited", "approved", "rejected", "expired"] } }).populate("venueId");
    if (!claim || !claim.venueId || claim.venueId.publicListingSuppressed) return res.status(404).json({ success: false, message: "This editing link is not valid" });
    if (claim.status === "expired") claim.status = "invited";
    let rawChanges = req.body?.changes || req.body || {};
    if (typeof rawChanges === "string") rawChanges = JSON.parse(rawChanges);
    const proposed = sanitiseClaimChanges(rawChanges);
    validateVenueSubmission(proposed);
    if (proposed.publicEmail && !validator.isEmail(proposed.publicEmail)) return res.status(400).json({ success: false, message: "Enter a valid public email address or leave it blank" });
    if (req.file) {
      const uploaded = await uploadVenuePhoto(req.file, `claim-${claim._id}`);
      claim.proposedPhotoUrl = uploaded.secure_url || uploaded.url || "";
      claim.proposedPhotoPublicId = uploaded.public_id || "";
    }
    claim.proposed = proposed;
    claim.partnershipInterest = Boolean(rawChanges.partnershipInterest);
    claim.partnershipMessage = clean(rawChanges.partnershipMessage).slice(0, 2000);
    claim.historicalCorrectionRequest = clean(rawChanges.historicalCorrectionRequest).slice(0, 4000);
    claim.submittedAt = new Date();
    const previousPhotoId = clean(claim.venueId.photoPublicId);
    publishVenueSubmission(claim.venueId, claim, proposed);
    await claim.venueId.save();
    await claim.save();
    if (claim.proposedPhotoPublicId && previousPhotoId && previousPhotoId !== claim.proposedPhotoPublicId) cloudinary.uploader.destroy(previousPhotoId).catch(() => {});
    return res.json({ success: true, published: true, message: "Your venue listing has been updated and published", venue: publicVenue(claim.venueId.toObject()) });
  } catch (error) { return res.status(400).json({ success: false, message: error.message || "Could not submit these changes" }); }
});

router.get("/public", async (req, res) => {
  try {
    const q = clean(req.query.q);
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const filter = q ? { $or: ["name", "aliases", "address", "postcode", "county", "rooms.name"].map((field) => ({ [field]: { $regex: escaped, $options: "i" } })) } : {};
    const venues = await Venue.find({ ...filter, publicListingSuppressed: { $ne: true } }).sort({ name: 1 }).lean();
    const { venueHistories } = await getPublicPerformanceHistory();
    res.json({ success: true, venues: venues.map(venue => ({ ...publicVenue(venue), ...(venueHistories[String(venue._id)] || { performances: [], examples: [] }), county: venue.county })) });
  } catch (error) { res.status(500).json({ success: false, message: error.message }); }
});

router.get("/public/:id", async (req, res) => {
  try {
    const venue = await Venue.findOne({ _id: req.params.id, publicListingSuppressed: { $ne: true } }).lean();
    if (!venue) return res.status(404).json({ success: false, message: "Venue not found" });
    const { venueHistories } = await getPublicPerformanceHistory();
    res.json({ success: true, venue: { ...publicVenue(venue), ...(venueHistories[String(venue._id)] || { performances: [], examples: [] }), county: venue.county } });
  } catch (error) { res.status(500).json({ success: false, message: error.message }); }
});

router.use(authUser);

router.get('/post-gig/status', async (_req, res) => {
  try {
    const recent = await VenuePostGigDelivery.find({}).select('-emailHash').populate('venueId', 'name').sort({ createdAt: -1 }).limit(30).lean();
    res.json({ success: true, enabled: process.env.VENUE_POST_GIG_ENABLED === 'true', startDate: process.env.VENUE_POST_GIG_START_DATE || '', recent });
  } catch (error) { res.status(500).json({ success: false, message: error.message }); }
});
router.post('/post-gig/preview', async (_req, res) => {
  try { res.json({ success: true, preview: await runVenuePostGig({ dryRun: true }) }); }
  catch (error) { res.status(500).json({ success: false, message: error.message }); }
});

router.get("/claims", async (req, res) => {
  try {
    const status = clean(req.query.status);
    const claims = await VenueClaim.find(status ? { status } : {}).populate("venueId", "name address photoUrl partnershipStatus").sort({ updatedAt: -1 }).lean();
    return res.json({ success: true, claims });
  } catch (error) { return res.status(500).json({ success: false, message: error.message }); }
});

async function invitationForVenue(venue, contactName, claimLink, preferences = {}) {
  const now = new Date();
  const board = await BookingBoardItem.find({ eventDateISO: { $gte: now.toISOString().slice(0, 10) }, bookingStatus: { $ne: 'cancelled' } }).select('eventDateISO actName actTscName address').lean();
  const upcoming = board.map(item => ({ date: item.eventDateISO, actName: item.actTscName || item.actName || '', venueName: (item.address || '').split(',')[0], venueAddress: item.address || '', status: 'confirmed' }));
  return venueInvitation({ venue, contactName, claimLink, upcoming, now, ...preferences });
}

router.get('/:id/invitation-preview', async (req, res) => {
  try {
    const venue = await Venue.findById(req.params.id).lean();
    if (!venue) return res.status(404).json({ success: false, message: 'Venue not found' });
    const email = clean(req.query.contactEmail || venue.publicEmail);
    const preferences = email ? await getVenueEmailPreferences(email) : { recommendedSupplier: true, venueUpdates: true };
    const preferencesLink = email ? venuePreferencesUrl(email) : '[Your email preferences link]';
    const invitation = await invitationForVenue(venue, clean(req.query.contactName), '[Your secure venue editing link]', { includePartnership: preferences.recommendedSupplier, preferencesLink });
    invitation.preferencesLink = preferencesLink;
    invitation.suppressed = !preferences.venueUpdates;
    return res.json({ success: true, invitation });
  } catch (error) { return res.status(500).json({ success: false, message: error.message }); }
});

router.post("/:id/claim-invite", async (req, res) => {
  let campaignDelivery = null; let mailAttempted = false;
  try {
    const venue = await Venue.findById(req.params.id);
    if (!venue) return res.status(404).json({ success: false, message: "Venue not found" });
    if (venue.publicListingSuppressed) return res.status(409).json({ success: false, message: "This venue has requested removal; invitations are disabled" });
    const contactEmail = clean(req.body?.contactEmail).toLowerCase();
    if (!validator.isEmail(contactEmail)) return res.status(400).json({ success: false, message: "Enter a valid venue email address" });
    const preferences = await getVenueEmailPreferences(contactEmail);
    if (!preferences.venueUpdates) return res.status(409).json({ success: false, message: 'This contact has opted out of venue profile update emails' });
    const preferencesLink = venuePreferencesUrl(contactEmail);
    if (req.body?.campaignId) {
      const reservation = await reserveVenueInvitation({ campaignId: clean(req.body.campaignId), contactEmail, venueId: venue._id });
      if (!reservation.reserved) {
        if (reservation.delivery?.state === 'sent') return res.json({ success: true, emailSent: true, alreadySent: true, deliveryId: reservation.delivery._id });
        return res.status(409).json({ success: false, message: 'This campaign invitation has already been attempted and needs delivery review before any retry', deliveryState: reservation.delivery?.state || 'unknown' });
      }
      campaignDelivery = reservation.delivery;
    }
    const rawToken = crypto.randomBytes(32).toString("hex");
    const claim = req.body?.claimId ? await VenueClaim.findById(req.body.claimId) : null;
    const target = claim || new VenueClaim({ venueId: venue._id, contactEmail });
    if (String(target.venueId) !== String(venue._id)) return res.status(400).json({ success: false, message: "That claim request belongs to a different venue" });
    target.contactName = clean(req.body?.contactName) || target.contactName;
    target.contactEmail = contactEmail;
    target.tokenHash = claimTokenHash(rawToken);
    target.expiresAt = undefined;
    target.status = "invited";
    await target.save();
    if (campaignDelivery) { campaignDelivery.claimId = target._id;await campaignDelivery.save(); }
    const claimLink = `${publicSiteBase}/venues/claim/${rawToken}/`;
    const invitation = await invitationForVenue(venue.toObject(), target.contactName, claimLink, { preferencesLink, includePartnership: preferences.recommendedSupplier });
    mailAttempted = true;
    const emailResult = await sendEmail({
      messageId: campaignDelivery ? `<${campaignDelivery.campaignId}-${campaignDelivery.emailHash.slice(0, 24)}@thesupremecollective.co.uk>` : undefined,
      to: contactEmail,
      subject: invitation.subject,
      text: invitation.text,
      html: invitation.html,
      replyTo: process.env.SMTP_REPLY_TO || "hello@thesupremecollective.co.uk",
    });
    if (emailResult?.ok) {
      venue.partnershipStatus = venue.partnershipStatus === 'not_contacted' ? 'invited' : venue.partnershipStatus;
      venue.partnershipLastContactedAt = new Date();await venue.save();
    }
    if (campaignDelivery) {
      campaignDelivery.state = emailResult?.ok ? 'sent' : 'failed';
      campaignDelivery.messageId = emailResult?.messageId || '';
      campaignDelivery.sentAt = emailResult?.ok ? new Date() : undefined;
      campaignDelivery.lastError = emailResult?.ok ? '' : String(emailResult?.error || emailResult?.reason || 'Email service did not confirm acceptance').slice(0, 500);
      await campaignDelivery.save();
    }
    return res.json({ success: true, claim: target, claimLink, preferencesLink, deliveryId: campaignDelivery?._id, emailSent: Boolean(emailResult?.ok), emailError: emailResult?.ok ? "" : (emailResult?.error || emailResult?.reason || "Email could not be sent") });
  } catch (error) {
    if (campaignDelivery?.state === 'sending') { campaignDelivery.state = mailAttempted ? 'uncertain' : 'failed';campaignDelivery.lastError = 'Needs manual delivery review';await campaignDelivery.save().catch(() => {}); }
    return res.status(500).json({ success: false, message: error.message });
  }
});

router.post("/claims/:id/approve", async (req, res) => {
  try {
    const claim = await VenueClaim.findById(req.params.id);
    if (!claim || claim.status !== "submitted") return res.status(404).json({ success: false, message: "Submitted venue update not found" });
    const venue = await Venue.findById(claim.venueId);
    if (!venue) return res.status(404).json({ success: false, message: "Venue not found" });
    const changes = sanitiseClaimChanges(claim.proposed || {});
    for (const field of publicEditableFields) if (Object.hasOwn(changes, field)) venue[field] = changes[field];
    venue.normalizedKey = normaliseKey(venue.name, venue.address);
    for (const proposedRoom of changes.rooms || []) {
      const existingRoom = (proposedRoom._id && venue.rooms.id(proposedRoom._id))
        || venue.rooms.find((room) => clean(room.name).toLowerCase() === clean(proposedRoom.name).toLowerCase());
      if (existingRoom) {
        for (const field of publicRoomFields) existingRoom[field] = proposedRoom[field];
      } else if (clean(proposedRoom.name)) {
        venue.rooms.push(Object.fromEntries(publicRoomFields.map((field) => [field, proposedRoom[field]])));
      }
    }
    if (claim.proposedPhotoUrl) {
      const previousPublicId = clean(venue.photoPublicId);
      venue.photoUrl = claim.proposedPhotoUrl;
      venue.photoPublicId = claim.proposedPhotoPublicId;
      if (previousPublicId && previousPublicId !== venue.photoPublicId) cloudinary.uploader.destroy(previousPublicId).catch(() => {});
    }
    venue.reviewStatus = "reviewed";
    venue.lastVerifiedAt = new Date();
    venue.claimedAt = new Date();
    venue.claimedByEmail = claim.contactEmail;
    venue.partnershipStatus = claim.partnershipInterest ? "conversation" : "claimed";
    await venue.save();
    claim.status = "approved"; claim.reviewedAt = new Date(); claim.reviewedBy = clean(req.user?.email || req.user?.id); await claim.save();
    return res.json({ success: true, venue, claim });
  } catch (error) { return res.status(500).json({ success: false, message: error.message }); }
});

router.post("/claims/:id/reject", async (req, res) => {
  try {
    const claim = await VenueClaim.findById(req.params.id);
    if (!claim) return res.status(404).json({ success: false, message: "Venue update not found" });
    claim.status = "rejected"; claim.reviewedAt = new Date(); claim.reviewedBy = clean(req.user?.email || req.user?.id); await claim.save();
    if (claim.proposedPhotoPublicId) cloudinary.uploader.destroy(claim.proposedPhotoPublicId).catch(() => {});
    return res.json({ success: true, claim });
  } catch (error) { return res.status(500).json({ success: false, message: error.message }); }
});

router.post("/:id/photo", venuePhotoUpload.single("photo"), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: "Choose a JPG, PNG, WebP or AVIF image up to 8MB" });
    }
    const venue = await Venue.findById(req.params.id);
    if (!venue) return res.status(404).json({ success: false, message: "Venue not found" });

    const previousPublicId = clean(venue.photoPublicId);
    const uploaded = await uploadVenuePhoto(req.file, venue._id);
    venue.photoUrl = uploaded.secure_url || uploaded.url || "";
    venue.photoPublicId = uploaded.public_id || "";
    venue.photoAlt = clean(req.body?.photoAlt) || `${venue.name} wedding venue`;
    venue.photoSourceUrl = clean(req.body?.photoSourceUrl) || clean(venue.website);
    await venue.save();

    if (previousPublicId && previousPublicId !== venue.photoPublicId) {
      cloudinary.uploader.destroy(previousPublicId).catch((error) =>
        console.warn("Could not remove replaced venue photo", error?.message || error),
      );
    }
    return res.json({ success: true, venue });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || "Could not upload venue photo" });
  }
});

router.delete("/:id/photo", async (req, res) => {
  try {
    const venue = await Venue.findById(req.params.id);
    if (!venue) return res.status(404).json({ success: false, message: "Venue not found" });
    const publicId = clean(venue.photoPublicId);
    venue.photoUrl = "";
    venue.photoPublicId = "";
    venue.photoAlt = "";
    venue.photoSourceUrl = "";
    await venue.save();
    if (publicId) {
      cloudinary.uploader.destroy(publicId).catch((error) =>
        console.warn("Could not remove venue photo", error?.message || error),
      );
    }
    return res.json({ success: true, venue });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message || "Could not remove venue photo" });
  }
});

router.post("/imports/event-sheets/preview", eventSheetUpload.array("eventSheets", 50), async (req, res) => {
  try {
    if (!req.files?.length) return res.status(400).json({ success: false, message: "Choose at least one Word event sheet" });
    const parsed = await Promise.all(req.files.map(parseVenueEventSheet));
    const previews = [];
    for (const item of parsed) {
      const venue = item.venue;
      const key = normaliseKey(venue.name, venue.address);
      const possibleMatch = await Venue.findOne({ $or: [{ normalizedKey: key }, ...(venue.postcode ? [{ postcode: venue.postcode }] : [])] }).select("_id name address postcode rooms.name").lean();
      previews.push({ ...item, possibleMatch: possibleMatch || null });
    }
    res.json({ success: true, previews });
  } catch (error) { res.status(500).json({ success: false, message: error.message }); }
});

router.post("/imports/event-sheets/confirm", async (req, res) => {
  try {
    const imports = Array.isArray(req.body?.imports) ? req.body.imports : [];
    if (!imports.length) return res.status(400).json({ success: false, message: "There are no reviewed venues to import" });
    const results = [];
    for (const item of imports) {
      const incoming = item?.venue || item;
      if (!clean(incoming?.name)) { results.push({ fileName: item?.fileName, status: "skipped", message: "Venue name is missing" }); continue; }
      const key = normaliseKey(incoming.name, incoming.address);
      let venue = item?.matchVenueId ? await Venue.findById(item.matchVenueId) : await Venue.findOne({ normalizedKey: key });
      const created = !venue;
      if (!venue) venue = new Venue({ name: incoming.name, normalizedKey: key, rooms: [] });
      incoming.county = normaliseCounty(incoming.county);
      for (const field of ["name", "address", "postcode", "county", "website", "googleMapsUrl", "what3wordsUrl", "loadingPinUrl", "parking", "parkingPinUrl", "generalDirections"]) {
        if (!clean(venue[field]) && clean(incoming[field])) venue[field] = incoming[field];
      }
      const source = incoming.source || { kind: "event_sheet", sourceId: item.fileName, title: item.fileName };
      if (!venue.sources.some((entry) => entry.kind === source.kind && entry.sourceId === source.sourceId)) venue.sources.push(source);
      if (incoming.visit && !venue.visits.some((entry) => entry.bookingId === incoming.visit.bookingId)) venue.visits.push(incoming.visit);
      for (const incomingRoom of incoming.rooms || []) {
        let room = venue.rooms.find((entry) => clean(entry.name).toLowerCase() === clean(incomingRoom.name).toLowerCase());
        if (!room) { venue.rooms.push({ ...incomingRoom, sources: [source] }); continue; }
        for (const field of ["performanceArea", "accessAndLoading", "changingRoom", "soundLimitations", "soundLimiterDb", "curfewAndCloseTime", "paAndLighting", "powerAndStage", "capacity"]) {
          if ((!venue.claimedAt || !publicRoomFields.includes(field)) && !clean(room[field]) && clean(incomingRoom[field])) room[field] = incomingRoom[field];
        }
        if (!room.sources.some((entry) => entry.kind === source.kind && entry.sourceId === source.sourceId)) room.sources.push(source);
      }
      venue.reviewStatus = "review_needed";
      await venue.save();
      results.push({ fileName: item.fileName, status: created ? "created" : "merged", venueId: venue._id, venueName: venue.name });
    }
    res.json({ success: true, results });
  } catch (error) { res.status(500).json({ success: false, message: error.message }); }
});

router.get("/", async (req, res) => {
  try {
    const q = clean(req.query.q);
    const filter = q ? { $or: ["name", "aliases", "address", "postcode", "rooms.name", "visits.actName"].map((field) => ({ [field]: { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" } })) } : {};
    const venues = await Venue.find(filter).sort({ name: 1 }).lean();
    res.json({ success: true, venues });
  } catch (error) { res.status(500).json({ success: false, message: error.message }); }
});

router.post("/", async (req, res) => {
  try {
    const body = req.body || {};
    const normalizedKey = normaliseKey(body.name, body.address);
    if (!body.name || !normalizedKey) return res.status(400).json({ success: false, message: "Venue name is required" });
    const venue = await Venue.create({ ...body, county: normaliseCounty(body.county), normalizedKey });
    res.status(201).json({ success: true, venue });
  } catch (error) { res.status(error?.code === 11000 ? 409 : 500).json({ success: false, message: error.message }); }
});

router.put("/:id", async (req, res) => {
  try {
    const update = { ...(req.body || {}) };
    delete update._id;
    if (Object.hasOwn(update, "county")) update.county = normaliseCounty(update.county);
    if (update.name || update.address) {
      const current = await Venue.findById(req.params.id);
      update.normalizedKey = normaliseKey(update.name || current?.name, update.address || current?.address);
    }
    const venue = await Venue.findByIdAndUpdate(req.params.id, update, { new: true, runValidators: true });
    if (!venue) return res.status(404).json({ success: false, message: "Venue not found" });
    res.json({ success: true, venue });
  } catch (error) { res.status(500).json({ success: false, message: error.message }); }
});

router.delete("/:id", async (req, res) => {
  try {
    const venue = await Venue.findByIdAndDelete(req.params.id);
    if (!venue) return res.status(404).json({ success: false, message: "Venue not found" });
    if (clean(venue.photoPublicId)) {
      cloudinary.uploader.destroy(venue.photoPublicId).catch((error) =>
        console.warn("Could not remove deleted venue photo", error?.message || error),
      );
    }
    res.json({ success: true, deletedVenue: { _id: venue._id, name: venue.name } });
  } catch (error) { res.status(500).json({ success: false, message: error.message }); }
});

router.post("/:id/feedback", async (req, res) => {
  try {
    const note = clean(req.body?.note);
    if (!note) return res.status(400).json({ success: false, message: "Feedback note is required" });
    const venue = await Venue.findByIdAndUpdate(req.params.id, { $push: { feedback: { ...req.body, note } } }, { new: true });
    res.json({ success: true, venue });
  } catch (error) { res.status(500).json({ success: false, message: error.message }); }
});

router.post("/sync/bookings", async (_req, res) => {
  try {
    const bookings = await Booking.find({ $or: [{ venue: { $exists: true, $ne: "" } }, { venueAddress: { $exists: true, $ne: "" } }, { "eventSheet.answers": { $exists: true } }] }).lean();
    let imported = 0; let skipped = 0;
    for (const booking of bookings) { const result = await mergeBooking(booking); result.skipped ? skipped++ : imported++; }
    res.json({ success: true, imported, skipped, total: bookings.length });
  } catch (error) { res.status(500).json({ success: false, message: error.message }); }
});

export { mergeBooking };
export default router;
