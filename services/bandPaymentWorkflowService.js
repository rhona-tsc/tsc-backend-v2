import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';
import { DateTime } from 'luxon';
import { confirmedRoster } from '../utils/performanceRoster.js';
import { findMusicianByIdOrSlug } from './musicianIdentityService.js';
import { nextBandBalanceUpdate, bandNoticeForRecipient, paymentTermsDecision, paymentTermsClientDraft, paymentTermsRoster } from './bandPaymentTermsPolicy.js';
import { sendEmail } from '../utils/sendEmail.js';
import { MONDAY_PAYMENT_TERMS, MONDAY_PAYMENT_TERMS_VERSION } from '../utils/musicianPaymentTerms.js';
import { isPayeMusician } from '../utils/musicianPayrollClassification.js';
import { buildMusicianPaymentEmailHtml, buildTscEmailFooterText } from '../utils/tscEmailBranding.js';

const db = () => mongoose.connection.db;
const collection = name => db().collection(name);
const objectId = value => mongoose.isValidObjectId(value) ? new mongoose.Types.ObjectId(value) : null;
const rawRoster = booking => booking.assignedMusicians?.length ? booking.assignedMusicians : booking.bookingDetails?.assignedMusicians || [];

async function ensureProposalIndexes() {
  const proposals = collection('bandpaymentproposals');
  await proposals.updateMany({ kind: { $exists: false } }, { $set: { kind: 'client_payment_extension' } });
  await proposals.createIndex({ bookingId: 1, kind: 1 }, { unique: true, partialFilterExpression: { active: true } });
  const indexes = await proposals.listIndexes().toArray();
  const old = indexes.find(i => i.unique && i.key?.bookingId === 1 && Object.keys(i.key).length === 1 && i.partialFilterExpression?.active === true);
  if (old) { try { await proposals.dropIndex(old.name); } catch (error) { if (error.codeName !== 'IndexNotFound') throw error; } }
}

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
  proposal.kind = 'client_payment_extension';
  await ensureProposalIndexes();
  await collection('bandpaymentproposals').updateMany({ bookingId: id, kind: proposal.kind, active: true }, { $set: { active: false, supersededAt: new Date() } });
  await collection('bandpaymentproposals').insertOne(proposal);
  return proposalView(proposal);
}

export async function createMusicianTermsProposal({ bookingId, createdBy }) {
  const booking = await collection('bookingboarditems').findOne({ _id: objectId(bookingId) });
  if (!booking) throw new Error('Booking not found.');
  const context = await bandConsentContext(booking);
  if (!context.complete) throw new Error('Confirm the complete allocation and each musician’s email before requesting agreement.');
  const people = context.recipients.filter(p => !isPayeMusician(p));
  if (!people.length) throw new Error('No contractor musicians need these payment terms. PAYE earnings remain separate.');
  const proposal = { _id: new mongoose.Types.ObjectId(), kind: 'musician_payment_terms', bookingId: booking._id, bookingRef: booking.bookingRef, eventDate: booking.eventDateISO, originalDueDate: booking.invoiceDueDateISO || '', proposedPaymentDate: '', clientMessage: MONDAY_PAYMENT_TERMS, termsVersion: MONDAY_PAYMENT_TERMS_VERSION, participantIds: people.map(p => p.musicianId).sort(), participants: people, votes: {}, active: true, createdAt: new Date(), createdBy };
  if (paymentTermsDecision(proposal, context.booking).state !== 'pending') throw new Error('This booking cannot receive a new payment-terms request.');
  await ensureProposalIndexes();
  await collection('bandpaymentproposals').updateMany({ bookingId: booking._id, kind: proposal.kind, active: true }, { $set: { active: false, supersededAt: new Date() } });
  await collection('bandpaymentproposals').insertOne(proposal);
  return proposalView(proposal);
}

export async function applyClientPaymentAgreement(id, actor, clientAccepted) {
  const proposal = await collection('bandpaymentproposals').findOne({ _id: objectId(id) });
  if (!proposal || proposal.kind === 'musician_payment_terms' || clientAccepted !== true) throw new Error('Confirm the client has accepted the band-approved payment date.');
  const view = await proposalView(proposal);
  if (!view.decision.canAccept) throw new Error('Fresh unanimous agreement from the complete current band is required.');
  const result = await collection('bookingboarditems').updateOne({ _id: proposal.bookingId, eventDateISO: proposal.eventDate, invoiceDueDateISO: proposal.originalDueDate }, { $set: { invoiceDueDateISO: proposal.proposedPaymentDate, agreedClientPaymentDateISO: proposal.proposedPaymentDate, clientPaymentAgreement: { proposalId: String(proposal._id), participantIds: proposal.participantIds, eventDate: proposal.eventDate, agreedAt: new Date(), recordedBy: actor } } });
  if (!result.modifiedCount) throw new Error('The booking changed. Refresh and obtain fresh consent.');
  return { recorded: true };
}

