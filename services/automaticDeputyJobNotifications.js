import Job from '../models/deputyJobModel.js';
import { notifyMusiciansAboutDeputyJob } from './deputyJobNotifier.js';
import { excludedFromDeputyJob } from '../utils/deputyJobVisibility.js';

// Posting and sending are separate durable steps. Never infer delivery merely
// from an open advert, and never replay an interrupted batch automatically.
export async function deliverAutomaticDeputyJobNotifications() {
  const due = await Job.find({ status: 'open', automaticNotificationState: 'pending' }).limit(5).lean();
  const results = [];
  for (const candidate of due) {
    const job = await Job.findOneAndUpdate({ _id: candidate._id, status: 'open', automaticNotificationState: 'pending' },
      { $set: { automaticNotificationState: 'sending', automaticNotificationError: '' } }, { new: true });
    if (!job) continue;
    try {
      const { getMatchedMusiciansForJob } = await import('../controllers/deputyJobController.js');
      const already = new Set([...(job.notifiedMusicianIds || []).map(String),
        ...(job.directOfferRecipients || []).map(r => String(r.musicianId))]);
      const seen = new Set();
      const musicians = (await getMatchedMusiciansForJob(job)).filter(m => {
        const id = String(m._id || m.id), email = String(m.email || '').trim().toLowerCase();
        if (already.has(id) || seen.has(email) || excludedFromDeputyJob(job, { id })) return false;
        seen.add(email); return true;
      });
      await Job.updateOne({_id:job._id},{$set:{matchedMusicianIds:job.matchedMusicianIds,matchedMusicians:job.matchedMusicians,matchedCount:job.matchedCount}});
      await notifyMusiciansAboutDeputyJob({ job, musicians, onResult: async row => {
        await Job.updateOne({ _id: job._id }, { $push: { notifications: row },
          ...(row.status === 'sent' ? { $addToSet: { notifiedMusicianIds: row.musicianId }, $inc: { notifiedCount: 1 } } : {}) });
      } });
      await Job.updateOne({ _id: job._id }, { $set: { automaticNotificationState: 'completed' } });
      results.push({ jobId: String(job._id), matched: musicians.length });
    } catch (error) {
      await Job.updateOne({ _id: job._id }, { $set: { automaticNotificationState: 'review_required', automaticNotificationError: error.message } });
      results.push({ jobId: String(job._id), error: error.message });
    }
  }
  return results;
}
