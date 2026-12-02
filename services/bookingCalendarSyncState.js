import crypto from 'node:crypto';
import {retiredBookingMembers} from './bookingHandoverState.js';

const clean = value => String(value || '').trim();
const assignmentPaths = ['assignedMusicians', 'bookingMusicians', 'bandLineup', 'bookingDetails.assignedMusicians'];
export const confirmedCalendarMember = member => ['accepted', 'confirmed'].includes(clean(member?.status).toLowerCase()) && !member?.withdrawnAt;

// Delivery timestamps and offer/chase changes must not send another invitation.
export function bookingLineupFingerprint(members = []) {
  const rows = members.filter(confirmedCalendarMember).map(member => ({
    id: clean(member.musicianId), slot: clean(member.roleSlotId),
    name: clean(member.name), firstName: clean(member.firstName), lastName: clean(member.lastName),
    email: clean(member.email).toLowerCase().replace(/@googlemail\.com$/, '@gmail.com'),
    role: clean(member.role || member.instrument), duties: [...(member.duties || [])].sort(),
  })).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}

export function calendarSyncRequest(now = new Date()) {
  return {state: 'pending', version: crypto.randomUUID(), requestedAt: now, nextAttemptAt: now, attempts: 0};
}

// The retry request is saved in the SAME database write as the allocation.
// A crash between recording acceptance and contacting Google cannot lose it.
export function installBookingCalendarSyncHooks(schema) {
  schema.post('init', function (doc) {
    doc.$locals.previousCalendarMembers = (doc.assignedMusicians || []).map(member => member.toObject?.() || member);
  });
  schema.pre('save', function () {
    if (!assignmentPaths.some(path => this.isModified(path))) return;
    if (!(this.assignedMusicians || []).some(confirmedCalendarMember) &&
        !(this.calendarSync?.managedMembers || this.$locals.previousCalendarMembers || []).some(confirmedCalendarMember) &&
        !this.calendarSync?.version) return;
    const hash = bookingLineupFingerprint(this.assignedMusicians || []);
    if (hash === this.calendarSync?.requestedHash) return;
    const retiredMembers = retiredBookingMembers(this.$locals.previousCalendarMembers || [],
      this.assignedMusicians || [], this.calendarSync?.retiredMembers || []);
    this.calendarSync = {...(this.calendarSync?.toObject?.() || this.calendarSync || {}),
      ...calendarSyncRequest(), requestedHash: hash,
      retiredMembers,
      managedMembers: this.calendarSync?.managedMembers || this.$locals.previousCalendarMembers || []};
  });
  schema.post('save', function(doc) {
    doc.$locals.previousCalendarMembers = (doc.assignedMusicians || []).map(member => member.toObject?.() || member);
  });
  for (const operation of ['updateOne', 'updateMany', 'findOneAndUpdate']) {
    schema.pre(operation, async function () {
      const update = this.getUpdate();
      if (!update || Array.isArray(update)) return;
      const keys = Object.entries(update).flatMap(([key, value]) => key.startsWith('$') ? Object.keys(value || {}) : [key]);
      if (!keys.some(key => assignmentPaths.some(path => key === path || key.startsWith(`${path}.`)))) return;
      update.$set ||= {};
      if (operation !== 'updateMany') {
        const before = await this.model.findOne(this.getQuery()).select('assignedMusicians calendarSync.managedMembers').lean();
        if (before && !before.calendarSync?.managedMembers)
          update.$set['calendarSync.managedMembers'] = before.assignedMusicians || [];
        const after = update.$set.assignedMusicians || update.assignedMusicians;
        if (before && Array.isArray(after)) {
          const departed = retiredBookingMembers(before.assignedMusicians || [], after);
          if (departed.length) {
            update.$addToSet ||= {};
            update.$addToSet['calendarSync.retiredMembers'] = {$each: departed};
          }
        }
      }
      for (const [key, value] of Object.entries(calendarSyncRequest())) update.$set[`calendarSync.${key}`] = value;
      this.setUpdate(update);
    });
  }
}

export function calendarRetryPlan(error, attempts, now = new Date()) {
  const review = error?.code === 'BOOKING_CALENDAR_REVIEW_REQUIRED';
  const minutes = review ? 60 : Math.min(30, 2 ** Math.min(5, Math.max(0, attempts - 1)));
  return {state: review ? 'review_required' : 'retry', nextAttemptAt: new Date(now.getTime() + minutes * 60000),
    lastError: clean(error?.message || 'Calendar update failed').slice(0, 500)};
}
