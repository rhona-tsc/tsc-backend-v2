import express from 'express';
import mongoose from 'mongoose';
import { DateTime } from 'luxon';
import { readPaymentExpectation } from '../utils/bookingPaymentExpectation.js';
import { buildMusicianPaymentPlan } from '../services/musicianPaymentPlanService.js';
import { createPaymentTermsProposal, createMusicianTermsProposal, applyClientPaymentAgreement, invitePaymentTermsParticipants, proposalView, runBandBalanceUpdates } from '../services/bandPaymentWorkflowService.js';
import { tellerooFinanceView, checkTellerooConnection, linkTellerooRecipient } from '../services/tellerooPaymentService.js';
import { starlingSettings, starlingFinanceView, saveStarlingSettings, saveStarlingPayee, createStarlingBatch, downloadStarlingBatch, confirmStarlingPayment, voidStarlingBatch, voidStarlingEntry, reconcileStarlingLegacy } from '../services/starlingBatchService.js';

const router = express.Router();
const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const requestedMonth = query => {
  const month = String(query.month || DateTime.now().setZone('Europe/London').toFormat('yyyy-MM'));
  const start = DateTime.fromISO(`${month}-01`, { zone: 'Europe/London' });
  return /^\d{4}-\d{2}$/.test(month) && start.isValid ? { month, start } : null;
};

