import express from 'express';
import mongoose from 'mongoose';
import requireAdminDashboard from '../middleware/requireAdminDashboard.js';
import { createActVideoRevisionService } from '../services/actVideoRevision.js';

export function createActVideoRevisionRouter({ service = createActVideoRevisionService(), adminAuth = requireAdminDashboard } = {}) {
  const router = express.Router();
  const handler = action => async (req, res) => {
    try {
      if (req.params.id && !mongoose.isValidObjectId(req.params.id)) return res.status(400).json({ success: false, message: 'Invalid submission.' });
      res.set('Cache-Control', 'no-store');
      return res.json({ success: true, ...await action(req) });
    } catch (error) {
      return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : 'The request could not be completed. Please try again.' });
    }
  };
  router.get('/video-revision-capabilities', adminAuth, (_req, res) => res.json({ success: true, videoRevisions: true, musicianTransfers: true }));
  router.post('/video-revision-preview/:id', adminAuth, handler(req => service.preview(req.params.id, req.body?.note)));
  router.post('/request-video-revision/:id', adminAuth, handler(req => service.request(req.params.id, req.body || {})));
  // The private, expiring link can update video links only; it cannot approve an act.
  router.get('/video-revision/:token', handler(req => service.get(req.params.token)));
  router.post('/video-revision/:token', handler(req => service.submit(req.params.token, req.body?.videoLinks)));
  return router;
}