export async function sendBandMessageOnce(key, recipient, message, state = null, { events = collection('bandpaymentnoticeevents'), states = collection('bandpaymentnoticestate'), send = sendEmail } = {}) {
  try { await events.insertOne({ _id: key, musicianId: recipient.musicianId, bookingId: state?.bookingId || null, kind: state?.kind || 'consent', status: 'sending', createdAt: new Date(), subject: message.subject }); }
  catch (error) { if (error.code === 11000) return { musicianId: recipient.musicianId, state: 'already_recorded' }; throw error; }
  let sent;
  try {
    const firstName = String(recipient.name || '').trim().split(/\s+/)[0] || 'there';
    const text = state ? `Hi ${firstName},\n\n${message.body}\n\nWarmest wishes,\nRhona ✨` : message.body;
    const html = state ? buildMusicianPaymentEmailHtml({ title: 'An update on your gig payment', text }) : undefined;
    sent = await send({ to: recipient.email, subject: message.subject, text: state ? `${text}\n\n${buildTscEmailFooterText()}` : text, html, messageId: `<${randomUUID()}@thesupremecollective.co.uk>` });
  }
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
    results.push(await sendBandMessageOnce(`terms:${proposal._id}:${participant.musicianId}`, participant, { subject: `Your decision needed — payment proposal for ${proposal.bookingRef}`, body: `${proposal.kind === 'musician_payment_terms' ? 'Please review TSC’s proposed Monday payment terms. Your fee amount is unchanged. Payment timing only changes where you expressly agree.' : `The client proposes changing the payment date from ${proposal.originalDueDate} to ${proposal.proposedPaymentDate}. Every confirmed band member must agree before TSC accepts on the band’s behalf.`}\n\nExact proposal:\n${proposal.clientMessage}\n\nNo response does not count as agreement. Sign in to your own TSC account to accept or decline:\n${base}/payment-terms/${proposal._id}` }));
  }
  return results;
}

export async function runBandBalanceUpdates({ asOf = new Date(), preview = false, bookingIds } = {}) {
  if (mongoose.connection.readyState !== 1) return { enabled: false, reason: 'database_unavailable' };
  const settings = await collection('bandpaymentsettings').findOne({ _id: 'balance-notices' });
  if (!preview && settings?.enabled !== true) return { enabled: false, sent: 0 };
  const scoped = preview && Array.isArray(bookingIds);
  const pastQuery = { wasOverdue: true, ...(scoped ? { bookingId: { $in: bookingIds } } : {}) };
  const pastStates = await collection('bandpaymentnoticestate').find(pastQuery).project({ bookingId: 1 }).limit(1000).toArray();
  const rowQuery = {
    $or: [{ eventDateISO: { $gte: '2026-11-30' } }, { _id: { $in: pastStates.map(s => s.bookingId) } }],
    ...(scoped ? { _id: { $in: bookingIds } } : {}),
  };
  const rows = await collection('bookingboarditems').find(rowQuery).maxTimeMS(10000).limit(1000).toArray();
  const previewStates = preview ? new Map((await collection('bandpaymentnoticestate').find({ bookingId: { $in: rows.map(row => row._id) } }).toArray()).map(state => [state._id, state])) : null;
  const output = [];
  for (const row of rows) {
    if (await collection('bookingboarditems').countDocuments({ bookingRef: row.bookingRef }, { limit: 2 }) > 1) continue;
    const context = await bandConsentContext(row);
    for (const person of context.recipients) {
      const stateId = `${row._id}:${person.musicianId}`;
      const last = preview ? previewStates.get(stateId) : await collection('bandpaymentnoticestate').findOne({ _id: stateId });
      if (last?.blocked) { output.push({ bookingId: String(row._id), bookingRef: row.bookingRef, name: person.name, state: 'delivery_needs_checking' }); continue; }
      const latest = preview ? row : await collection('bookingboarditems').findOne({ _id: row._id });
      if (!latest || (!preview && !(await bandConsentContext(latest)).recipients.some(m => m.musicianId === person.musicianId))) continue;
      const message = bandNoticeForRecipient(nextBandBalanceUpdate(latest, last, asOf), person);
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
  const updated = await view(await proposals.findOne({ _id: proposal._id }));
  if (updated.kind === 'musician_payment_terms' && updated.decision.state === 'unanimous') {
    await collection('bookingboarditems').updateOne({ _id: updated.bookingId, eventDateISO: updated.eventDate }, { $set: { musicianPaymentAgreement: { proposalId: String(updated._id), version: updated.termsVersion, participantIds: updated.participantIds, eventDate: updated.eventDate, terms: updated.clientMessage, agreedAt: new Date() } } });
  }
  return updated;
}
