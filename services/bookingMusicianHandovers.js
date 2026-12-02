import {bookingHandoverPlans, bookingHandoverEmail} from './bookingHandoverState.js';

async function productionDependencies() {
  const [{default: Board}, {sendEmail}] = await Promise.all([
    import('../models/bookingBoardItem.js'), import('../utils/sendEmail.js'),
  ]);
  return {ready: Board.db.readyState === 1, boards: Board.collection, sendEmail};
}

// Native WhatsApp groups cannot be managed through our Twilio connection.
// Keep an explicit, persistent admin task rather than treating a join-link
// delivery as proof of membership or claiming that history was transferred.
export async function runBookingMusicianHandovers({deps, now = () => new Date(), limit = 500} = {}) {
  const d = deps || await productionDependencies();
  if (d.ready === false) return {skipped: 'database_not_ready'};
  const today = new Intl.DateTimeFormat('en-CA', {timeZone: 'Europe/London', year:'numeric', month:'2-digit', day:'2-digit'}).format(now());
  const boards = await d.boards.find({eventDateISO: {$gte: today}, bookingStatus: {$ne: 'cancelled'},
    'calendarSync.retiredMembers.0': {$exists: true}}, {projection: {assignedMusicians:1, calendarSync:1, whatsappHandovers:1,
      whatsappGroupLink:1, bookingRef:1, actName:1, actTscName:1, eventDateISO:1, cancellation:1}}).limit(limit).toArray();
  const results = [];
  for (const board of boards) {
    if (board.cancellation?.cancelledAt) continue;
    const plans = bookingHandoverPlans(board);
    const valid = new Set(plans.map(plan => plan.key));
    for (const old of board.whatsappHandovers || []) {
      if (!['completed','superseded'].includes(old.state) && !valid.has(old.key))
        await d.boards.updateOne({_id:board._id, 'whatsappHandovers.key':old.key},
          {$set:{'whatsappHandovers.$.state':'superseded'}});
    }
    for (const plan of plans) {
      // The conditional push deduplicates overlapping runs and retries.
      await d.boards.updateOne({_id:board._id, 'whatsappHandovers.key':{$ne:plan.key}},
        {$push:{whatsappHandovers:{...plan, state:'awaiting_admin', notificationState:'pending', createdAt:now()}}});
      const claimed = await d.boards.findOneAndUpdate({_id:board._id,
        whatsappHandovers:{$elemMatch:{key:plan.key,state:'awaiting_admin',notificationState:'pending'}}},
        {$set:{'whatsappHandovers.$.notificationState':'sending','whatsappHandovers.$.notificationStartedAt':now()}},
        {returnDocument:'after',includeResultMetadata:false});
      if (!claimed) continue;
      // Recheck the current saved lineup immediately before notifying.
      if (!bookingHandoverPlans(claimed).some(current => current.key === plan.key)) {
        await d.boards.updateOne({_id:board._id,'whatsappHandovers.key':plan.key},{$set:{'whatsappHandovers.$.state':'superseded'}});
        continue;
      }
      try {
        const receipt = await d.sendEmail({to: process.env.ALLOCATION_FAILURE_EMAIL || process.env.ADMIN_EMAIL || 'rhona@thesupremecollective.co.uk',
          ...bookingHandoverEmail(claimed,plan), messageId:`<booking-handover-${plan.key}@thesupremecollective.co.uk>`});
        if (!receipt?.ok || receipt?.dryRun || receipt?.skipped) throw new Error(receipt?.error || 'Handover alert was not accepted by the mail server.');
        await d.boards.updateOne({_id:board._id,'whatsappHandovers.key':plan.key},{$set:{
          'whatsappHandovers.$.notificationState':'sent','whatsappHandovers.$.notifiedAt':now(),
          'whatsappHandovers.$.messageId':receipt.messageId || ''}});
        results.push({bookingRef:board.bookingRef,key:plan.key,state:'awaiting_admin'});
      } catch (error) {
        // An uncertain send is not blindly repeated. The task stays visible,
        // and its deterministic Message-ID allows Sent-mail reconciliation.
        await d.boards.updateOne({_id:board._id,'whatsappHandovers.key':plan.key},{$set:{
          'whatsappHandovers.$.notificationState':'review_required',
          'whatsappHandovers.$.notificationError':String(error.message || error).slice(0,500)}});
        results.push({bookingRef:board.bookingRef,key:plan.key,state:'notification_review_required'});
      }
    }
  }
  return {results};
}
