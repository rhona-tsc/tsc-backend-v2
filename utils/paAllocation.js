import {bookingAssignments,bookingRolePlan,confirmedAllocation} from './bookingAllocationPolicy.js';
import {rosterRegion,sameRosterPerson} from './rosterEligibility.js';
import {normaliseAllocationRole} from './allocationRoles.js';
import {providerFirstState,providerFirstEligibility} from './providerFirstPa.js';
const role=p=>normaliseAllocationRole(p?.role||p?.instrument||p?.meta?.role||String(p?.duties||'').split(' · ')[0]);
const active=p=>!p?.withdrawnAt&&!['declined','cancelled','removed','unavailable','withdrawn','replaced'].includes(String(p?.status||'').toLowerCase());
export const paDuties=['PA Provision','Sound Engineering'];
export const hasPaDuty=p=> (Array.isArray(p?.duties)?p.duties:String(p?.duties||'').split(' · ')).some(d=>/^PA Provision$/i.test(String(d).trim()));
export const paProviderProfile=p=>(p?.capabilities?.paProvision===true && p?.capabilities?.soundEngineering===true) || (p?.other_skills||[]).some(s=>/^Sound Engineering with PA & Lights Provision$/i.test(String(s).trim()));
const id=p=>String(p?.musicianId||p?._id||'');
const refused=p=>['no','unavailable','withdrawn','declined'].includes(String(p?.reply||p?.status||'').toLowerCase())||Boolean(p?.withdrawnAt);
export function paAllocationState({board={},lineup,policy,history=[]}={}) {
 const cfg=policy?.paAllocation;
 if(cfg?.enabled && cfg.mode==='provider_first')return providerFirstState({board,lineup,policy,history});
 if(!cfg?.enabled || !(cfg.regions||['south']).includes(rosterRegion({county:board.county,address:board.address||board.venueAddress})))return null;
 const plan=bookingRolePlan(board,lineup),guitar=plan.find(s=>s.role===cfg.guitarRole),bass=plan.find(s=>s.role===cfg.bassRole);
 if(!guitar?.member||!bass?.member)return null;
 const slots=[guitar,bass],all=bookingAssignments(board),assigned=all.filter(active);
 const inSlot=(a,s)=>a.roleSlotId?a.roleSlotId===s.roleSlotId:role(a)===s.role;
 const assignment=s=>assigned.find(a=>inSlot(a,s));
 const started=all.some(a=>slots.some(s=>inSlot(a,s))&&['offered','accepted','confirmed','declined','unavailable','withdrawn','cancelled','posted_to_job_board'].includes(a.status))||history.some(h=>slots.some(s=>inSlot(h,s)));
 const provider=assigned.find(a=>confirmedAllocation(a)&&hasPaDuty(a)&&slots.some(s=>inSlot(a,s)));
 const expired=a=>history.some(h=>h.enquiryId===a.offerRequestId&&(h.autoEscalatedAt||h.reminderPausedAt));
 const pending=assigned.find(a=>!expired(a)&&['offered','pending'].includes(a.status)&&hasPaDuty(a)&&slots.some(s=>inSlot(a,s))) || history.find(h=>!h.reply&&!h.autoEscalatedAt&&!h.reminderPausedAt&&['queued','pending','sent','delivered','read'].includes(h.deliveryStatus)&&hasPaDuty(h)&&slots.some(s=>inSlot(h,s)));
 const unavailable=new Set([...history,...all].filter(p=>refused(p)||(p.autoEscalatedAt&&p.reply!=='yes')).map(id).filter(Boolean));
 const checkedOriginal=s=>unavailable.has(id(s.member))||confirmedAllocation(assignment(s));
 const originalsChecked=checkedOriginal(guitar)&&checkedOriginal(bass);
 // Once the other instrument is committed, do not silently displace that musician.
 const committed=slots.filter(s=>confirmedAllocation(assignment(s)));
 const withdrawnProvider=all.filter(a=>hasPaDuty(a)&&(a.withdrawnAt||a.withdrawalSource||a.acceptedAt&&refused(a))&&refused(a)&&slots.some(s=>inSlot(a,s))).at(-1);
 const priorConfirmedProvider=history.filter(h=>hasPaDuty(h)&&h.reply==='yes').sort((a,b)=>new Date(a.repliedAt||a.createdAt||0)-new Date(b.repliedAt||b.createdAt||0)).at(-1);
 const previousProvider=withdrawnProvider||priorConfirmedProvider;
 const ewanBass=assignment(bass);
 const transfer=!provider&&ewanBass&&confirmedAllocation(ewanBass)&&sameRosterPerson(ewanBass,cfg.firstBassProvider)&&unavailable.has(id(guitar.member))&&!unavailable.has(id(ewanBass));
 const lockedRole=committed.length===1?slots.find(s=>s!==committed[0])?.role:previousProvider?role(previousProvider):'';
 const candidates=transfer?[{...cfg.firstBassProvider,role:bass.role,transfer:true}]:[
  ...(originalsChecked&&!committed.length&&!previousProvider?[{...cfg.firstBassProvider,role:bass.role}]:[]),
  ...(cfg.guitarProviders||[]).map(p=>({...p,role:guitar.role})),
  ...(cfg.bassProviders||[]).map(p=>({...p,role:bass.role})),
 ].filter((p,i,a)=>(!lockedRole||p.role===lockedRole)&&!unavailable.has(id(p))&&a.findIndex(x=>id(x)===id(p)&&x.role===p.role)===i);
 return {cfg,guitar,bass,slots,all,assigned,assignment,provider,pending,started,originalsChecked,unavailable,transfer,lockedRole,withdrawnProvider:previousProvider,candidates};
}
export function paCandidateEligibility({candidate,member,roleSlotId,board,lineup,policy,history=[]}) {
 const state=paAllocationState({board,lineup,policy,history});
 if(!state)return {eligible:true};
 if(state.cfg.mode==='provider_first')return providerFirstEligibility({state,candidate,member,roleSlotId,board,lineup});
 const slot=state.slots.find(s=>s.roleSlotId===roleSlotId||(!roleSlotId&&s.role===role(member)));
 if(!slot)return {eligible:true};
 const current=state.assignment(slot);
 const initialOriginal=sameRosterPerson(candidate,slot.member);
 if(state.provider){
  if(role(state.provider)===slot.role) {
   if(sameRosterPerson(candidate,state.provider))return {eligible:true,requiredDuties:paDuties};
   if(!paProviderProfile(candidate)&&![state.cfg.firstBassProvider,...state.cfg.guitarProviders,...state.cfg.bassProviders].some(p=>sameRosterPerson(p,candidate)))return {eligible:false,reason:'This musician must replace the allocated instrument and PA duties.'};
   return {eligible:true,requiredDuties:paDuties};
  }
  if(sameRosterPerson(candidate,state.provider))return {eligible:false,reason:'The PA provider is already allocated to the other instrument.'};
  return {eligible:true,requiredDuties:[]};
 }
 // The two originals can be checked concurrently. Other regular deputies wait.
 if(!state.withdrawnProvider&&initialOriginal&&slot.role===state.bass.role&&(!current||sameRosterPerson(current,candidate)))return {eligible:true,requiredDuties:[]};
 if(initialOriginal&&slot.role===state.guitar.role)return {eligible:true,requiredDuties:paDuties};
 if(state.pending&&!sameRosterPerson(state.pending,candidate))return {eligible:false,reason:'Wait for the pending PA-provider response before allocating the remaining bass or guitar role.'};
 if(!state.originalsChecked&&!state.pending&&!state.withdrawnProvider)return {eligible:false,reason:'Check Paolo and Christopher first; the PA fallback depends on both responses.'};
 if(state.lockedRole&&slot.role!==state.lockedRole&&!state.transfer)return {eligible:false,reason:'Replace the departing PA provider on the same instrument; the other musician is already allocated.'};
 const providers=slot.role===state.bass.role?[state.cfg.firstBassProvider,...state.cfg.bassProviders]:state.cfg.guitarProviders;
 const approved=providers.some(p=>sameRosterPerson(p,candidate));
 if(!approved&&!paProviderProfile(candidate))return {eligible:false,reason:'PA provision must be allocated before a regular bass or guitar deputy.'};
 if(state.transfer&&!sameRosterPerson(candidate,state.cfg.firstBassProvider))return {eligible:false,reason:'Offer the PA handover to Ewan on bass before replacing the guitarist.'};
 return {eligible:true,requiredDuties:paDuties,paDutyTransfer:Boolean(state.transfer)};
}

export const paDutyOnlyDecline=(message,replyType)=>message?.meta?.paDutyTransferOnly===true&&replyType==='NO_LOC';
export const assignmentAfterPaOffer=(previous,candidate,paDutyTransfer)=>paDutyTransfer&&previous?previous:candidate;

// A job-board reply must not silently add responsibilities absent from the offer.
export function validatePaOfferDuties(eligibility,message) {
 if(!eligibility?.requiredDuties?.includes('PA Provision'))return eligibility;
 const offered=(Array.isArray(message?.duties)?message.duties:String(message?.duties||'').split(' · ')).map(s=>String(s).trim().toLowerCase());
 return paDuties.every(d=>offered.includes(d.toLowerCase()))?eligibility:{...eligibility,eligible:false,reason:'Send an offer explicitly including PA provision and sound engineering before confirming this combined role.'};
}
