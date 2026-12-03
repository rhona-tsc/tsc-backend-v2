import express from 'express';
import mongoose from 'mongoose';
import musicianAuth from '../middleware/musicianAuth.js';
import { proposalView, recordBandPaymentVote } from '../services/bandPaymentWorkflowService.js';
const router = express.Router();
router.use(musicianAuth);
const forMusician = (view, id) => ({ _id: view._id, kind: view.kind, bookingRef: view.bookingRef, eventDate: view.eventDate, originalDueDate: view.originalDueDate, proposedPaymentDate: view.proposedPaymentDate, clientMessage: view.clientMessage, decision: view.decision, ownDecision: view.votes?.[id]?.decision || 'pending' });
router.get('/:id', async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Payment proposal not found.' });
    const proposal = await mongoose.connection.db.collection('bandpaymentproposals').findOne({ _id: new mongoose.Types.ObjectId(req.params.id) });
    if (!proposal?.participantIds.includes(String(req.userId))) return res.status(404).json({ message: 'This proposal is not addressed to your musician account.' });
    res.set('Cache-Control', 'private, no-store');
    return res.json(forMusician(await proposalView(proposal), String(req.userId)));
  } catch { return res.status(500).json({ message: 'Could not load the payment proposal.' }); }
});
router.post('/:id/decision', async (req, res) => {
  try { return res.json(forMusician(await recordBandPaymentVote(req.params.id, String(req.userId), req.body.decision), String(req.userId))); }
  catch (error) { return res.status(409).json({ message: error.message }); }
});
export default router;
