import { originalTakeAssetIds } from './originalsTakeFilesService.js';

const id = value => String(value?._id || value || '');
export function selectedOriginalTakes(submission) {
  return (submission.takes || []).filter(take => submission.selectionMode === 'whole_take'
    ? id(take._id) === id(submission.selectedTakeId)
    : (submission.selectedRanges || []).some(range => id(range.takeId) === id(take._id)));
}
export function validateOriginalRecordingSelection(submission, ids) {
  const allowed = new Set(originalTakeAssetIds(selectedOriginalTakes(submission)).map(id));
  if (!Array.isArray(ids) || !ids.length || ids.length > 28 || new Set(ids.map(id)).size !== ids.length
    || ids.some(value => typeof value !== 'string' || !/^[a-f0-9]{24}$/i.test(value) || !allowed.has(value))) {
    throw Object.assign(new Error('Choose at least one recording reference file from the approved take or sections.'), { status: 400 });
  }
  return ids;
}
