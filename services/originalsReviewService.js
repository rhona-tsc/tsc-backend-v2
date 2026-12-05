import { originalRecordingWindows } from './originalsRoundFairnessService.js';
export function originalReviewStatus(submissions = [], reservations = [], now = new Date()) {
  const pending = submissions.filter(item => item.state === 'submitted').map(item => [String(item._id), Number(item.revision || 1), ...(item.revisionSession?.id || item.revisionRequest?.id ? [item.revisionSession?.status || '', item.revisionRequest?.id || '', item.revisionRequest?.status || '', item.revisionRequest?.escalatedAt || ''] : [])]).sort((a, b) => a[0].localeCompare(b[0]));
  const windows = originalRecordingWindows(reservations, submissions, now).map(w => String(w.expiresAt)).sort();
  return { pendingCount: pending.length, signature: JSON.stringify([pending, windows]) };
}
