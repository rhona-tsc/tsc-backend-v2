import test from 'node:test';
import assert from 'node:assert/strict';
import {paCandidateEligibility,paAllocationState,validatePaOfferDuties} from '../utils/paAllocation.js';
import {nextPaActions} from '../services/paAllocationService.js';
import {providerFirstOfferTerms} from '../utils/providerFirstPa.js';
import {rosterEligibility,eligibleRosterDeputies} from '../utils/rosterEligibility.js';
const p=musicianId=>({musicianId,name:musicianId});
const members=[{...p('noelle'),_id:'v',instrument:'Lead Female Vocal',fee:300},{...p('ewan'),_id:'b',instrument:'Bass Guitar',fee:200,additionalRoles:[{role:'Sound Engineering',isEssential:true,additionalFee:125},{role:'Musical Directing',isEssential:true,additionalFee:100}],deputies:[p('gustavo')]},{...p('renes'),_id:'k',instrument:'Keyboard',fee:200,deputies:[p('stuart'),p('lisandro')]},{...p('jose'),_id:'g',instrument:'Electric Guitar',fee:200,deputies:[p('andre')]},{...p('lya'),_id:'d',instrument:'Drums',fee:200,deputies:[p('felipe'),p('hector')]}];
const lineup={bandMembers:members};
const providers=[['ewan','^Bass Guitar'],['renes','^Keyboard$'],['stuart','^Keyboard$'],['hector','^Drums$']].map(([name,rolePattern])=>({person:p(name),rolePattern}));
const policy={paAllocation:{enabled:true,mode:'provider_first',providers,allowance:125,regions:['south','north','scotland']}};
const a=(who,role,pa=false,status='confirmed')=>({...p(who),role,roleSlotId:`${role.toLowerCase().replace(/[^a-z0-9]+/g,'-')}-1`,status,duties:pa?['PA Provision','Sound Engineering']:[]});
const singer=a('noelle','Lead Female Vocal');
const board=(assignedMusicians=[singer],started=true)=>({county:'London',bookingStatus:'confirmed',assignedMusicians,allocation:started?{paAllocationStartedAt:new Date()}:undefined});
const ctx=(b=board(),history=[])=>({board:b,lineup,policy,history});
const check=(who,role,b=board(),history=[])=>paCandidateEligibility({...ctx(b,history),candidate:p(who),member:members.find(m=>m.instrument===role),roleSlotId:a(who,role).roleSlotId});

