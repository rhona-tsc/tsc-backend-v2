import crypto from 'node:crypto';
import {bookingLineupFingerprint, confirmedCalendarMember, calendarRetryPlan} from './bookingCalendarSyncState.js';

const plain = value => value?.toObject?.() || value;
const clean = value => String(value || '').trim();

async function productionDependencies() {
  const [{default: Board}, {default: Booking}, {default: Musician}, {updateOrCreateBookingEvent},
    {syncConfirmedBookingAssignments}, {default: Enquiry}, {default: Availability}, {sendEmail}] = await Promise.all([
    import('../models/bookingBoardItem.js'), import('../models/bookingModel.js'), import('../models/musicianModel.js'),
    import('../utils/updateOrCreateBookingEvent.js'), import('./manualBookingConfirmation.js'),
    import('../models/EnquiryMessage.js'), import('../models/availabilityModel.js'), import('../utils/sendEmail.js'),
  ]);
  return {
    ready: Board.db.readyState === 1, boards: Board.collection,
    loadBooking: async board => {
      const id = board.sourceBookingId || board.bookingId;
      return (id ? await Booking.findById(id).lean() : null) ||
        await Booking.findOne({$or: [{bookingId: board.bookingRef}, {bookingRef: board.bookingRef}]}).lean();
    },
    loadMembers: async members => {
      const ids = members.map(member => clean(member.musicianId)).filter(id => /^[a-f\d]{24}$/i.test(id));
      const profiles = await Musician.find({_id: {$in: ids}}).select('_id email firstName lastName basicInfo.email').lean();
      const byId = new Map(profiles.map(profile => [String(profile._id), profile]));
      return members.map(member => ({...plain(member),
        email: clean(member.email || byId.get(String(member.musicianId))?.email ||
          byId.get(String(member.musicianId))?.basicInfo?.email).toLowerCase()}));
    },
    mirrorAssignments: (board, booking) => syncConfirmedBookingAssignments({board, booking, BookingModel: Booking}),
    syncCalendar: (booking, members) => updateOrCreateBookingEvent({booking, assignedMusicians: members}),
    markInvited: async (board, booking, members, eventId, now) => {
      const ids = members.filter(confirmedCalendarMember).filter(member => member.email).map(member => member.musicianId).filter(Boolean);
      if (ids.length) {
        const timestamps = {};
        for (const field of ['assignedMusicians', 'bookingMusicians', 'bandLineup', 'bookingDetails.assignedMusicians'])
          timestamps[`${field}.$[member].calendarInviteSentAt`] = now;
        const arrayFilters = [{'member.musicianId': {$in: ids}, 'member.status': {$in: ['confirmed', 'accepted']}, 'member.withdrawnAt': null}];
        await Board.collection.updateOne({_id: board._id}, {$set: timestamps}, {arrayFilters});
        await Booking.collection.updateOne({_id: booking._id}, {$set: timestamps}, {arrayFilters});
      }
      for (const member of members.filter(confirmedCalendarMember).filter(member => member.email && member.musicianId)) {
        await Enquiry.updateMany({musicianId: member.musicianId, reply: 'yes', $or: [
          {bookingBoardItemId: board._id}, {bookingRef: board.bookingRef}, {'meta.bookingRef': board.bookingRef},
        ]}, {$set: {'calendar.eventId': eventId, 'calendar.attendeeEmail': member.email,
          'calendar.inviteSentAt': now, 'calendar.confirmedBooking': true}});
        await Availability.updateMany({musicianId: member.musicianId, bookingId: board.bookingRef,
          status: 'accepted'}, {$set: {calendarEventId: eventId, calendarInviteEmail: member.email, calendarInviteSentAt: now}});
      }
    },
    alert: async (board, error) => {
      const result = await sendEmail({to: process.env.ALLOCATION_FAILURE_EMAIL || process.env.ADMIN_EMAIL || 'rhona@thesupremecollective.co.uk',
        subject: `Diary update needs attention — ${board.bookingRef || board._id}`,
        text: [`The booking allocation is saved, but its diary update has not completed.`,
          `Booking: ${board.bookingRef || board._id}`, `Act: ${board.actName || ''}`, `Date: ${board.eventDateISO || ''}`,
          `Reason: ${error.message}`, 'The system will keep retrying. No extra invitation will be created to bypass an uncertain diary match.',
          '', 'TSC Assistant'].join('\n')});
      if (!result?.ok) throw new Error('Calendar-sync alert was not delivered');
    },
  };
}

