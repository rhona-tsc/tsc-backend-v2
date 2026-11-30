import test from 'node:test';import assert from 'node:assert/strict';
import {nextPaActions} from '../services/paAllocationService.js';
import {paAllocationState,paCandidateEligibility} from '../utils/paAllocation.js';
import {regionalLineup} from '../utils/regionalLineup.js';
const p=id=>({musicianId:id,firstName:id,name:id});
const members=[{...p('shamyra'),_id:'v',instrument:'Lead Female Vocal'}, {...p('paolo'),_id:'g',instrument:'Electric Guitar',fee:200,deputies:[p('david'),p('jules'),p('regular-guitar')]},{...p('chris'),_id:'b',instrument:'Bass Guitar',fee:200,deputies:[p('greg'),p('frazer'),p('ewan'),p('regular-bass')]}];
const lineup={bandMembers:members};
const policy={paAllocation:{enabled:true,regions:['south'],guitarRole:'Electric Guitar',bassRole:'Bass Guitar',firstBassProvider:p('ewan'),guitarProviders:[p('david'),p('jules')],bassProviders:[p('ewan'),p('greg'),p('frazer')],allowance:100}};
const slot=role=>role==='Electric Guitar'?'electric-guitar-1':'bass-guitar-1';
const assignment=(id,role,status='confirmed',pa=false)=>({...p(id),role,status,roleSlotId:slot(role),duties:pa?['PA Provision','Sound Engineering']:[]});
const board=(assignedMusicians=[])=>({county:'London',bookingStatus:'confirmed',assignedMusicians,lineupComposition:members.map(m=>m.instrument)});
const no=id=>({...p(id),reply:'no',roleSlotId:slot(id==='paolo'?'Electric Guitar':'Bass Guitar')});
const context=(b=board(),history=[])=>({board:b,lineup,policy,history});
const actions=(b,h=[],extra={})=>nextPaActions({...context(b,h),...extra});
test('initial availability checks include both originals together and never start from an untouched booking',()=>{
 assert.deepEqual(actions(board()),[]);
 const a=actions(board(),[],{startOriginals:true});assert.deepEqual(a.map(x=>x.candidates[0].musicianId),['paolo','chris']);
 assert.deepEqual(a[0].duties,['PA Provision','Sound Engineering']);assert.deepEqual(a[1].duties,[]);
});
test('a pending Christopher response does not trigger Ewan or a second PA provider',()=>{
 const b=board([assignment('chris','Bass Guitar','offered')]);
 assert.deepEqual(actions(b,[no('paolo')]),[]);
 const pending=board([assignment('paolo','Electric Guitar','offered',true),assignment('chris','Bass Guitar','declined')]);
 assert.deepEqual(actions(pending,[no('chris')]),[]);
});
test('both originals unavailable: Ewan first, then David, Jules, Greg and Frazer',()=>{
 const h=[no('paolo'),no('chris')],b=board();
 for(const expected of ['ewan','david','jules','greg','frazer']){
  const a=actions(b,h)[0];assert.equal(a.candidates[0].musicianId,expected);h.push(no(expected));
 }
 const last=actions(b,h)[0];assert.deepEqual(last.candidates,[]);assert.deepEqual(last.duties,['PA Provision','Sound Engineering']);
});
test('regular bass and guitar deputies wait for confirmed PA provision',()=>{
 const h=[no('paolo'),no('chris')];
 for(const [candidate,instrument]of [[p('regular-bass'),'Bass Guitar'],[p('regular-guitar'),'Electric Guitar']])assert.equal(paCandidateEligibility({...context(board(),h),candidate,member:members.find(m=>m.instrument===instrument),roleSlotId:slot(instrument)}).eligible,false);
 const b=board([assignment('david','Electric Guitar','confirmed',true)]);
 assert.equal(paCandidateEligibility({...context(b,h),candidate:p('regular-bass'),member:members[2],roleSlotId:slot('Bass Guitar')}).eligible,true);
 assert.equal(actions(b,h)[0].slot.role,'Bass Guitar');
 const ewan=board([assignment('ewan','Bass Guitar','confirmed',true)]);
 assert.equal(actions(ewan,h)[0].slot.role,'Electric Guitar');
});
test('a departing Ewan is replaced on bass/PA while the guitarist stays allocated',()=>{
 const ewan={...assignment('ewan','Bass Guitar','withdrawn',true),withdrawnAt:new Date(),acceptedAt:new Date()};
 const b=board([ewan,assignment('regular-guitar','Electric Guitar')]);
 assert.equal(paAllocationState(context(b)).lockedRole,'Bass Guitar');
 assert.deepEqual(actions(b)[0].candidates.map(p=>p.musicianId),['greg','frazer']);
});
test('a departing Paolo keeps guitar/PA, except for a fresh PA-inclusive handover to an allocated Ewan',()=>{
 const paolo={...assignment('paolo','Electric Guitar','withdrawn',true),withdrawnAt:new Date()};
 const regular=board([paolo,assignment('chris','Bass Guitar')]);
 assert.deepEqual(actions(regular)[0].candidates.map(p=>p.musicianId),['david','jules']);
 const b=board([paolo,assignment('ewan','Bass Guitar')]);
 const a=actions(b)[0];assert.equal(a.kind,'pa_handover');assert.equal(a.candidates[0].musicianId,'ewan');assert.deepEqual(a.duties,['PA Provision','Sound Engineering']);
 assert.equal(paCandidateEligibility({...context(b),candidate:p('regular-guitar'),member:members[1],roleSlotId:slot('Electric Guitar')}).eligible,false);
});
test('when the other musician is committed the fallback never silently replaces them',()=>{
 const b=board([{...assignment('paolo','Electric Guitar','withdrawn',true),withdrawnAt:new Date()},assignment('chris','Bass Guitar')]);
 const a=actions(b,[no('david'),no('jules')])[0];assert.deepEqual(a.candidates,[]);assert.equal(a.slot.role,'Electric Guitar');
});
test('northern bookings and other acts keep their existing allocation behavior',()=>{
 assert.equal(paAllocationState({...context({...board(),county:'Yorkshire'})}),null);
 assert.equal(paCandidateEligibility({...context(board()),policy:null,candidate:p('regular-guitar'),member:members[1]}).eligible,true);
});
test('regional originals retain stable role IDs and fees and remove themselves from their own deputy pool',()=>{
 const regional={regionalOriginals:[{instrument:'Electric Guitar',region:'north',primary:p('darren'),additionalRoles:[],fee:200}]};
 const l={bandMembers:[{...members[1],deputies:[p('darren'),p('will')]}]};
 const n=regionalLineup(l,regional,{county:'Yorkshire'});
 assert.equal(n.bandMembers[0].musicianId,'darren');assert.equal(n.bandMembers[0]._id,'g');assert.deepEqual(n.bandMembers[0].deputies.map(p=>p.musicianId),['will']);assert.equal(n.bandMembers[0].fee,200);assert.deepEqual(regionalLineup(l,regional,{county:'London'}),l);
});

