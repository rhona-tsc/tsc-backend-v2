import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import { findMusicianByIdOrSlug } from './musicianIdentityService.js';
import { isCancelledPaymentGig } from './musicianPaymentPlanService.js';
import { isPayeMusician } from '../utils/musicianPayrollClassification.js';
import { localISO } from '../utils/musicianPaymentTerms.js';
import { confirmedRoster } from '../utils/performanceRoster.js';
import { sendEmail } from '../utils/sendEmail.js';
import { buildMusicianPaymentEmailHtml, buildTscEmailFooterText } from '../utils/tscEmailBranding.js';

const clean = value => String(value || '').trim();
const emailKey = value => clean(value).toLowerCase();
const emailValid = value => /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(value);
const projection = {
  eventDateISO: 1, status: 1, bookingStatus: 1, cancelled: 1, cancelledAt: 1, 'cancellation.cancelledAt': 1,
  assignedMusicians: 1, 'bookingDetails.assignedMusicians': 1, bookingMusicians: 1, bandLineup: 1,
};

export function eligiblePaymentIntroBooking(row, today) {
  return row && Boolean(localISO(row.eventDateISO)) && row.eventDateISO >= today && !isCancelledPaymentGig(row)
    && ![row.status, row.bookingStatus].some(status => ['enquiry', 'provisional', 'declined', 'refunded'].includes(clean(status).toLowerCase()));
}

export function buildMusicianPaymentIntro(person) {
  const bankUrl = 'https://musicians.thesupremecollective.co.uk/security#bank-details';
  const paye = isPayeMusician(person);
  const opening = 'I wanted to give you a heads-up about how we’re handling gig payments from now on. You don’t need to send us an invoice or a receipt for your gig fee. We’ll use the fee we’ve already agreed with you.';
  const bank = 'Please check that your bank details are saved in your TSC account. In your musician profile form, open Payment Setup & Contract and enter the account holder name, sort code, account number and whether it’s a personal or business account. You can also update them in Security under Bank details for TSC gigs.';
  const timing = 'We’ll run payments every Monday. Once you’ve played the gig and we’ve received the fee from the client or booking agent, we’ll include you in the next Monday run, in line with the terms agreed for your booking.';
  const text = [
    `Hi ${clean(person.firstName) || 'there'},`, opening,
    ...(paye ? ['Your gig earnings continue through PAYE payroll. You’ll still receive the booking updates below.'] : [bank, timing]),
    'Until now, you’ve usually only heard from us about client payments if there’s been a problem. Going forward, we’ll tell you when we expect the client or agent to pay and flag any delays. Some bookings are paid before the gig and some agents pay afterwards. We’ll tell you what to expect for each booking. This will be on the event sheet. If we’ve flagged a delay, we’ll also tell you when the money arrives.',
    'If payment is still overdue on gig day and the contract calls for payment before the performance, we’ll check in with everyone booked to play. If the client asks for more time, we’ll share the proposed date with you. For example, a company might ask to pay in its end-of-month payment run. We’ll only agree to a later date if everyone in the band says yes. Otherwise, we’ll ask the client to arrange payment before the performance, as agreed in the contract.',
    'This is a new system, so if anything is unclear or you run into an issue, please reply and let me know.',
    'Warmest wishes,\nRhona ✨',
  ].join('\n\n');
  const action = paye ? undefined : { url: bankUrl, label: 'Open your TSC bank details' };
  return {
    subject: 'A quick update on how we’ll pay you for TSC gigs',
    html: buildMusicianPaymentEmailHtml({ title: 'Getting paid for your TSC gigs', text, action }),
    text: [text, action ? `Bank details: ${bankUrl}` : '', buildTscEmailFooterText()].filter(Boolean).join('\n\n'),
  };
}

