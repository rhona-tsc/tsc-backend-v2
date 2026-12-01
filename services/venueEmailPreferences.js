import { createHash, createHmac } from 'node:crypto';
import jwt from 'jsonwebtoken';
import Preferences from '../models/venueEmailPreferenceModel.js';

export const venueEmailHash = email => createHash('sha256').update(String(email || '').trim().toLowerCase()).digest('hex');
const secret = () => {
  const root = process.env.EMAIL_UNSUBSCRIBE_SECRET || process.env.JWT_SECRET;
  if (!root) throw new Error('Venue email preferences signing key is not configured');
  return createHmac('sha256', root).update('venue-email-preferences').digest('hex');
};
export function venuePreferencesUrl(email) {
  if (!email) throw new Error('A venue email address is required');
  const token = jwt.sign({ purpose: 'venue_email_preferences', emailHash: venueEmailHash(email) }, secret(), { algorithm: 'HS256' });
  const base = String(process.env.FRONTEND_URL || 'https://thesupremecollective.co.uk').replace(/\/+$/, '');
  return `${base}/venues/email-preferences?token=${encodeURIComponent(token)}`;
}
export function verifyVenuePreferencesToken(token) {
  const payload = jwt.verify(String(token || ''), secret(), { algorithms: ['HS256'] });
  if (payload.purpose !== 'venue_email_preferences' || !/^[a-f0-9]{64}$/.test(payload.emailHash || '')) throw new Error('Invalid venue email preferences link');
  return payload.emailHash;
}
export async function getVenueEmailPreferences(email, repository = Preferences) {
  const row = await repository.findOne({ emailHash: venueEmailHash(email) }).lean();
  return { recommendedSupplier: row?.recommendedSupplier !== false, venueUpdates: row?.venueUpdates !== false };
}
export function validateVenuePreferences(input) {
  for (const key of ['recommendedSupplier', 'venueUpdates']) if (typeof input?.[key] !== 'boolean') throw new Error('Choose whether to receive each type of email');
  return { recommendedSupplier: input.recommendedSupplier, venueUpdates: input.venueUpdates };
}