test('a southern original can be a northern deputy without becoming their own southern fallback',async()=>{
 const {eligibleRosterDeputies}=await import('../utils/rosterEligibility.js');
 const matt={...p('matt'),_id:'keys',instrument:'Keyboard',regions:['south'],deputies:[{...p('matt'),regions:['north'],regionalPriority:{north:0}}, {...p('other'),regions:['south']}]};
 assert.deepEqual(eligibleRosterDeputies({member:matt,lineup:{bandMembers:[matt]},county:'London'}).map(p=>p.musicianId),['other']);
 const north=regionalLineup({bandMembers:[matt]},{regionalOriginals:[{instrument:'Keyboard',region:'north',primary:p('gabrielle')}]},{county:'Yorkshire'});
 assert.deepEqual(eligibleRosterDeputies({member:north.bandMembers[0],lineup:north,county:'Yorkshire'}).map(p=>p.musicianId),['matt']);
});

test('a pending or declined PA-only handover preserves the existing bass commitment and fee',async()=>{
 const {assignmentAfterPaOffer,paDutyOnlyDecline}=await import('../utils/paAllocation.js');
 const accepted={...assignment('ewan','Bass Guitar'),fee:200,totalFee:200};
 const offered={...assignment('ewan','Bass Guitar','offered',true),fee:300,totalFee:300};
 assert.equal(assignmentAfterPaOffer(accepted,offered,true),accepted);
 assert.equal(paDutyOnlyDecline({meta:{paDutyTransferOnly:true}},'NO_LOC'),true);
 assert.equal(paDutyOnlyDecline({meta:{paDutyTransferOnly:true}},'NO_ALL'),false);
 const b=board([{...assignment('paolo','Electric Guitar','withdrawn',true),withdrawnAt:new Date()},accepted]);
 const h=[{musicianId:'ewan',reply:'no',meta:{paDutyTransferOnly:true},roleSlotId:'bass-guitar-1'}];
 const a=actions(b,h)[0];assert.equal(a.kind,'pa_provider');assert.deepEqual(a.candidates.map(p=>p.musicianId),['david','jules']);
});