// Mounted beneath /api/finance, whose staff authentication runs before parsing.
router.get('/', async (req, res) => {
  try {
    const selected = requestedMonth(req.query);
    if (!selected) return res.status(400).json({ message: 'Choose a valid month.' });
    const { month, start } = selected;
    const bookings = await mongoose.connection.collection('bookingboarditems').find({ eventDateISO: { $gte: start.toISODate(), $lte: start.endOf('month').toISODate() } }).project({ bookingRef: 1, clientFirstNames: 1, bookerName: 1, agent: 1, importMetadata: 1, agreedClientPaymentDateISO: 1, musicianPaymentAgreement: 1, eventDateISO: 1, invoiceDueDateISO: 1, paymentExpectation: 1, bandSize: 1, lineupSlots: 1, status: 1, bookingStatus: 1, cancelled: 1, cancelledAt: 1, cancellation: 1, balancePaid: 1, balancePaymentReceived: 1, invoicePaid: 1, assignedMusicians: 1, 'bookingDetails.assignedMusicians': 1, payments: 1 }).maxTimeMS(10000).limit(2000).toArray();
    const members = bookings.flatMap(b => b.assignedMusicians?.length ? b.assignedMusicians : b.bookingDetails?.assignedMusicians || []);
    const ids = [...new Set(members.map(m => String(m.musicianId || '')).filter(id => mongoose.isValidObjectId(id)))].map(id => new mongoose.Types.ObjectId(id));
    const emails = [...new Set(members.map(m => String(m.email || '').trim().toLowerCase()).filter(Boolean))];
    const query = { $or: [{ _id: { $in: ids } }, { mergedProfileIds: { $in: ids.map(String) } }, ...emails.map(email => ({ email: new RegExp(`^${escapeRegex(email)}$`, 'i') }))] };
    const musicians = await mongoose.connection.collection('musicians').find(query).project({ firstName: 1, lastName: 1, email: 1, mergedProfileIds: 1, mergedProfileEmails: 1, mergedIntoMusicianId: 1, privateTestProfile: 1, profileDeletedAt: 1, bank_account: 1 }).maxTimeMS(10000).toArray();
    const refs = bookings.map(b => b.bookingRef).filter(Boolean);
    const duplicates = refs.length ? await mongoose.connection.collection('bookingboarditems').aggregate([{ $match: { bookingRef: { $in: refs } } }, { $group: { _id: '$bookingRef', count: { $sum: 1 } } }, { $match: { count: { $gt: 1 } } }], { maxTimeMS: 10000 }).toArray() : [];
    const settings = await starlingSettings();
    const result = buildMusicianPaymentPlan({ bookings, musicians, duplicateRefs: duplicates.map(d => d._id), activationDate: settings.activationDate });
    const [preferences, proposals, starling] = await Promise.all([
      mongoose.connection.collection('bandpaymentsettings').findOne({ _id: 'balance-notices' }),
      mongoose.connection.collection('bandpaymentproposals').find({ bookingId: { $in: bookings.map(b => b._id) } }).sort({ createdAt: -1 }).limit(100).toArray(),
      starlingFinanceView(musicians),
    ]);
    res.set('Cache-Control', 'private, no-store');
    return res.json({ ...result, payments: result.payments.map(item => starling.outstanding.find(p => p.key === item.key) || item), starling, noticesEnabled: preferences?.enabled === true, proposals: await Promise.all(proposals.map(proposalView)), month, noticeTimingConfirmed: true, bookings: bookings.map(b => ({ _id: String(b._id), bookingRef: b.bookingRef, clientName: b.clientFirstNames || b.bookerName, eventDate: b.eventDateISO, invoiceDueDate: b.invoiceDueDateISO, paymentExpectation: b.paymentExpectation })) });
  } catch (error) {
    console.error('Could not build musician payment plan:', error.message);
    return res.status(500).json({ message: 'Could not load the musician payment plan.' });
  }
});
router.get('/notification-previews', async (req, res) => {
  const selected = requestedMonth(req.query);
  if (!selected) return res.status(400).json({ message: 'Choose a valid month.' });
  const { start } = selected;
  try {
    const bookings = await mongoose.connection.collection('bookingboarditems').find({
      eventDateISO: { $gte: start.toISODate(), $lte: start.endOf('month').toISODate() },
    }).project({ _id: 1 }).maxTimeMS(10000).limit(1000).toArray();
    const notices = await runBandBalanceUpdates({ preview: true, bookingIds: bookings.map(booking => booking._id) });
    res.set('Cache-Control', 'private, no-store');
    return res.json({ notices: notices.results || [] });
  } catch (error) {
    console.error('Could not preview musician payment notices:', error.message);
    return res.status(500).json({ message: 'Could not load the band notice previews.' });
  }
});
const starlingAction = fn => async (req, res) => { try { return await fn(req, res); } catch (error) { return res.status(409).json({ message: error.message }); } };
router.put('/bookings/:id/payment-expectation', async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ message: 'Choose a valid booking.' });
  const expectation = readPaymentExpectation(req.body);
  if (!expectation) return res.status(400).json({ message: 'Choose who gave the update and enter a valid expected date or range.' });
  try {
    const result = await mongoose.connection.collection('bookingboarditems').updateOne(
      { _id: new mongoose.Types.ObjectId(req.params.id) },
      { $set: { paymentExpectation: { ...expectation, recordedAt: new Date(), recordedBy: req.user.email } } },
    );
    if (!result.matchedCount) return res.status(404).json({ message: 'Booking not found.' });
    return res.json({ saved: true });
  } catch {
    return res.status(500).json({ message: 'Could not save the payment update.' });
  }
});
router.put('/starling/settings', starlingAction(async (req, res) => res.json(await saveStarlingSettings(req.body, req.user.email))));
router.put('/starling/payees/:id', starlingAction(async (req, res) => res.json(await saveStarlingPayee(req.params.id, req.body, req.user.email))));
router.post('/starling/legacy/:bookingId/:musicianId', starlingAction(async (req, res) => res.json(await reconcileStarlingLegacy(req.params.bookingId, req.params.musicianId, req.body, req.user.email))));
router.post('/starling/batches', starlingAction(async (req, res) => res.json(await createStarlingBatch(req.body.keys, req.user.email))));
router.get('/starling/batches/:id/file', starlingAction(async (req, res) => {
  const result = await downloadStarlingBatch(req.params.id);
  res.set({ 'Cache-Control': 'private, no-store', 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="tsc-starling-${result.runDate}-${req.params.id}.csv"` });
  return res.send(result.csv);
}));
router.post('/starling/batches/:id/confirm', starlingAction(async (req, res) => res.json(await confirmStarlingPayment(req.params.id, req.body.key, req.body, req.user.email))));
router.post('/starling/batches/:id/confirm-selected', starlingAction(async (req, res) => {
  if (!Array.isArray(req.body.keys) || !req.body.keys.length || req.body.keys.length > 250 || new Set(req.body.keys).size !== req.body.keys.length) throw new Error('Choose the payments confirmed as sent by the bank.');
  for (const key of req.body.keys) await confirmStarlingPayment(req.params.id, key, req.body, req.user.email);
  return res.json({ confirmed: req.body.keys.length });
}));
router.post('/starling/batches/:id/void', starlingAction(async (req, res) => res.json(await voidStarlingBatch(req.params.id, req.body, req.user.email))));
router.post('/starling/batches/:id/void-entry', starlingAction(async (req, res) => res.json(await voidStarlingEntry(req.params.id, req.body.key, req.body, req.user.email))));
router.post('/starling/funds/:id', starlingAction(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id) || typeof req.body.received !== 'boolean' || !String(req.body.reference || '').trim()) throw new Error('Confirm performance funds reached TSC’s bank account and enter the bank reference.');
  const result = await mongoose.connection.db.collection('bookingboarditems').updateOne({ _id: new mongoose.Types.ObjectId(req.params.id) }, { $set: { 'payments.performanceFundsReceived': req.body.received, 'payments.performanceFundsReceivedAt': req.body.received ? new Date() : null, 'payments.performanceFundsReceiptReference': String(req.body.reference).slice(0, 200), 'payments.performanceFundsReceiptRecordedBy': req.user.email }, $push: { 'payments.performanceFundsReceiptHistory': { received: req.body.received, at: new Date(), reference: String(req.body.reference).slice(0, 200), recordedBy: req.user.email } } });
  if (!result.matchedCount) throw new Error('Booking not found.');
  return res.json({ recorded: true });
}));
router.post('/telleroo/check', async (req, res) => {
  try { return res.json(await checkTellerooConnection()); }
  catch (error) { return res.status(400).json({ message: error.message }); }
});
router.put('/telleroo/recipients/:musicianId', async (req, res) => {
  try { return res.json(await linkTellerooRecipient({ musicianId: req.params.musicianId, recipientId: req.body.recipientId, verified: req.body.verified, actor: req.user.email })); }
  catch (error) { return res.status(400).json({ message: error.message }); }
});
router.put('/notifications', async (req, res) => {
  try {
  if (typeof req.body.enabled !== 'boolean') return res.status(400).json({ message: 'Choose whether band balance notices are enabled.' });
  await mongoose.connection.db.collection('bandpaymentsettings').updateOne({ _id: 'balance-notices' }, { $set: { enabled: req.body.enabled, cadence: 'overdue-weekly-daily-final-week-paid', updatedAt: new Date(), updatedBy: req.user.email } }, { upsert: true });
  return res.json({ enabled: req.body.enabled });
  } catch { return res.status(500).json({ message: 'Could not update band notifications.' }); }
});
router.post('/proposals', async (req, res) => {
  try { return res.json(await createPaymentTermsProposal({ ...req.body, createdBy: req.user.email })); }
  catch (error) { return res.status(400).json({ message: error.message }); }
});
router.post('/musician-terms', starlingAction(async (req, res) => res.json(await createMusicianTermsProposal({ bookingId: req.body.bookingId, createdBy: req.user.email }))));
router.post('/proposals/:id/apply', starlingAction(async (req, res) => res.json(await applyClientPaymentAgreement(req.params.id, req.user.email, req.body.clientAccepted))));
router.post('/proposals/:id/invite', async (req, res) => {
  try { return res.json({ results: await invitePaymentTermsParticipants(req.params.id) }); }
  catch (error) { return res.status(400).json({ message: error.message }); }
});
router.get('/proposals/:id/client-draft', async (req, res) => {
  try {
  if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Proposal not found.' });
  const proposal = await mongoose.connection.db.collection('bandpaymentproposals').findOne({ _id: new mongoose.Types.ObjectId(req.params.id) });
  if (!proposal) return res.status(404).json({ message: 'Proposal not found.' });
  const view = await proposalView(proposal);
  if (!view.clientDraft) return res.status(409).json({ message: 'Every band member must decide before an acceptance can be prepared. Any refusal blocks acceptance.' });
  return res.json({ decision: view.decision, draft: view.clientDraft });
  } catch { return res.status(500).json({ message: 'Could not prepare the client reply.' }); }
});
export default router;
