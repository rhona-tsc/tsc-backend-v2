import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { DateTime } from 'luxon';
import { confirmedRoster } from '../utils/performanceRoster.js';
import { findMusicianByIdOrSlug } from './musicianIdentityService.js';
import { nextBandBalanceUpdate, paymentTermsDecision, paymentTermsClientDraft, paymentTermsRoster } from './bandPaymentTermsPolicy.js';
import { sendEmail } from '../utils/sendEmail.js';

const db = () => mongoose.connection.db;
const collection = name => db().collection(name);
const objectId = value => mongoose.isValidObjectId(value) ? new mongoose.Types.ObjectId(value) : null;
const rawRoster = booking => booking.assignedMusicians?.length ? booking.assignedMusicians : booking.bookingDetails?.assignedMusicians || [];

export async function bandConsentContext(booking) {
  const recipients = new Map(), mapped = new Map();
  for (const member of confirmedRoster(booking)) {
    const musician = await findMusicianByIdOrSlug(String(member.musicianId || ''));
    if (!musician || musician.privateTestProfile || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(musician.email || '')) continue;
    const id = String(musician._id);
    mapped.set(String(member.musicianId), id);
    recipients.set(id, { musicianId: id, email: musician.email, name: [musician.firstName, musician.lastName].filter(Boolean).join(' ') });
  }
  const normalised = { ...booking, assignedMusicians: rawRoster(booking).map(member => ({ ...member, musicianId: mapped.get(String(member.musicianId)) || member.musicianId })) };
  const roster = paymentTermsRoster(normalised);
  const people = [...recipients.values()];
  return { booking: normalised, recipients: people, complete: roster.complete && roster.ids.length === people.length && new Set(people.map(p => p.email.toLowerCase())).size === people.length };
}

export async function proposalView(proposal) {
  proposal = await collection('bandpaymentproposals').findOne({ _id: proposal._id });
  if (!proposal) throw new Error('Payment proposal not found.');
  const booking = await collection('bookingboarditems').findOne({ _id: proposal.bookingId });
  const context = booking ? await bandConsentContext(booking) : { booking: null, complete: false };
  const decision = paymentTermsDecision(proposal, context.booking);
  if (!context.complete && !['paid', 'cancelled', 'superseded'].includes(decision.state)) { decision.state = 'changed'; decision.canAccept = false; }
  const deliveries = await collection('bandpaymentnoticeevents').find({ _id: { $in: proposal.participantIds.map(id => `terms:${proposal._id}:${id}`) } }).project({ musicianId: 1, status: 1 }).toArray();
  return { ...proposal, decision, deliveries, clientDraft: paymentTermsClientDraft(proposal, decision) };
}

export async function createPaymentTermsProposal({ bookingId, proposedPaymentDate, clientMessage, createdBy }) {
  const id = objectId(bookingId);
  const date = DateTime.fromISO(String(proposedPaymentDate || ''), { zone: 'Europe/London' });
  if (!id || !/^\d{4}-\d{2}-\d{2}$/.test(String(proposedPaymentDate)) || !date.isValid || !String(clientMessage || '').trim() || String(clientMessage).length > 2000) throw new Error('Choose a booking, proposed payment date and the client’s exact proposal (up to 2,000 characters).');
  const booking = await collection('bookingboarditems').findOne({ _id: id });
  if (!booking || !booking.invoiceDueDateISO || proposedPaymentDate <= booking.invoiceDueDateISO) throw new Error('The proposal must extend the recorded invoice due date.');
  const today = DateTime.now().setZone('Europe/London').toISODate();
  if (!DateTime.fromISO(booking.eventDateISO || '').isValid || booking.eventDateISO < today || proposedPaymentDate < today) throw new Error('Choose an upcoming gig and a payment date that has not passed.');
  const context = await bandConsentContext(booking);
  if (!context.complete) throw new Error('Confirm the complete band allocation and each musician’s profile and email before requesting consent.');
  const proposal = { _id: new mongoose.Types.ObjectId(), bookingId: id, bookingRef: booking.bookingRef || String(id), eventDate: booking.eventDateISO, originalDueDate: booking.invoiceDueDateISO, proposedPaymentDate, clientMessage: String(clientMessage).trim(), participantIds: context.recipients.map(p => p.musicianId).sort(), participants: context.recipients, votes: {}, active: true, createdAt: new Date(), createdBy: String(createdBy || '') };
  const initial = paymentTermsDecision(proposal, context.booking);
  if (initial.state !== 'pending') throw new Error('This booking is paid, cancelled, or no longer eligible for a payment extension.');
  await collection('bandpaymentproposals').createIndex({ bookingId: 1 }, { unique: true, partialFilterExpression: { active: true } });
  await collection('bandpaymentproposals').updateMany({ bookingId: id, active: true }, { $set: { active: false, supersededAt: new Date() } });
  await collection('bandpaymentproposals').insertOne(proposal);
  return proposalView(proposal);
}

