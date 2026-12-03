import express from 'express';
import mongoose from 'mongoose';
import { DateTime } from 'luxon';
import { buildMusicianPaymentPlan } from '../services/musicianPaymentPlanService.js';

const router = express.Router();
const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Mounted beneath /api/finance, whose staff authentication runs before parsing.
router.get('/', async (req, res) => {
  try {
    const month = String(req.query.month || DateTime.now().setZone('Europe/London').toFormat('yyyy-MM'));
    if (!/^\d{4}-\d{2}$/.test(month)) return res.status(400).json({ message: 'Choose a valid month.' });
    const start = DateTime.fromISO(`${month}-01`, { zone: 'Europe/London' });
    if (!start.isValid) return res.status(400).json({ message: 'Choose a valid month.' });
    const bookings = await mongoose.connection.collection('bookingboarditems').find({ eventDateISO: { $gte: start.toISODate(), $lte: start.endOf('month').toISODate() } }).project({ bookingRef: 1, eventDateISO: 1, status: 1, bookingStatus: 1, cancelled: 1, cancelledAt: 1, assignedMusicians: 1, 'bookingDetails.assignedMusicians': 1, payments: 1 }).maxTimeMS(10000).limit(2000).toArray();
    const members = bookings.flatMap(b => b.assignedMusicians?.length ? b.assignedMusicians : b.bookingDetails?.assignedMusicians || []);
    const ids = [...new Set(members.map(m => String(m.musicianId || '')).filter(id => mongoose.isValidObjectId(id)))].map(id => new mongoose.Types.ObjectId(id));
    const emails = [...new Set(members.map(m => String(m.email || '').trim().toLowerCase()).filter(Boolean))];
    const query = { $or: [{ _id: { $in: ids } }, { mergedProfileIds: { $in: ids.map(String) } }, ...emails.map(email => ({ email: new RegExp(`^${escapeRegex(email)}$`, 'i') }))] };
    const musicians = await mongoose.connection.collection('musicians').find(query).project({ firstName: 1, lastName: 1, email: 1, mergedProfileIds: 1, mergedProfileEmails: 1, mergedIntoMusicianId: 1, privateTestProfile: 1, profileDeletedAt: 1, bank_account: 1 }).maxTimeMS(10000).toArray();
    const refs = bookings.map(b => b.bookingRef).filter(Boolean);
    const duplicates = refs.length ? await mongoose.connection.collection('bookingboarditems').aggregate([{ $match: { bookingRef: { $in: refs } } }, { $group: { _id: '$bookingRef', count: { $sum: 1 } } }, { $match: { count: { $gt: 1 } } }], { maxTimeMS: 10000 }).toArray() : [];
    const result = buildMusicianPaymentPlan({ bookings, musicians, duplicateRefs: duplicates.map(d => d._id), activationDate: process.env.MUSICIAN_PAYMENTS_ACTIVATION_DATE || '', warningHours: Number(process.env.BAND_UNPAID_BALANCE_NOTICE_HOURS) || 48 });
    res.set('Cache-Control', 'private, no-store');
    return res.json({ ...result, month, noticeTimingConfirmed: Boolean(process.env.BAND_UNPAID_BALANCE_NOTICE_HOURS) });
  } catch (error) {
    console.error('Could not build musician payment plan:', error.message);
    return res.status(500).json({ message: 'Could not load the musician payment plan.' });
  }
});
export default router;
