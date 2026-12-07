import express from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import authUser from '../middleware/auth.js';
import { canModerateOriginals } from '../services/originalsPolicyService.js';
import cloudinary from '../config/cloudinary.js';
import Musician from '../models/musicianModel.js';
import Application from '../models/deputyRecruitmentApplicationModel.js';
import { BAND_SALSA_CAMPAIGN as campaign, validateRecruitmentApplication, uniqueProfileMatch } from '../services/deputyRecruitment.js';

export function createDeputyRecruitmentRouter({ Applications = Application, Musicians = Musician, imageUploader = cloudinary.uploader } = {}) {
const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 20, fieldSize: 16000 } }).single('photo');
const attempts = new Map();
const rateLimit = (req, res, next) => {
  const now = Date.now();
  for (const [key, record] of attempts) if (record.until < now) attempts.delete(key);
  const key = crypto.createHash('sha256').update(req.ip || req.socket?.remoteAddress || 'unknown').digest('hex');
  const record = attempts.get(key) || { until: now + 15 * 60 * 1000, count: 0 };
  if (record.count >= 12 || (!attempts.has(key) && attempts.size >= 10000)) return res.status(429).json({ success: false, message: 'Please try again in 15 minutes.' });
  record.count++; attempts.set(key, record); next();
};
router.param('campaignKey', (req, res, next, key) => key === campaign.key ? next() : res.status(404).json({ success: false, message: 'Recruitment campaign not found.' }));
router.get('/campaigns/:campaignKey', (_req, res) => res.json({ success: true, campaign }));
router.post('/campaigns/:campaignKey/applications', rateLimit, (req, res, next) => upload(req, res, error => error ? res.status(400).json({ success: false, message: error.code === 'LIMIT_FILE_SIZE' ? 'Your photo must be no larger than 5 MB.' : 'Upload one JPEG, PNG or WebP photo.' }) : next()), async (req, res) => {
  let uploaded;
  try {
    if (req.body.website) return res.status(400).json({ success: false, message: 'Unable to submit this application.' });
    const { data, errors } = validateRecruitmentApplication(req.body, req.file);
    if (errors.length) return res.status(400).json({ success: false, message: errors.join(' '), errors });
    await Applications.init();
    // Idempotent submissions do not overwrite an earlier application or create profiles.
    const existing = await Applications.exists({ campaignKey: campaign.key, email: data.email });
    if (existing) return res.json({ success: true, message: 'Your application for Band Salsa is already recorded. Email hello@thesupremecollective.co.uk if you need to change it.' });
    const matches = await Musicians.find({ profileDeletedAt: null, privateTestProfile: { $ne: true }, mergedIntoMusicianId: null, $or: [{ email: data.email }, { 'basicInfo.email': data.email }, { mergedProfileEmails: data.email }] }).select('_id').limit(3).lean();
    uploaded = await new Promise((resolve, reject) => {
      const stream = imageUploader.upload_stream({ folder: 'deputy-recruitment', resource_type: 'image', allowed_formats: ['jpg', 'jpeg', 'png', 'webp'], transformation: [{ width: 1200, height: 1200, crop: 'limit' }] }, (error, result) => error ? reject(error) : resolve(result));
      stream.end(req.file.buffer);
    });
    const { consent, ...fields } = data;
    await Applications.create({ ...fields, campaignKey: campaign.key, actId: campaign.actId, photoUrl: uploaded.secure_url, photoPublicId: uploaded.public_id, suggestedMusicianId: uniqueProfileMatch(matches), ambiguousProfileMatch: matches.length > 1, consentAt: new Date() });
    return res.status(201).json({ success: true, message: 'Thanks — your Band Salsa deputy application is ready for review. We will contact you if there is a suitable next step.' });
  } catch (error) {
    if (uploaded?.public_id) await imageUploader.destroy(uploaded.public_id).catch(() => {});
    if (error.code === 11000) return res.json({ success: true, message: 'Your Band Salsa application is already recorded.' });
    console.error('Deputy recruitment submission failed', { name: error.name, code: error.code });
    return res.status(500).json({ success: false, message: 'We could not save your application. Please try again.' });
  }
});

router.use(authUser);
router.use((req, res, next) => canModerateOriginals(req.user) ? next() : res.status(403).json({ success: false, message: 'Staff access required.' }));
router.get('/campaigns/:campaignKey/applications', async (_req, res) => {
  try {
    const applications = await Applications.find({ campaignKey: campaign.key }).sort({ createdAt: -1 }).limit(500).lean();
    const ids = applications.map(a => a.suggestedMusicianId).filter(Boolean);
    const profiles = await Musicians.find({ _id: { $in: ids }, profileDeletedAt: null }).select('firstName lastName musicianSlug').lean();
    const byId = new Map(profiles.map(p => [String(p._id), p]));
    res.json({ success: true, applications: applications.map(a => ({ ...a, suggestedProfile: byId.get(String(a.suggestedMusicianId)) || null })) });
  } catch { res.status(500).json({ success: false, message: 'Could not load recruitment applications.' }); }
});
router.patch('/campaigns/:campaignKey/applications/:id', async (req, res) => {
  if (!/^[a-f0-9]{24}$/i.test(req.params.id) || !['new', 'shortlisted', 'dismissed'].includes(req.body.status)) return res.status(400).json({ success: false, message: 'Invalid application or review status.' });
  try {
    const app = await Applications.findOneAndUpdate({ _id: req.params.id, campaignKey: campaign.key }, { $set: { status: req.body.status, reviewNotes: String(req.body.reviewNotes || '').slice(0, 3000), reviewedAt: new Date() } }, { new: true });
    if (!app) return res.status(404).json({ success: false, message: 'Application not found.' });
    res.json({ success: true });
  } catch { res.status(500).json({ success: false, message: 'Could not save review.' }); }
});
return router;
}
export default createDeputyRecruitmentRouter();