export async function sendBandMessageOnce(key, recipient, message, state = null, { events = collection('bandpaymentnoticeevents'), states = collection('bandpaymentnoticestate'), send = sendEmail } = {}) {
  try { await events.insertOne({ _id: key, musicianId: recipient.musicianId, bookingId: state?.bookingId || null, kind: state?.kind || 'consent', status: 'sending', createdAt: new Date(), subject: message.subject }); }
  catch (error) { if (error.code === 11000) return { musicianId: recipient.musicianId, state: 'already_recorded' }; throw error; }
  let sent;
  try { sent = await send({ to: recipient.email, subject: message.subject, text: message.body, messageId: `<${randomUUID()}@thesupremecollective.co.uk>` }); }
  catch { sent = { ok: false }; }
  const accepted = sent?.ok === true && (sent.accepted || []).some(email => String(email).toLowerCase() === recipient.email.toLowerCase());
  await events.updateOne({ _id: key }, { $set: { status: accepted ? 'sent' : 'needs_review', messageId: sent?.messageId || '', completedAt: new Date() } });
  if (state) { const { _id, ...values } = state; await states.updateOne({ _id }, { $set: accepted ? { ...values, sentAt: new Date(), wasOverdue: state.kind !== 'paid', blocked: false } : { bookingId: state.bookingId, musicianId: recipient.musicianId, blocked: true } }, { upsert: true }); }
  return { musicianId: recipient.musicianId, state: accepted ? 'sent' : 'delivery_needs_checking' };
}

export async function invitePaymentTermsParticipants(proposalId) {
  const proposal = await collection('bandpaymentproposals').findOne({ _id: objectId(proposalId) });
  if (!proposal) throw new Error('Proposal not found.');
  const view = await proposalView(proposal);
  if (view.decision.state !== 'pending') throw new Error('This proposal is no longer open for decisions.');
  const base = String(process.env.ADMIN_FRONTEND_URL || 'https://admin.thesupremecollective.co.uk').replace(/\/+$/, '');
  const results = [];
  for (const participant of proposal.participants) {
    if (proposal.votes?.[participant.musicianId]) continue;
    // Recheck immediately before every send: roster changes and cancellation
    // invalidate the entire consent request, including any earlier yes votes.
    if ((await proposalView(proposal)).decision.state !== 'pending') break;
    results.push(await sendBandMessageOnce(`terms:${proposal._id}:${participant.musicianId}`, participant, { subject: `Your decision needed — payment proposal for ${proposal.bookingRef}`, body: `The client has proposed changing the payment date for booking ${proposal.bookingRef} from ${proposal.originalDueDate} to ${proposal.proposedPaymentDate}.\n\nClient’s proposal:\n${proposal.clientMessage}\n\nEvery confirmed band member must agree before TSC can accept on the band’s behalf. No reply does not count as agreement. This proposal does not change your agreed fee or musician-payment arrangements.\n\nSign in to your own TSC account to accept or decline:\n${base}/payment-terms/${proposal._id}` }));
  }
  return results;
}

export async function runBandBalanceUpdates({ asOf = new Date(), preview = false } = {}) {
  if (mongoose.connection.readyState !== 1) return { enabled: false, reason: 'database_unavailable' };
  const settings = await collection('bandpaymentsettings').findOne({ _id: 'balance-notices' });
  if (!preview && settings?.enabled !== true) return { enabled: false, sent: 0 };
  const today = DateTime.fromJSDate(new Date(asOf), { zone: 'Europe/London' }).toISODate();
  const pastStates = await collection('bandpaymentnoticestate').find({ wasOverdue: true }).project({ bookingId: 1 }).limit(1000).toArray();
  const rows = await collection('bookingboarditems').find({ $or: [{ eventDateISO: { $gte: today }, invoiceDueDateISO: { $lt: today, $gt: '' } }, { _id: { $in: pastStates.map(s => s.bookingId) } }] }).maxTimeMS(10000).limit(1000).toArray();
  const output = [];
  for (const row of rows) {
    if (await collection('bookingboarditems').countDocuments({ bookingRef: row.bookingRef }, { limit: 2 }) > 1) continue;
    const context = await bandConsentContext(row);
    for (const person of context.recipients) {
      const stateId = `${row._id}:${person.musicianId}`;
      const last = await collection('bandpaymentnoticestate').findOne({ _id: stateId });
      if (last?.blocked) { output.push({ bookingId: String(row._id), bookingRef: row.bookingRef, name: person.name, state: 'delivery_needs_checking' }); continue; }
      const latest = await collection('bookingboarditems').findOne({ _id: row._id });
      if (!latest || !(await bandConsentContext(latest)).recipients.some(m => m.musicianId === person.musicianId)) continue;
      const message = nextBandBalanceUpdate(latest, last, asOf);
      if (!message) continue;
      if (preview) output.push({ bookingId: String(row._id), bookingRef: row.bookingRef, eventDate: row.eventDateISO, name: person.name, ...message });
      else output.push(await sendBandMessageOnce(`balance:${stateId}:${message.dueDate}:${message.kind}:${message.day}`, person, message, { _id: stateId, bookingId: row._id, musicianId: person.musicianId, kind: message.kind, dueDate: message.dueDate }));
    }
  }
  return { enabled: settings?.enabled === true, preview, results: output, sent: output.filter(r => r.state === 'sent').length };
}

export async function recordBandPaymentVote(proposalId, musicianId, decision, { proposals = collection('bandpaymentproposals'), view = proposalView } = {}) {
  if (!['accept', 'decline'].includes(decision)) throw new Error('Choose accept or decline.');
  const proposal = await proposals.findOne({ _id: objectId(proposalId) });
  if (!proposal || !proposal.participantIds.includes(String(musicianId))) throw new Error('This payment proposal is not addressed to your musician account.');
  const current = await view(proposal);
  if (current.decision.state !== 'pending') throw new Error('This proposal is no longer open, or the band allocation has changed.');
  const result = await proposals.updateOne({ _id: proposal._id, active: true, [`votes.${musicianId}`]: { $exists: false } }, { $set: { [`votes.${musicianId}`]: { decision, at: new Date() } } });
  if (!result.modifiedCount) throw new Error('Your decision has already been recorded.');
  return view(await proposals.findOne({ _id: proposal._id }));
}
