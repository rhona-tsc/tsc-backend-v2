import {canonicalRoleSlot} from '../utils/urgentAllocationPolicy.js';
import {getRosterPolicy,bookingRosterEligibility} from './rosterEligibilityService.js';
import {validatePaOfferDuties} from '../utils/paAllocation.js';
import Job from '../models/deputyJobModel.js';
import Board from '../models/bookingBoardItem.js';
import Musician from '../models/musicianModel.js';
import Message from '../models/EnquiryMessage.js';
import Availability from '../models/availabilityModel.js';
import {activeAllocationHold,vocalistAllocationBlocked} from '../utils/bookingAllocationPolicy.js';
import {findPriorAvailabilityDecline} from './availabilityPriorDeclines.js';
import {sendWhatsAppMessage,toE164} from '../utils/twilioClient.js';
import {musicianEmailPreferencesUrl} from '../utils/musicianEmailPreferences.js';

// Atomic on the advert shared by all direct offers: only one musician can win.
export async function claimDirectOffer({msg,from,jobs=Job,boards=Board,unavailable=findPriorAvailabilityDecline}) {
 if(!toE164(from)||toE164(from)!==toE164(msg.phone))return null;
 const board=await boards.findById(msg.bookingBoardItemId).lean();
 if(!board||board.bookingStatus==='cancelled'||activeAllocationHold(board,msg.roleSlotId)||vocalistAllocationBlocked(board,msg.meta.role))return null;
 if((board.assignedMusicians||[]).some(a=>canonicalRoleSlot(a.roleSlotId)===canonicalRoleSlot(msg.roleSlotId)&&['confirmed','accepted'].includes(a.status)&&String(a.musicianId)!==String(msg.musicianId)))return null;
 const busy=await boards.exists({_id:{$ne:board._id},eventDateISO:board.eventDateISO,bookingStatus:{$ne:'cancelled'},assignedMusicians:{$elemMatch:{musicianId:msg.musicianId,status:{$in:['accepted','confirmed']},withdrawnAt:null}}});
 if(busy||await unavailable({musicianId:String(msg.musicianId),phone:msg.phone,dateISO:board.eventDateISO,formattedAddress:board.address}))return null;
 return jobs.findOneAndUpdate({_id:msg.meta.directOfferJobId,excludedMusicianIds:{$ne:msg.musicianId},'automation.bookingBoardItemId':board._id,'automation.roleSlotId':msg.roleSlotId,directOfferRecipients:{$elemMatch:{musicianId:msg.musicianId,approvedDeputy:true,revoked:{$ne:true}}},$or:[{status:'open'},{status:'allocated',allocatedMusicianId:msg.musicianId},{status:'closed',workflowStage:'act_deputy_search','urgentSearch.active':true}]},{$set:{status:'allocated',workflowStage:'direct_offer_accepted',allocatedMusicianId:msg.musicianId,allocatedAt:new Date()}},{new:true});
}
export async function handleDirectOfferDecline({msg,replyType,messages=Message,availability=Availability}) {
 await messages.updateOne({_id:msg._id},{$set:{reply:replyType==='NO_LOC'?'no':'unavailable',repliedAt:new Date(),status:'read',deliveryStatus:'read',reminderPausedAt:new Date()}});
 await availability.findOneAndUpdate({requestKey:`direct-offer:${msg.enquiryId}`},{$set:{musicianId:msg.musicianId,phone:msg.phone,actId:msg.actId,dateISO:msg.meta.MetaISODate,formattedAddress:msg.formattedAddress,bookingId:msg.bookingRef,reply:replyType==='NO_LOC'?'no':'unavailable',status:replyType==='NO_LOC'?'declined':'unavailable',repliedAt:new Date()}},{upsert:true});
 // A group decline never overwrites the shared slot or starts another deputy chain.
}
export async function reconcileDirectOfferAllocations() {
 const jobs=await Job.find({status:'allocated',workflowStage:'direct_offer_accepted',allocatedAt:{$lt:new Date(Date.now()-120000)}}).limit(20).lean();
 for(const job of jobs){
  const msg=await Message.findOne({'meta.directOfferJobId':job._id,musicianId:job.allocatedMusicianId});if(!msg)continue;
  const board=await Board.findById(msg.bookingBoardItemId);if(!board||activeAllocationHold(board,msg.roleSlotId))continue;
  const profile=await Musician.findById(msg.musicianId).lean();if(!profile)continue;
  const {updateBoardRoleSlot,completeAcceptedAssignment,getActLineupContext}=await import('../controllers/allocationController.js');
  const policy=await getRosterPolicy(board.actId||board.actsSummary?.[0]?.actId);
  let paChanges={};
  if(policy?.paAllocation?.enabled){
    const {act,lineup}=await getActLineupContext(board);
    const member=lineup?.bandMembers?.find(m=>String(m._id)===String(msg.originalBandMemberId));
    const check=validatePaOfferDuties(await bookingRosterEligibility({act,lineup,board,candidate:profile,member,roleSlotId:msg.roleSlotId}),msg);
    if(!check.eligible)continue;
    if(check.requiredDuties)paChanges={duties:check.requiredDuties};
  }
  const updated=await updateBoardRoleSlot(msg,{musicianId:profile._id,name:[profile.firstName,profile.lastName].filter(Boolean).join(' '),firstName:profile.firstName,lastName:profile.lastName,email:profile.email,phone:msg.phone,status:'confirmed',...paChanges,fee:Number(msg.fee),totalFee:Number(msg.fee),deputyJobId:job._id,offerRequestId:msg.enquiryId,acceptedAt:new Date(),respondedAt:new Date()});
  await Message.updateOne({_id:msg._id},{$set:{reply:'yes',repliedAt:new Date(),status:'read'}});
  await completeAcceptedAssignment({board:updated,assignment:updated.assignedMusicians.find(a=>a.roleSlotId===msg.roleSlotId),musician:profile});
 }
}
// Approved utility template can reach offer recipients outside the session window.
// If approval is still pending, the existing email outbox delivers the same update.
export async function sendDirectOfferClosure({job,recipient,send=sendWhatsAppMessage}) {
 if(!recipient.phone)return null;
 const contentSid='HX5726d80fafc1e489ddecc775e81d0367';
 const {default:Twilio}=await import('twilio');
 const client=Twilio(process.env.TWILIO_ACCOUNT_SID,process.env.TWILIO_AUTH_TOKEN);
 const approval=await client.content.v1.contents(contentSid).approvalFetch().fetch();
 if(approval.whatsapp?.status!=='approved')return null;
 const date=new Date(job.eventDate+'T12:00:00Z').toLocaleDateString('en-GB',{timeZone:'Europe/London',day:'numeric',month:'long',year:'numeric'});
 const result=await send({to:recipient.phone,contentSid,allowDefaultContentSid:false,variables:{'1':recipient.firstName||'there','2':job.instrument,'3':date,'4':job.venue,'5':musicianEmailPreferencesUrl(recipient.email)+'#deputy-filled-updates'},source:'direct-offer-filled',allowSmsFallback:false});
 return {ok:true,messageId:result.sid};
}