export async function runMusicianPaymentIntroductions({
  db = mongoose.connection.db, asOf = new Date(), preview = false,
  resolveMusician = findMusicianByIdOrSlug, send = sendEmail,
} = {}) {
  if (!db) return { enabled: false };
  const settings = await db.collection('bandpaymentsettings').findOne({ _id: 'payment-introduction' });
  if (!preview && settings?.enabled !== true) return { enabled: false };
  const today = localISO(asOf);
  const bookings = db.collection('bookingboarditems');
  const deliveries = db.collection('musicianpaymentintrodeliveries');
  if (!preview) await deliveries.createIndex({ identityKeys: 1 }, { unique: true });
  const upcoming = await bookings.find({ eventDateISO: { $gte: today } }, { projection }).toArray();
  const people = new Map(), profiles = new Map();
  let unresolvedSlots = 0;
  for (const row of upcoming.filter(booking => eligiblePaymentIntroBooking(booking, today))) {
    for (const member of confirmedRoster(row)) {
      const allocationId = clean(member.musicianId);
      if (!allocationId) { unresolvedSlots++; continue; }
      if (!profiles.has(allocationId)) profiles.set(allocationId, await resolveMusician(allocationId));
      const person = profiles.get(allocationId);
      if (person?.privateTestProfile) continue;
      const email = emailKey(person?.email);
      if (!person || person.profileDeletedAt || !emailValid(email)) { unresolvedSlots++; continue; }
      const id = String(person._id);
      if (!people.has(id)) people.set(id, { person, email, matches: [], keys: new Set([
        `id:${id}`, `email:${email}`,
        ...(person.mergedProfileIds || []).filter(Boolean).map(key => `id:${key}`),
        ...(person.mergedProfileEmails || []).map(emailKey).filter(emailValid).map(key => `email:${key}`),
      ]) });
      const target = people.get(id);
      target.keys.add(`id:${allocationId}`);
      target.matches.push({ bookingId: row._id, allocationId });
    }
  }
  const initialKeys = [...new Set([...people.values()].flatMap(target => [...target.keys]))];
  const existing = initialKeys.length ? await deliveries.find({ identityKeys: { $in: initialKeys } }, { projection: { identityKeys: 1 } }).toArray() : [];
  const reserved = new Set(existing.flatMap(row => row.identityKeys));
  const result = { enabled: settings?.enabled === true, confirmedPeople: people.size, eligible: 0, sent: 0, needsReview: 0, unresolvedSlots, paye: 0 };
  for (const [id, { person, email, matches, keys }] of people) {
    const identityKeys = [...keys];
    if (identityKeys.some(key => reserved.has(key))) continue;
    if (preview) {
      identityKeys.forEach(key => reserved.add(key));
      result.eligible++;
      if (isPayeMusician(person)) result.paye++;
      continue;
    }
    const ids = matches.map(({ bookingId }) => bookingId);
    const current = await bookings.find({ _id: { $in: ids } }, { projection }).toArray();
    const stillConfirmed = current.some(row => eligiblePaymentIntroBooking(row, localISO(new Date())) && confirmedRoster(row).some(member =>
      matches.some(match => String(match.bookingId) === String(row._id) && match.allocationId === clean(member.musicianId))));
    if (!stillConfirmed) continue;
    const livePerson = await resolveMusician(id);
    if (!livePerson || String(livePerson._id) !== id || livePerson.profileDeletedAt || livePerson.privateTestProfile || emailKey(livePerson.email) !== email) continue;
    const messageId = `<${randomUUID()}@thesupremecollective.co.uk>`;
    try {
      await deliveries.insertOne({ _id: id, identityKeys, status: 'sending', messageId, createdAt: new Date() });
    } catch (error) {
      if (error.code === 11000) continue;
      throw error;
    }
    identityKeys.forEach(key => reserved.add(key));
    result.eligible++;
    if (isPayeMusician(livePerson)) result.paye++;
    let sent;
    try { sent = await send({ to: email, ...buildMusicianPaymentIntro(livePerson), replyTo: 'hello@thesupremecollective.co.uk', messageId }); }
    catch { sent = { ok: false }; }
    const accepted = sent?.ok === true && (sent.accepted || []).map(emailKey).includes(email);
    await deliveries.updateOne({ _id: id }, { $set: { status: accepted ? 'sent' : 'needs_review', completedAt: new Date() } });
    if (accepted) result.sent++;
    else result.needsReview++;
  }
  return result;
}
