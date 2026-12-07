import { DateTime } from 'luxon';
import { normaliseAllocationRole } from './allocationRoles.js';

export const HOUR = 3_600_000;
export function canonicalRoleSlot(value = '') {
  const match = String(value).match(/^(.*)-(\d+)$/);
  if (!match) return String(value);
  return `${normaliseAllocationRole(match[1].replace(/-/g, ' ')).toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${match[2]}`;
}

// Use the London arrival time; a date without a saved time starts at midnight.
// This errs towards publishing cover sooner, without inventing a call time.
export function urgentAllocationMode(board, now = new Date()) {
  const date = String(board?.eventDateISO || '').slice(0, 10);
  const time = board?.arrivalTime || board?.performanceTimes?.arrivalTime || board?.startTime || '00:00';
  const start = DateTime.fromISO(`${date}T${time}`, { zone: 'Europe/London' });
  if (!start.isValid) return 'standard';
  const hours = (start.toMillis() - +new Date(now)) / HOUR;
  return hours < 48 ? 'parallel' : hours < 168 ? 'chain_first' : 'standard';
}

export function urgentWideningDuties(duties) {
  return `${duties || 'performance'} · Short-notice cover: we are also asking the next approved deputy now so we can fill this promptly. The first confirmed acceptance secures the role.`;
}