test('declining additional PA duties is not a date-wide availability decline',async()=>{
 const {isExplicitAvailabilityDecline}=await import('../services/availabilityPriorDeclines.js');
 const person={musicianId:'ewan',dateISO:'2027-06-01',formattedAddress:'London'};
 const row={musicianId:'ewan',dateISO:person.dateISO,formattedAddress:'London',messageSid:'sent',reply:'no',meta:{paDutyTransferOnly:true}};
 assert.equal(isExplicitAvailabilityDecline(row,person),false);
 assert.equal(isExplicitAvailabilityDecline({...row,reply:'unavailable'},person),true);
});

test('PA ownership survives a replacement offer overwriting the withdrawn provider row',()=>{
 const b=board([assignment('greg','Bass Guitar','declined',true)]);
 const h=[no('paolo'),no('chris'),{...p('ewan'),role:'Bass Guitar',duties:'Bass Guitar · PA Provision · Sound Engineering',reply:'yes',createdAt:new Date()},no('greg')];
 const s=paAllocationState(context(b,h));assert.equal(s.lockedRole,'Bass Guitar');
 assert(actions(b,h)[0].candidates.every(p=>p.role==='Bass Guitar'));
});

test('an unanswered PA offer can advance after its request expires, without marking date-wide unavailability',()=>{
 const b=board([assignment('david','Electric Guitar','unfilled',true)]);
 b.assignedMusicians[0].offerRequestId='david-request';
 const h=[no('paolo'),no('chris'),no('ewan'),{...p('david'),enquiryId:'david-request',roleSlotId:'electric-guitar-1',duties:'Electric Guitar · PA Provision · Sound Engineering',reply:null,deliveryStatus:'sent',autoEscalatedAt:new Date()}];
 assert.equal(actions(b,h)[0].candidates[0].musicianId,'jules');
});

test('job-board acceptance cannot add PA duties that were not offered',async()=>{
 const {validatePaOfferDuties}=await import('../utils/paAllocation.js');
 const check={eligible:true,requiredDuties:['PA Provision','Sound Engineering']};
 assert.equal(validatePaOfferDuties(check,{duties:'Electric Guitar'}).eligible,false);
 assert.equal(validatePaOfferDuties(check,{duties:'Electric Guitar · PA Provision'}).eligible,false);
 assert.equal(validatePaOfferDuties(check,{duties:'Electric Guitar · PA Provision · Sound Engineering'}).eligible,true);
 assert.equal(validatePaOfferDuties({eligible:true},{duties:'Electric Guitar'}).eligible,true);
});
