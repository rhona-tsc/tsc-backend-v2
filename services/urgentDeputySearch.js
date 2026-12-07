import Job from '../models/deputyJobModel.js';
import Board from '../models/bookingBoardItem.js';
import Message from '../models/EnquiryMessage.js';
import Musician from '../models/musicianModel.js';
import { sendWhatsAppMessage } from '../utils/twilioClient.js';
import { canonicalRoleSlot, urgentAllocationMode, urgentWideningDuties } from '../utils/urgentAllocationPolicy.js';
import { createUrgentDeputySearchRunner } from './urgentDeputySearchRunner.js';

export async function ensureUrgentDeputySearch({ msg, act, dryRun = false }) {
  const board = await Board.findById(msg.bookingBoardItemId).lean();
  if (!board) return null;
  const { postExhaustedRoleToDeputyBoard, getActLineupContext } = await import('../controllers/allocationController.js');
  const { lineup } = await getActLineupContext(board);
  const root = { ...(msg.toObject?.() || msg), actId: act._id, lineupId: lineup?._id,
    formattedAddress: msg.formattedAddress || board.address || board.venue,
    formattedDate: msg.formattedDate || board.eventDateISO,
    meta: { ...msg.meta, role: msg.meta?.role || String(msg.duties || '').split(' · ')[0],
      MetaISODate: board.eventDateISO, actName: act.tscName || act.name } };
  if (dryRun) {
    const { escalateToNextDeputy } = await import('../controllers/allocationController.js');
    return escalateToNextDeputy(root, { dryRun: true, urgentSearchJobId: 'preview' });
  }
  const job = await postExhaustedRoleToDeputyBoard(root, act, { bypassUrgent: true, startChain: true });
  if (!job || ['filled', 'allocated'].includes(job.status)) return job;
  const initial = await Job.findOneAndUpdate({ _id: job._id, 'urgentSearch.startedAt': null }, { $set: {
    urgentSearch: { active: true, startedAt: new Date(), nextStepAt: new Date(), rootMessage: root },
    managerAcceptanceEmail: 'rhona@thesupremecollective.co.uk',
  } }, { new: true });
  if (initial) {
    // Existing unanswered act offers remain valid when a booking enters the
    // short-notice window; bring them under the same atomic winner/closure flow.
    const pending = (await Message.find({bookingBoardItemId:board._id,candidateSource:'act_deputy',reply:null}).lean())
      .filter(m=>canonicalRoleSlot(m.roleSlotId)===job.automation.roleSlotId);
    for(const previous of pending) {
      await Message.updateOne({_id:previous._id,reply:null},{$set:{roleSlotId:job.automation.roleSlotId,
        'meta.urgentSearchJobId':job._id,'meta.directOfferJobId':job._id}});
      if((job.excludedMusicianIds||[]).some(id=>String(id)===String(previous.musicianId))){
        await Message.updateOne({_id:previous._id},{$set:{reminderPausedAt:new Date(),bookingReminderPausedReason:'Excluded from this role search by management'}});continue;
      }
      const musician=await Musician.findById(previous.musicianId).select('firstName email').lean();
      await Job.updateOne({_id:job._id},{$push:{directOfferRecipients:{musicianId:previous.musicianId,
        firstName:musician?.firstName||'',email:musician?.email||'',phone:previous.phone,
        approvedDeputy:true,revoked:false,enquiryId:previous.enquiryId,offeredAt:previous.createdAt}}});
    }
    await runUrgentDeputySearches({ jobId: initial._id });
  }
  return Job.findById(job._id);
}

async function publish(job) {
  const { postExhaustedRoleToDeputyBoard } = await import('../controllers/allocationController.js');
  const { default: Act } = await import('../models/actModel.js');
  const root = job.urgentSearch.rootMessage;
  const act = await Act.findById(root.actId).lean();
  if (!act) throw new Error('Act missing from urgent cover search');
  return postExhaustedRoleToDeputyBoard(root, act, { bypassUrgent: true });
}

export const runUrgentDeputySearches = createUrgentDeputySearchRunner({
  jobs: Job, messages: Message, getBoard: id => Board.findById(id).lean(), publish,
  sendNext: async (msg, job) => {
    const { escalateToNextDeputy } = await import('../controllers/allocationController.js');
    return escalateToNextDeputy(msg, { urgentSearchJobId: job._id });
  },
  remind: async msg => {
    const profile = await Musician.findById(msg.musicianId).select('firstName basicInfo.firstName').lean();
    const receipt = await sendWhatsAppMessage({ to: msg.phone,
      contentSid: process.env.TWILIO_INSTRUMENTALIST_BOOKING_REQUEST_SID, allowDefaultContentSid: false,
      variables: { '1': profile?.firstName || profile?.basicInfo?.firstName || 'there',
        '2': msg.formattedDate, '3': msg.formattedAddress, '4': String(msg.fee),
        '5': urgentWideningDuties(msg.duties), '6': msg.meta.actName, '7': msg.enquiryId },
      source: 'urgent-booking-hourly-reminder', requestId: msg.enquiryId, allowSmsFallback: false,
      requireOpportunityDetails: true, opportunityDetails: { actName: msg.meta.actName,
        date: msg.formattedDate, address: msg.formattedAddress, duties: msg.duties, fee: msg.fee },
    });
    return receipt;
  },
});
