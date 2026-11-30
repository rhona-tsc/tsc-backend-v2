export const originalTakeStems = take => Array.isArray(take.stemAssetIds) ? take.stemAssetIds : take.stemAssetId ? [take.stemAssetId] : [];
export const originalTakeAssetIds = takes => takes.flatMap(take => [...originalTakeStems(take), ...(take.mixdownAssetId ? [take.mixdownAssetId] : []), ...(take.wetStemAssetId ? [take.wetStemAssetId] : [])]);
// Listening mixes remain valid optional references, but new contributions can
// be reviewed against the project stems directly in the browser.
export const originalTakeNeedsListeningMix = () => false;
export const originalTakeKindsValid = (takes, assets, { listeningMixRequired = true } = {}) => {
  const kinds = new Map(assets.map(asset => [String(asset._id), asset.kind]));
  const allStems = takes.flatMap(take => [...originalTakeStems(take), ...(take.wetStemAssetId ? [take.wetStemAssetId] : [])]);
  if (!takes.length || takes.length > 4 || allStems.length > 24 || new Set(allStems.map(String)).size !== allStems.length) return false;
  return takes.every(take => {
    if (take.groupedContribution !== undefined && typeof take.groupedContribution !== 'boolean') return false;
    if (take.effects !== undefined && !['with_effects', 'without_effects', 'not_specified'].includes(take.effects)) return false;
    if (take.stemAssetIds !== undefined && !Array.isArray(take.stemAssetIds)) return false;
    const stems = originalTakeStems(take).map(String);
    const mixId = String(take.mixdownAssetId || '');
    const mixValid = mixId ? (kinds.get(mixId) === 'take_mixdown' || (take.groupedContribution === true && kinds.get(mixId) === 'take_stem')) && !allStems.map(String).includes(mixId) : !listeningMixRequired && stems.length === 1 && !take.groupedContribution;
    return stems.length >= 1 && stems.length + (take.wetStemAssetId ? 1 : 0) <= 24 && new Set(stems).size === stems.length && stems.includes(String(take.stemAssetId)) && stems.every(id => kinds.get(id) === 'take_stem') && mixValid && (!take.wetStemAssetId || (!stems.includes(String(take.wetStemAssetId)) && kinds.get(String(take.wetStemAssetId)) === 'take_stem'));
  });
};
