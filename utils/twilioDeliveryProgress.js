// Delivery callbacks can arrive out of order. A late `sent` event must not
// overwrite a provider-confirmed failure, delivered message or read receipt.
const ranks = { accepted: 0, queued: 0, scheduled: 0, sending: 1, sent: 2, delivered: 3, read: 4, undelivered: 3, failed: 3, canceled: 3 };
export function deliveryProgressFilter(field, incoming) {
  const rank = ranks[incoming];
  if (rank === undefined) return null;
  const blocked = Object.keys(ranks).filter(status => ranks[status] > rank);
  // Success and failure are mutually terminal for the same provider SID.
  if (['delivered', 'read'].includes(incoming)) blocked.push('failed', 'undelivered', 'canceled');
  if (['failed', 'undelivered', 'canceled'].includes(incoming)) blocked.push('delivered', 'read');
  return { [field]: { $nin: [...new Set(blocked)] } };
}
