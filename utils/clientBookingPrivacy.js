// Band sheets are bearer links. Never include their keys or URLs in a client
// booking response, even when a caller returns an entire Mongoose document.
const bandOnlyKeys = new Set([
  'musicianPaymentNotice', 'musicianPaymentAgreement', 'clientPaymentAgreement',
  'bandSheetToken', 'bandSheetTokens', 'bandPdfUrl', 'bandShareUrl',
  'bandEventSheetUrl', 'eventSheetPdfUrl', 'bandTravelTickets',
]);
export const clientBookingResponse = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value, function (key, item) {
  if (bandOnlyKeys.has(key)) return undefined;
  if (key === 'pdfUrl' && ['bandSheetToken', 'answers', 'complete', 'bandPdfUrl'].some(field => field in this)) return undefined;
  if (typeof item === 'string' && /^https?:\/\/[^\s]+\/(?:api\/booking\/band-sheet|sheet)\//i.test(item)) return undefined;
  return item;
}));

export const clientEventSheetFields = sheet => Object.fromEntries(
  Object.entries(sheet || {}).filter(([key]) => ['answers', 'complete', 'submitted', 'scheduleTemplateVersion'].includes(key)),
);
