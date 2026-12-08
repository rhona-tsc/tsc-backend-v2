import mongoose from 'mongoose';
import Board from '../models/bookingBoardItem.js';
import Act from '../models/actModel.js';
import Policy from '../models/actRosterPolicy.js';
import Message from '../models/EnquiryMessage.js';
import Musician from '../models/musicianModel.js';
import {paAllocationState,paDuties} from '../utils/paAllocation.js';
import {regionalLineup} from '../utils/regionalLineup.js';
import {actRoleDeputies} from '../utils/actRoleDeputies.js';
import {rosterEligibility,sameRosterPerson} from '../utils/rosterEligibility.js';
import {activeBooking,activeAllocationHold,vocalistAllocationBlocked,confirmedAllocation,londonDay} from '../utils/bookingAllocationPolicy.js';
import {findPriorAvailabilityDecline} from './availabilityPriorDeclines.js';
import {providerFirstOfferTerms} from '../utils/providerFirstPa.js';
const id=p=>String(p?.musicianId||p?._id||'');
const pending=a=>a&&!a.withdrawnAt&&['offered','pending'].includes(a.status);
export async function paHistory({board,lineup,policy}) {
 if(!policy?.paAllocation?.enabled)return [];
 const history=await Message.find({bookingBoardItemId:board._id,'meta.kind':'booking'}).lean();
 const state=paAllocationState({board,lineup,policy,history});
 if(!state)return history;
 for(const slot of state.slots) {
  if(state.unavailable.has(id(slot.member)))continue;
  if(await findPriorAvailabilityDecline({musicianId:id(slot.member),phone:slot.member.phoneNumber,dateISO:board.eventDateISO,formattedAddress:board.address||board.venueAddress}))history.push({musicianId:id(slot.member),roleSlotId:slot.roleSlotId,reply:'no'});
 }
 return history;
}
// The planner never sends messages. It also never displaces the remaining
// committed instrumentalist when a PA provider withdraws.
export function nextPaActions({board,lineup,policy,history=[],startOriginals=false}) {
 const s=paAllocationState({board,lineup,policy,history});
 if(!s||!activeBooking(board)||(!s.started&&!startOriginals))return [];
 if(s.cfg.mode==='provider_first'){
  if(vocalistAllocationBlocked(board,s.slots[0].role,lineup))return [];
  if(!s.provider){
   if(s.pending)return [];
   const slot=s.slots.find(slot=>slot.roleSlotId===s.candidates[0]?.roleSlotId)||s.slots.find(slot=>!confirmedAllocation(s.assignment(slot)));
   return slot?[{slot,candidates:s.candidates,duties:paDuties,kind:'pa_provider'}]:[];
  }
  return s.slots.filter(slot=>!confirmedAllocation(s.assignment(slot))&&!pending(s.assignment(slot))&&!history.some(h=>h.roleSlotId===slot.roleSlotId&&!h.reply&&!h.autoEscalatedAt&&!h.reminderPausedAt&&['queued','pending','sent','delivered','read'].includes(h.deliveryStatus)))
   .map(slot=>{
    const hasOriginal=Boolean(slot.member.musicianId||slot.member.firstName||slot.member.name||slot.member.email||slot.member.phoneNumber);
    const original=hasOriginal&&!s.unavailable.has(id(slot.member))&&!history.some(h=>id(h)===id(slot.member))?[slot.member]:[];
    const deputies=actRoleDeputies({act:{lineups:[lineup]},lineup,member:slot.member,role:slot.role,policy,board,roleSlotId:slot.roleSlotId});
    return {slot,candidates:[...original,...deputies].filter(p=>!s.unavailable.has(id(p))&&!s.assigned.some(a=>sameRosterPerson(a,p)&&a.roleSlotId!==slot.roleSlotId)),duties:[],kind:'remaining_instrument'};
   });
 }
 const slotPending=slot=>pending(s.assignment(slot))&&!history.some(h=>h.enquiryId===s.assignment(slot)?.offerRequestId&&(h.autoEscalatedAt||h.reminderPausedAt))||history.some(h=>h.roleSlotId===slot.roleSlotId&&!h.reply&&!h.autoEscalatedAt&&!h.reminderPausedAt&&['queued','pending','sent','delivered','read'].includes(h.deliveryStatus));
 if(s.provider) {
  const slot=s.slots.find(slot=>slot.role!==(s.provider.role||s.provider.instrument));
  if(!slot||confirmedAllocation(s.assignment(slot))||slotPending(slot))return [];
  const originals=!s.unavailable.has(id(slot.member))&&!history.some(h=>id(h)===id(slot.member))?[slot.member]:[];
  const candidates=[...originals,...actRoleDeputies({act:{lineups:[lineup]},lineup,member:slot.member,role:slot.role,policy,board,roleSlotId:slot.roleSlotId})].filter(p=>!s.unavailable.has(id(p))&&!s.assigned.some(a=>sameRosterPerson(a,p)&&a.roleSlotId!==slot.roleSlotId));
  return [{slot,candidates,duties:[],kind:'remaining_instrument'}];
 }
 if(s.pending)return [];
 if(!s.originalsChecked&&!s.withdrawnProvider) {
  return s.slots.filter(slot=>!s.unavailable.has(id(slot.member))&&!s.assignment(slot)&&!history.some(h=>id(h)===id(slot.member))).map(slot=>({slot,candidates:[slot.member],duties:slot===s.guitar?paDuties:[],kind:'original'}));
 }
 if(s.slots.every(slot=>confirmedAllocation(s.assignment(slot)))&&!s.transfer)return [];
 const candidates=s.candidates.filter(p=>!s.assigned.some(a=>sameRosterPerson(a,p)&&a.roleSlotId!==s.slots.find(slot=>slot.role===p.role)?.roleSlotId));
 if(candidates.length)return [{slot:s.slots.find(slot=>slot.role===candidates[0].role),candidates,duties:paDuties,kind:s.transfer?'pa_handover':'pa_provider'}];
 return [{slot:s.slots.find(slot=>slot.role===(s.lockedRole||s.guitar.role)),candidates:[],duties:paDuties,kind:'pa_provider'}];
}
export async function processBookingPaAllocation(boardId,{dryRun=false,startOriginals=false}={}) {
 let board=await Board.findById(boardId).lean();if(!board||!activeBooking(board))return {route:'none'};
 const actId=board.actId||board.actsSummary?.[0]?.actId,policy=await Policy.findOne({actId}).lean();
 if(!policy?.paAllocation?.enabled)return {route:'none'};
 const act=await Act.findById(actId).lean(),lineup=regionalLineup(act?.lineups?.find(l=>[l._id,l.lineupId].some(i=>String(i)===String(board.lineupId||board.actsSummary?.[0]?.lineupId))),policy,board);
 if(!lineup)return {route:'none'};
 if(policy.paAllocation.mode==='provider_first'&&startOriginals&&!dryRun&&!board.allocation?.paAllocationStartedAt){
  await Board.updateOne({_id:board._id,'allocation.paAllocationStartedAt':{$exists:false}},{$set:{'allocation.paAllocationStartedAt':new Date()}});
  board={...board,allocation:{...board.allocation,paAllocationStartedAt:new Date()}};
 }
 const history=await paHistory({board,lineup,policy});
 const actions=nextPaActions({board,lineup,policy,history,startOriginals});
 if(!actions.length)return {route:'waiting_for_pa_or_originals'};
 if(board.allocation?.managerApprovalRequired||vocalistAllocationBlocked(board,actions[0].slot.role,lineup))return {route:'held'};
 const lease=mongoose.connection.collection('bookingpaallocationleases'),now=new Date();
 if(!dryRun){
  await lease.updateOne({_id:String(boardId)},{$setOnInsert:{leaseUntil:new Date(0)}},{upsert:true});
  const claimed=await lease.updateOne({_id:String(boardId),leaseUntil:{$lt:now}},{$set:{leaseUntil:new Date(+now+120000)}});if(claimed.modifiedCount!==1)return {route:'already_dispatching'};
 }
 const results=[];
 try {
  for(let action of actions) {
   if(activeAllocationHold(board,action.slot.roleSlotId))continue;
   let selected,slot,selectedCandidate,originalContactNeedsReview=false;
   for(const candidate of action.candidates) {
    slot=action.kind==='original'||action.kind==='remaining_instrument'?action.slot:paAllocationState({board,lineup,policy,history}).slots.find(s=>s.role===candidate.role);
    if(!slot||activeAllocationHold(board,slot.roleSlotId))continue;
    if((board.assignedMusicians||[]).some(a=>!a.withdrawnAt&&['offered','pending','confirmed','accepted'].includes(a.status)&&sameRosterPerson(a,candidate)&&a.roleSlotId!==slot.roleSlotId))continue;
    if(!rosterEligibility({candidate,member:slot.member,lineup,policy,county:board.county,address:board.address||board.venueAddress,assignments:board.assignedMusicians||[],roleSlotId:slot.roleSlotId}).eligible)continue;
    if(await findPriorAvailabilityDecline({musicianId:id(candidate),phone:candidate.phoneNumber,dateISO:board.eventDateISO,formattedAddress:board.address||board.venueAddress}))continue;
    if(await Board.exists({_id:{$ne:board._id},eventDateISO:board.eventDateISO,bookingStatus:{$ne:'cancelled'},assignedMusicians:{$elemMatch:{musicianId:id(candidate),status:{$in:['accepted','confirmed']}}}}))continue;
    const profile=await Musician.findById(id(candidate)).lean();
    if(!profile||!(profile.phone||profile.phoneNumber||profile.basicInfo?.phone)){
     if(policy.paAllocation.mode==='provider_first'&&action.kind==='remaining_instrument'&&sameRosterPerson(candidate,slot.member)){originalContactNeedsReview=true;break;}
     continue;
    }
    selected=profile;selectedCandidate=candidate;break;
   }
   if(originalContactNeedsReview||!selected&&action.kind==='original'){results.push({route:'original_contact_needs_review',role:action.slot.role});continue;}
   slot=selected?slot:action.slot;
   if(policy.paAllocation.mode==='provider_first'){
    const effective={...action,kind:selectedCandidate?.transfer?'pa_handover':action.kind};
    const current=paAllocationState({board,lineup,policy,history}).assignment(slot);
    const terms=providerFirstOfferTerms({slot,action:effective,policy,current});
    action={...effective,duties:terms.duties,preparedFee:terms.fee};
    if(terms.needsFee){results.push({route:'fee_required',role:slot.role,kind:action.kind});continue;}
   }
   const baseFee=Number(slot.member.fee||0),allowance=action.duties.length?Number(policy.paAllocation.allowance||0):0;
   const fee=action.preparedFee??(action.kind==='pa_handover'?Number(paAllocationState({board,lineup,policy,history}).assignment(slot)?.totalFee||baseFee)+allowance:baseFee+allowance);
   if(!(fee>0))continue;
   if(dryRun){results.push({route:selected?'act_deputy':'job_board',musicianId:selected?String(selected._id):null,role:slot.role,duties:action.duties,fee,kind:action.kind});continue;}
   const {offerBookingRole,postExhaustedRoleToDeputyBoard}=await import('../controllers/allocationController.js');
   if(selected){
    const res={code:200,status(n){this.code=n;return this},json(body){this.body=body;return this}};
    await offerBookingRole({body:{bookingBoardItemId:String(board._id),musicianId:String(selected._id),role:slot.role,roleSlotId:slot.roleSlotId,originalBandMemberId:String(slot.member._id),fee,duties:action.duties,candidateSource:action.kind==='original'?'primary':'act_deputy'},user:{role:'admin'}},res);
    if(!res.body?.success)throw Error(res.body?.message||'PA allocation offer failed');
    results.push({route:'act_deputy',musicianId:String(selected._id),role:slot.role,kind:action.kind});
    if(policy.paAllocation.mode==='provider_first')board=await Board.findById(board._id).lean();
   }else{
    await postExhaustedRoleToDeputyBoard({bookingBoardItemId:board._id,bookingRef:board.bookingRef,actId:act._id,lineupId:lineup._id||lineup.lineupId,roleSlotId:slot.roleSlotId,originalBandMemberId:slot.member._id,fee,duties:[slot.role,...action.duties].join(' · '),formattedAddress:board.address||board.venueAddress,meta:{kind:'booking',role:slot.role,MetaISODate:board.eventDateISO,paRequired:action.duties.includes('PA Provision'),escalationReason:action.duties.includes('PA Provision')?'after the approved instrument/PA providers were exhausted':'after the remaining instrument deputies were exhausted'}},act);
    results.push({route:'job_board',role:slot.role,requiredDuties:action.duties});
   }
  }
 } finally {if(!dryRun)await lease.updateOne({_id:String(boardId)},{$set:{leaseUntil:new Date(0)}});}
 return {route:'pa_allocation',actions:results};
}
export async function processPendingPaAllocations({maxBatch=40}={}) {
 const policies=await Policy.find({'paAllocation.enabled':true}).select('actId').lean();if(!policies.length)return;
 const ids=policies.flatMap(p=>[p.actId,String(p.actId)]);
 const boards=await Board.find({eventDateISO:{$gte:londonDay()},bookingStatus:{$ne:'cancelled'},$or:[{actId:{$in:ids}},{'actsSummary.actId':{$in:ids}}]}).select('_id').limit(maxBatch).lean();
 for(const b of boards)try{await processBookingPaAllocation(b._id);}catch(e){console.error('PA allocation dispatch needs review',{bookingBoardItemId:String(b._id),message:e.message});}
}
