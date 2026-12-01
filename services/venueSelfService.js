import validator from 'validator';

export const venuePublicFields = ['name', 'address', 'postcode', 'county', 'website', 'publicDescription', 'publicEmail', 'publicPhone', 'enquiryUrl', 'googleMapsUrl', 'what3wordsUrl', 'photoAlt', 'photoSourceUrl', 'socialFacebook', 'socialInstagram', 'socialTikTok', 'socialYouTube', 'socialOther', 'parking'];
export const venueRoomFields = ['name', 'performanceArea', 'changingRoom', 'soundLimitations', 'soundLimiterDb', 'curfewAndCloseTime', 'paAndLighting', 'powerAndStage', 'capacity'];
const clean = value => String(value ?? '').trim();

export function validateVenueSubmission(changes) {
  if (Object.hasOwn(changes, 'name') && !clean(changes.name)) throw new Error('Please enter the venue name');
  for (const key of ['website', 'enquiryUrl', 'googleMapsUrl', 'what3wordsUrl', 'photoSourceUrl', 'socialFacebook', 'socialInstagram', 'socialTikTok', 'socialYouTube']) {
    if (changes[key] && !validator.isURL(changes[key], { protocols: ['https', 'http'], require_protocol: true, allow_protocol_relative_urls: false })) throw new Error(`Please enter a full https:// or http:// link for ${key}`);
  }
  if (changes.socialOther) {
    const urls = changes.socialOther.split('\n').map(x => x.trim()).filter(Boolean);
    if (urls.length > 5 || urls.some(url => !validator.isURL(url, { protocols: ['https', 'http'], require_protocol: true }))) throw new Error('Add up to five full https:// or http:// social links, one per line');
  }
  if (changes.publicEmail && !validator.isEmail(changes.publicEmail)) throw new Error('Please enter a valid public enquiries email');
}

// A secure venue-specific invitation grants editing access to that venue only.
// Operational contacts, visit history and original sources are never editable here.
export function publishVenueSubmission(venue, claim, changes, now = new Date()) {
  validateVenueSubmission(changes);
  for (const room of changes.rooms || []) {
    if (room._id && !(venue.rooms || []).some(existing => String(existing._id) === String(room._id))) throw new Error('A room no longer belongs to this listing. Please reopen your editing link');
  }
  claim.previousPublicSnapshot = Object.fromEntries(venuePublicFields.map(key => [key, venue[key] || '']));
  claim.previousPublicSnapshot.rooms = (venue.rooms || []).map(room => Object.fromEntries(['_id', ...venueRoomFields].map(key => [key, room[key] || ''])));
  for (const key of venuePublicFields) if (Object.hasOwn(changes, key)) venue[key] = changes[key];
  for (const proposed of changes.rooms || []) {
    const existing = (venue.rooms || []).find(room => proposed._id ? String(room._id) === String(proposed._id) : clean(room.name).toLowerCase() === clean(proposed.name).toLowerCase());
    if (existing) {
      for (const key of venueRoomFields) if (Object.hasOwn(proposed, key)) existing[key] = proposed[key];
    } else if (clean(proposed.name)) {
      venue.rooms.push(Object.fromEntries(venueRoomFields.map(key => [key, proposed[key] || ''])));
    }
  }
  if (claim.proposedPhotoUrl) {
    venue.photoUrl = claim.proposedPhotoUrl;
    venue.photoPublicId = claim.proposedPhotoPublicId;
  }
  venue.reviewStatus = 'reviewed';
  venue.lastVerifiedAt = now;
  venue.claimedAt = now;
  venue.claimedByEmail = claim.contactEmail;
  if (!['recommended', 'preferred', 'declined', 'conversation'].includes(venue.partnershipStatus)) venue.partnershipStatus = claim.partnershipInterest ? 'conversation' : 'claimed';
  claim.status = 'approved';
  claim.publicationMode = 'venue_self_service';
  claim.publishedAt = now;
  return { venue, claim };
}