test('vocalist first, then exactly one PA-provider offer, with original members first',()=>{
 assert.deepEqual(nextPaActions(ctx(board([]))),[]);
 assert.deepEqual(nextPaActions(ctx(board([singer],false))),[]);
 const actions=nextPaActions(ctx());assert.equal(actions.length,1);
 assert.deepEqual(actions[0].candidates.map(c=>c.musicianId),['ewan','renes','stuart','hector']);
 assert.deepEqual(actions[0].duties,['PA Provision','Sound Engineering']);
 assert.equal(check('ewan','Bass Guitar',board([])).eligible,false);
});
test('every other instrument waits for confirmed PA; a pending offer is insufficient',()=>{
 for(const [who,role]of [['gustavo','Bass Guitar'],['andre','Electric Guitar'],['felipe','Drums']])assert.equal(check(who,role).eligible,false);
 const pending=board([singer,a('renes','Keyboard',true,'offered')]);
 assert.deepEqual(nextPaActions(ctx(pending)),[]);assert.equal(check('stuart','Keyboard',pending).eligible,false);
 const secured=board([singer,a('renes','Keyboard',true)]);
 for(const [who,role]of [['gustavo','Bass Guitar'],['andre','Electric Guitar'],['felipe','Drums']])assert.equal(check(who,role,secured).eligible,true);
 assert.deepEqual(nextPaActions(ctx(secured)).map(x=>x.slot.role),['Bass Guitar','Electric Guitar','Drums']);
});
test('PA provider declines advance to keys and then drums without committing other slots',()=>{
 const h=[];for(const expected of ['ewan','renes','stuart','hector']){const action=nextPaActions(ctx(board(),h))[0];assert.equal(action.candidates[0].musicianId,expected);h.push({...p(expected),reply:'no'});}
 assert.deepEqual(nextPaActions(ctx(board(),h))[0].candidates,[]);
});
test('confirmed slots stay intact and an existing capable member receives a PA-only handover',()=>{
 const b=board([singer,a('gustavo','Bass Guitar'),{...a('renes','Keyboard'),fee:200,totalFee:200}]);
 const s=paAllocationState(ctx(b));assert.deepEqual(s.candidates.map(c=>c.musicianId),['renes','hector']);assert.equal(s.candidates[0].transfer,true);
 assert.equal(check('renes','Keyboard',b).paDutyTransfer,true);
 assert.equal(check('ewan','Bass Guitar',b).eligible,false);
 const confirmed=board([singer,a('renes','Keyboard',true),a('gustavo','Bass Guitar')]);
 assert.equal(check('andre','Electric Guitar',confirmed).eligible,true);
});
test('PA withdrawal blocks remaining players again, preserving other confirmed members',()=>{
 const departed={...a('renes','Keyboard',true,'withdrawn'),withdrawnAt:new Date()};
 const b=board([singer,a('gustavo','Bass Guitar'),departed,a('jose','Electric Guitar')]);
 assert.equal(check('felipe','Drums',b).eligible,false);
 assert.deepEqual(nextPaActions(ctx(b))[0].candidates.map(c=>c.musicianId),['stuart','hector']);
});
test('existing engineering allowance transfers once while MD and agreed handover fees remain intact',()=>{
 const bass={member:members[1]},keys={member:members[2]};
 const provider=providerFirstOfferTerms({slot:bass,action:{kind:'pa_provider',duties:['PA Provision','Sound Engineering']},policy});
 assert.equal(provider.fee,425);assert.ok(provider.duties.includes('Musical Directing'));
 assert.equal(providerFirstOfferTerms({slot:keys,action:{kind:'pa_provider',duties:['PA Provision','Sound Engineering']},policy}).fee,325);
 assert.equal(providerFirstOfferTerms({slot:bass,action:{kind:'remaining_instrument',duties:[]},policy}).fee,300);
 assert.equal(providerFirstOfferTerms({slot:bass,action:{kind:'pa_handover',duties:['PA Provision','Sound Engineering']},policy,current:{totalFee:425,duties:['Sound Engineering','Musical Directing']}}).fee,425);
 assert.equal(providerFirstOfferTerms({slot:{member:{fee:null}},action:{kind:'pa_provider',duties:['PA Provision','Sound Engineering']},policy}).needsFee,true);
});
test('PA responsibilities cannot be silently added on acceptance of an instrument-only offer',()=>{
 const eligibility=check('renes','Keyboard');
 assert.equal(validatePaOfferDuties(eligibility,{duties:'Keyboard'}).eligible,false);
 assert.equal(validatePaOfferDuties(eligibility,{duties:'Keyboard · PA Provision · Sound Engineering'}).eligible,true);
});
test('location and identity holds block deputies despite a default UK country value',()=>{
 const held={...policy,pendingMatches:[{...p('lisandro'),blocked:true,reason:'Confirm current UK location and profile name.'}]};
 assert.equal(rosterEligibility({candidate:p('lisandro'),member:members[2],lineup,policy:held}).eligible,false);
 assert.deepEqual(eligibleRosterDeputies({member:members[2],lineup,policy:held}).map(x=>x.musicianId),['stuart']);
});
test('the enquiry-only trio can use bass/PA without inventing a keys or guitar slot',()=>{
 const trio={bandMembers:[members[0],{...members[1],instrument:'Bass Guitar / Musical Director / PA and Backing Tracks'},{...p('percussion'),_id:'p',instrument:'Percussion',fee:200,deputies:[p('hector')]}]};
 const a=nextPaActions({...ctx(),lineup:trio})[0];assert.equal(a.candidates[0].musicianId,'ewan');assert.match(a.slot.role,/Bass Guitar/);
});
test('an explicitly confirmed singer providing PA and engineering also secures cover',()=>{
 const secured=board([a('noelle','Lead Female Vocal',true)]);
 assert.equal(paAllocationState(ctx(secured)).provider.musicianId,'noelle');
 assert.equal(check('andre','Electric Guitar',secured).eligible,true);
 assert(nextPaActions(ctx(secured)).every(action=>action.kind==='remaining_instrument'));
});
test('a historical PA-only assignment does not silently confirm sound engineering',()=>{
 const incomplete={...a('renes','Keyboard',true),duties:['PA Provision']};
 assert.equal(paAllocationState(ctx(board([singer,incomplete]))).provider,undefined);
 assert.equal(check('andre','Electric Guitar',board([singer,incomplete])).eligible,false);
});
test('an unknown event county cannot bypass the PA prerequisite',()=>{
 const b=board();b.county='';b.address='Venue TBC';
 assert.ok(paAllocationState(ctx(b)));
 assert.equal(check('andre','Electric Guitar',b).eligible,false);
});
test('an unassigned percussion slot uses its approved pool after PA is secured',()=>{
 const trio={bandMembers:[members[0],members[1],{_id:'percussion',instrument:'Percussion',fee:200,deputies:[p('rodrigo'),p('hector')]}]};
 const b=board([singer,a('ewan','Bass Guitar',true)]);
 const action=nextPaActions({...ctx(b),lineup:trio})[0];
 assert.equal(action.slot.role,'Percussion');assert.deepEqual(action.candidates.map(p=>p.musicianId),['rodrigo','hector']);
});
