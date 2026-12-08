import {bookingAssignments,bookingRolePlan,confirmedAllocation,leadVocalRole,vocalistAllocationBlocked} from './bookingAllocationPolicy.js';
import {normaliseAllocationRole} from './allocationRoles.js';
import {sameRosterPerson,rosterRegion} from './rosterEligibility.js';

const id=p=>String(p?.musicianId||p?._id||'');
const role=p=>normaliseAllocationRole(p?.role||p?.instrument||p?.meta?.role||String(p?.duties||'').split(' · ')[0]);
const paDuty=p=>(Array.isArray(p?.duties)?p.duties:String(p?.duties||'').split(' · ')).some(d=>/^PA Provision$/i.test(String(d).trim()));
const refused=p=>Boolean(p?.withdrawnAt)||['no','unavailable','withdrawn','declined','cancelled','removed','replaced'].includes(String(p?.reply||p?.status||'').toLowerCase());
const duties=['PA Provision','Sound Engineering'];
const matches=(pattern,value)=>{try{return new RegExp(pattern,'i').test(value)}catch{return false}};

export function providerFirstState({board={},lineup,policy,history=[]}) {
 const cfg=policy.paAllocation,area=rosterRegion({county:board.county,address:board.address||board.venueAddress});
 if(cfg.regions?.length&&area&&!cfg.regions.includes(area))return null;
 const plan=bookingRolePlan(board,lineup).filter(s=>s.member);
 const slots=plan.filter(s=>!leadVocalRole(s.role));
 if(!slots.length)return null;
 const all=bookingAssignments(board),assigned=all.filter(a=>!refused(a));
 const inSlot=(a,s)=>a.roleSlotId?a.roleSlotId===s.roleSlotId:role(a)===s.role;
 const assignment=s=>assigned.find(a=>inSlot(a,s));
 const provider=assigned.find(a=>confirmedAllocation(a)&&paDuty(a)&&(Array.isArray(a.duties)?a.duties:String(a.duties||'').split(' · ')).some(d=>/^Sound Engineering$/i.test(String(d).trim()))&&plan.some(s=>inSlot(a,s)));
 const expired=a=>history.some(h=>h.enquiryId===a.offerRequestId&&(h.autoEscalatedAt||h.reminderPausedAt||h.reply&&h.reply!=='yes'));
 const pending=assigned.find(a=>!expired(a)&&['offered','pending'].includes(a.status)&&paDuty(a))||history.find(h=>!h.reply&&!h.autoEscalatedAt&&!h.reminderPausedAt&&['queued','pending','sent','delivered','read'].includes(h.deliveryStatus)&&paDuty(h));
 const unavailable=new Set([...history,...all].filter(p=>refused(p)||(p.autoEscalatedAt&&p.reply!=='yes')).map(id).filter(Boolean));
 const started=Boolean(board.allocation?.paAllocationStartedAt)||[...all,...history].some(paDuty);
 const candidates=(cfg.providers||[]).flatMap(entry=>slots.filter(s=>matches(entry.rolePattern,s.role)).map(s=>({...entry.person,role:s.role,roleSlotId:s.roleSlotId,transfer:confirmedAllocation(assignment(s))&&sameRosterPerson(assignment(s),entry.person)})))
  .filter((p,i,list)=>!unavailable.has(id(p))&&list.findIndex(x=>id(x)===id(p)&&x.roleSlotId===p.roleSlotId)===i)
  .filter(p=>{const occupied=assignment(slots.find(s=>s.roleSlotId===p.roleSlotId));return !confirmedAllocation(occupied)||sameRosterPerson(occupied,p)})
  .filter(p=>!assigned.some(a=>confirmedAllocation(a)&&sameRosterPerson(a,p)&&a.roleSlotId!==p.roleSlotId));
 return {cfg,slots,all,assigned,assignment,provider,providerSlotId:provider?plan.find(s=>inSlot(provider,s))?.roleSlotId:null,pending,unavailable,started,candidates};
}

export function providerFirstEligibility({state,candidate,member,roleSlotId,board,lineup}) {
 const slot=state.slots.find(s=>roleSlotId?s.roleSlotId===roleSlotId:String(s.member?._id)===String(member?._id));
 if(!slot)return {eligible:true};
 if(vocalistAllocationBlocked(board,slot.role,lineup))return {eligible:false,reason:'Confirm the lead vocalist before allocating the PA provider or other instrumentalists.'};
 if(state.provider){
  if(sameRosterPerson(state.provider,candidate)&&state.providerSlotId!==slot.roleSlotId)return {eligible:false,reason:'The PA provider is already allocated to another role.'};
  if(state.providerSlotId===slot.roleSlotId){
   const approved=(state.cfg.providers||[]).some(p=>sameRosterPerson(p.person,candidate)&&matches(p.rolePattern,slot.role));
   const capable=candidate?.capabilities?.paProvision===true&&candidate?.capabilities?.soundEngineering===true;
   if(!approved&&!capable)return {eligible:false,reason:'Replace this musician’s instrument and PA duties together, or confirm PA cover elsewhere first.'};
   return {eligible:true,requiredDuties:duties};
  }
  return {eligible:true,requiredDuties:[]};
 }
 if(state.pending&&!sameRosterPerson(state.pending,candidate))return {eligible:false,reason:'Wait for the PA-provider response before allocating the remaining players.'};
 const approved=(state.cfg.providers||[]).some(p=>sameRosterPerson(p.person,candidate)&&matches(p.rolePattern,slot.role));
 const capable=candidate?.capabilities?.paProvision===true&&candidate?.capabilities?.soundEngineering===true;
 if(!approved&&!capable)return {eligible:false,reason:'Confirm a band member providing PA and sound engineering before allocating the remaining players.'};
 const current=state.assignment(slot);
 if(confirmedAllocation(current)&&!sameRosterPerson(current,candidate))return {eligible:false,reason:'Keep the confirmed player in this slot; arrange PA through another available role or an explicit replacement.'};
 return {eligible:true,requiredDuties:duties,paDutyTransfer:confirmedAllocation(current)&&sameRosterPerson(current,candidate)};
}

// Preserve other essential duties (e.g. MD); the existing engineering allowance
// belongs to one PA provider rather than remaining attached to the bass slot.
export function providerFirstOfferTerms({slot,action,policy,current}) {
 const base=Number(slot.member.fee||0);
 if(!(base>0))return {fee:0,duties:action.duties,needsFee:true};
 const essential=(slot.member.additionalRoles||[]).filter(r=>r.isEssential&&r.role&&!/sound engineer|\bpa provision\b/i.test(r.role));
 const includesPa=action.duties.includes('PA Provision');
 const ownDuties=essential.map(r=>r.role);
 const allowance=includesPa?Number(policy.paAllocation.allowance||0):0;
 const alreadyPaidEngineering=(Array.isArray(current?.duties)?current.duties:[]).some(d=>/sound engineering/i.test(d));
 const fee=action.kind==='pa_handover'&&current?Number(current.totalFee||current.fee||base)+(alreadyPaidEngineering?0:allowance):base+essential.reduce((sum,r)=>sum+Number(r.additionalFee||0),0)+allowance;
 return {fee,duties:[...new Set([...action.duties,...ownDuties])],needsFee:false};
}
