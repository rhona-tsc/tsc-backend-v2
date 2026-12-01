import Delivery from '../models/venueInvitationDeliveryModel.js';
import { venueEmailHash } from './venueEmailPreferences.js';
let indexes;
export async function reserveVenueInvitation({ campaignId, contactEmail, venueId }, repository = Delivery) {
  if (!/^[a-z0-9][a-z0-9-]{2,99}$/i.test(campaignId || '')) throw new Error('Invalid campaign identifier');
  if (repository === Delivery) { indexes ||= Delivery.createIndexes();await indexes; }
  const email = String(contactEmail || '').trim().toLowerCase();
  const key = { campaignId, emailHash: venueEmailHash(email) };
  try { return { reserved: true, delivery: await repository.create({ ...key, contactEmail: email, venueId, state: 'sending' }) }; }
  catch (error) { if (error.code !== 11000) throw error;return { reserved: false, delivery: await repository.findOne(key).lean() }; }
}