// A lease prevents overlapping workers. A version check prevents an older
// in-flight write from marking a newer acceptance as already synchronised.
export async function runBookingCalendarSync({boardId, limit = 10, deps, now = () => new Date()} = {}) {
  const d = deps || await productionDependencies();
  if (d.ready === false) return {skipped: 'database_not_ready'};
  const results = [];
  for (let count = 0; count < limit; count++) {
    const at = now(), owner = crypto.randomUUID();
    const board = await d.boards.findOneAndUpdate({...(boardId ? {_id: boardId} : {}),
      'calendarSync.state': {$in: ['pending', 'retry', 'syncing', 'review_required']},
      'calendarSync.nextAttemptAt': {$lte: at},
      $or: [{'calendarSync.leaseUntil': {$lte: at}}, {'calendarSync.leaseUntil': null}],
    }, {$set: {'calendarSync.state': 'syncing', 'calendarSync.leaseOwner': owner,
      'calendarSync.leaseUntil': new Date(at.getTime() + 5 * 60000), 'calendarSync.lastAttemptAt': at},
      $inc: {'calendarSync.attempts': 1}}, {sort: {'calendarSync.requestedAt': 1}, returnDocument: 'after', includeResultMetadata: false});
    if (!board) break;
    const version = board.calendarSync.version;
    const owned = {_id: board._id, 'calendarSync.leaseOwner': owner};
    const current = {...owned, 'calendarSync.version': version};
    try {
      if (board.bookingStatus === 'cancelled' || board.cancellation?.cancelledAt) {
        await d.boards.updateOne(current, {$set: {'calendarSync.state': 'cancelled'}});
        results.push({boardId: String(board._id), state: 'cancelled'});
        continue;
      }
      const booking = await d.loadBooking(board);
      if (!booking && !(board.assignedMusicians || []).some(confirmedCalendarMember) &&
          !(board.calendarSync.managedMembers || []).some(confirmedCalendarMember)) {
        await d.boards.updateOne(current, {$set: {'calendarSync.state': 'not_required'}});
        results.push({boardId: String(board._id), state: 'not_required'});
        continue;
      }
      if (!booking) throw new Error('No linked booking record could be found for the saved allocation.');
      const members = await d.loadMembers(board.assignedMusicians || []);
      const previous = await d.loadMembers([...(board.calendarSync.managedMembers || booking.assignedMusicians || []),
        ...(board.calendarSync.retiredMembers || [])]);
      const activeIds = new Set(members.filter(confirmedCalendarMember).map(member => clean(member.musicianId) || member.email));
      const removed = previous.filter(member => !activeIds.has(clean(member.musicianId) || member.email))
        .map(member => ({...member, status: 'withdrawn'}));
      // Always repair the core mirrors, including after a process restart.
      await d.mirrorAssignments({...board, assignedMusicians: members}, booking);
      const hash = bookingLineupFingerprint(members);
      let eventId = booking.calendarEventId || '';
      if (hash !== board.calendarSync.syncedHash || !eventId) {
        if (members.some(confirmedCalendarMember) || eventId) eventId = await d.syncCalendar(booking, [...members, ...removed]);
        if (members.some(confirmedCalendarMember) && !eventId) throw new Error('Google did not return a diary invitation ID.');
      }
      if (eventId) await d.markInvited(board, booking, members, eventId, now());
      const missingEmail = members.filter(confirmedCalendarMember).filter(member => !member.email);
      if (missingEmail.length) throw Object.assign(new Error(`No invitation email address is saved for: ${missingEmail.map(member => member.name || member.role).join(', ')}`),
        {code: 'BOOKING_CALENDAR_REVIEW_REQUIRED'});
      const saved = await d.boards.updateOne(current, {$set: {'calendarSync.state': 'synced', 'calendarSync.syncedHash': hash,
        'calendarSync.managedMembers': members.filter(confirmedCalendarMember).map(member => ({musicianId: member.musicianId, email: member.email, status: 'confirmed'})),
        'calendarSync.requestedHash': bookingLineupFingerprint(board.assignedMusicians || []),
        'calendarSync.lastSyncedAt': now(), 'calendarSync.eventId': eventId, 'calendarSync.lastError': ''}});
      results.push({boardId: String(board._id), state: saved.matchedCount ? 'synced' : 'newer_change_pending', eventId});
    } catch (error) {
      const plan = calendarRetryPlan(error, board.calendarSync.attempts, now());
      await d.boards.updateOne(current, {$set: Object.fromEntries(Object.entries(plan).map(([key, value]) => [`calendarSync.${key}`, value]))});
      if (board.calendarSync.alertedVersion !== version) {
        try {
          await d.alert(board, error);
          await d.boards.updateOne(current, {$set: {'calendarSync.alertedVersion': version, 'calendarSync.alertedAt': now()}});
        } catch (alertError) { console.warn('Calendar sync alert pending:', board.bookingRef, alertError.message); }
      }
      results.push({boardId: String(board._id), state: plan.state, error: plan.lastError});
    } finally {
      await d.boards.updateOne(owned, {$unset: {'calendarSync.leaseOwner': '', 'calendarSync.leaseUntil': ''}});
    }
    if (boardId) break;
  }
  return {results};
}
