import express from 'express';
import Preferences from '../models/venueEmailPreferenceModel.js';
import { verifyVenuePreferencesToken, validateVenuePreferences } from '../services/venueEmailPreferences.js';
const router = express.Router();
router.get('/', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const emailHash = verifyVenuePreferencesToken(req.query.token);
    const row = await Preferences.findOne({ emailHash }).lean();
    res.json({ success: true, preferences: { recommendedSupplier: row?.recommendedSupplier !== false, venueUpdates: row?.venueUpdates !== false } });
  } catch { res.status(400).json({ success: false, message: 'This preferences link is not valid. Please use the link in your latest venue email.' }); }
});
router.post('/', express.json({ limit: '4kb' }), async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const emailHash = verifyVenuePreferencesToken(req.body.token);
    const preferences = validateVenuePreferences(req.body.preferences);
    await Preferences.findOneAndUpdate({ emailHash }, { $set: preferences }, { upsert: true, runValidators: true });
    res.json({ success: true, preferences });
  } catch { res.status(400).json({ success: false, message: 'Could not save these preferences. Please check the link and try again.' }); }
});
export default router;
