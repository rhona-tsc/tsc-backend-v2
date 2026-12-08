import test from 'node:test';import assert from 'node:assert/strict';
import Act from '../models/actModel.js';import Musician from '../models/musicianModel.js';import Board from '../models/bookingBoardItem.js';import Policy from '../models/actRosterPolicy.js';import Message from '../models/EnquiryMessage.js';import Availability from '../models/availabilityModel.js';
process.env.GOOGLE_CLIENT_ID='';process.env.GOOGLE_CLIENT_SECRET='';process.env.GOOGLE_REDIRECT_URI='';
const {offerBookingRole,confirmBookingRole}=await import('../controllers/allocationController.js');
const ids={act:'111111111111111111111111',board:'222222222222222222222222',guitar:'333333333333333333333333',bass:'444444444444444444444444',paolo:'555555555555555555555555',chris:'666666666666666666666666',david:'777777777777777777777777',regular:'888888888888888888888888'};
const person=musicianId=>({musicianId});
function fixture(t){
 const guitar={_id:ids.guitar,musicianId:ids.paolo,instrument:'Electric Guitar',fee:200,deputies:[person(ids.david),person(ids.regular)]},bass={_id:ids.bass,musicianId:ids.chris,instrument:'Bass Guitar',fee:200,deputies:[person(ids.regular)]};
 const act={_id:ids.act,lineups:[{_id:'999999999999999999999999',bandMembers:[guitar,bass]}]};
 const board={_id:ids.board,lineupId:'999999999999999999999999',actId:ids.act,eventDateISO:'2027-08-01',county:'London',address:'London',lineupComposition:['Electric Guitar','Bass Guitar'],assignedMusicians:[],performanceTimes:{}};
 const history=[{musicianId:ids.paolo,roleSlotId:'electric-guitar-1',reply:'no'},{musicianId:ids.chris,roleSlotId:'bass-guitar-1',reply:'no'}];
 const policy={paAllocation:{enabled:true,allowance:100,regions:['south'],guitarRole:'Electric Guitar',bassRole:'Bass Guitar',firstBassProvider:person(ids.regular),guitarProviders:[person(ids.david)],bassProviders:[]}};
 t.mock.method(Board,'findOne',async()=>board);t.mock.method(Act,'findById',()=>({lean:async()=>act}));t.mock.method(Policy,'findOne',()=>({lean:async()=>policy}));
 const query=data=>({lean:async()=>data,select:()=>({lean:async()=>[]})});
 t.mock.method(Message,'find',()=>query(history));t.mock.method(Availability,'find',()=>query([]));
 t.mock.method(Musician,'findById',id=>({lean:async()=>({_id:id,firstName:'Example',lastName:'Musician',email:'example@example.test',phone:'+447000000000'})}));
 const req={body:{bookingBoardItemId:ids.board,musicianId:ids.david,role:'Electric Guitar',roleSlotId:'electric-guitar-1',fee:300,duties:[],dryRun:true},user:{role:'admin'}};
 const res={code:200,status(n){this.code=n;return this},json(body){this.body=body;return this}};
 return{board,req,res,history,policy,act};
}
test('manual offers for regular instruments cannot bypass the PA prerequisite',async t=>{
 const f=fixture(t);f.req.body.role='Bass Guitar';f.req.body.roleSlotId='bass-guitar-1';f.req.body.musicianId='999999999999999999999999';
 await offerBookingRole(f.req,f.res);assert.equal(f.res.code,409);assert.match(f.res.body.message,/PA provision/);
});
test('manual confirmations enforce the same PA prerequisite',async t=>{
 const f=fixture(t);f.req.body.role='Bass Guitar';f.req.body.roleSlotId='bass-guitar-1';f.req.body.musicianId='999999999999999999999999';
 await confirmBookingRole(f.req,f.res);assert.equal(f.res.code,409);assert.match(f.res.body.message,/PA provision/);
});
test('an approved guitar/PA deputy can be previewed through the normal offer endpoint',async t=>{
 const f=fixture(t);await offerBookingRole(f.req,f.res);assert.equal(f.res.code,200);assert.equal(f.res.body.success,true);assert.equal(f.res.body.dryRun,true);assert.deepEqual(f.res.body.duties,['PA Provision','Sound Engineering']);
});


test('automatic PA dispatch previews the correct instrument and total fee as the chain changes roles',async t=>{
 const f=fixture(t);t.mock.method(Board,'findById',()=>({lean:async()=>f.board}));t.mock.method(Board,'exists',async()=>false);
 const {processBookingPaAllocation}=await import('../services/paAllocationService.js');
 const first=await processBookingPaAllocation(ids.board,{dryRun:true});
 assert.equal(first.actions[0].musicianId,ids.regular);assert.equal(first.actions[0].role,'Bass Guitar');assert.equal(first.actions[0].fee,300);
 f.history.push({musicianId:ids.regular,reply:'no',roleSlotId:'bass-guitar-1'});
 const next=await processBookingPaAllocation(ids.board,{dryRun:true});
 assert.equal(next.actions[0].musicianId,ids.david);assert.equal(next.actions[0].role,'Electric Guitar');assert.equal(next.actions[0].fee,300);
 assert.deepEqual(next.actions[0].duties,['PA Provision','Sound Engineering']);
});

test('automatic dispatch respects allocation holds before creating a PA offer',async t=>{
 const f=fixture(t);f.board.allocationHolds=[{roleSlotId:'bass-guitar-1',active:true},{roleSlotId:'electric-guitar-1',active:true}];
 t.mock.method(Board,'findById',()=>({lean:async()=>f.board}));t.mock.method(Board,'exists',async()=>false);
 const {processBookingPaAllocation}=await import('../services/paAllocationService.js');
 const result=await processBookingPaAllocation(ids.board,{dryRun:true});assert.deepEqual(result.actions,[]);
});

function providerFixture(t){
 const f=fixture(t);
 const singer={_id:'aaaaaaaaaaaaaaaaaaaaaaaa',musicianId:'bbbbbbbbbbbbbbbbbbbbbbbb',instrument:'Lead Female Vocal',fee:300};
 const keys={_id:'cccccccccccccccccccccccc',musicianId:ids.david,instrument:'Keyboard',fee:200,deputies:[]};
 f.act.lineups[0].bandMembers.push(singer,keys);
 f.board.lineupComposition=['Lead Female Vocal','Electric Guitar','Bass Guitar','Keyboard'];
 f.board.allocation={paAllocationStartedAt:new Date()};
 f.board.assignedMusicians=[{musicianId:singer.musicianId,role:'Lead Female Vocal',roleSlotId:'lead-female-vocal-1',status:'confirmed'}];
 f.policy.paAllocation={enabled:true,mode:'provider_first',regions:['south'],allowance:125,providers:[{person:person(ids.david),rolePattern:'^Keyboard$'}]};
 f.req.body.musicianId=ids.paolo;
 return f;
}
test('Band Salsa manual offers and confirmations both hold every ordinary instrument until PA is confirmed',async t=>{
 const f=providerFixture(t);
 await offerBookingRole(f.req,f.res);assert.equal(f.res.code,409);assert.match(f.res.body.message,/PA/);
 const response={...f.res,code:200,body:null};
 await confirmBookingRole(f.req,response);assert.equal(response.code,409);assert.match(response.body.message,/PA/);
});
test('a Band Salsa keys/PA offer carries explicit duties and the saved allowance',async t=>{
 const f=providerFixture(t);f.req.body.role='Keyboard';f.req.body.roleSlotId='keyboard-1';f.req.body.musicianId=ids.david;f.req.body.fee=325;
 await offerBookingRole(f.req,f.res);assert.equal(f.res.code,200);assert.equal(f.res.body.dryRun,true);assert.deepEqual(f.res.body.duties,['PA Provision','Sound Engineering']);
 t.mock.method(Board,'findById',()=>({lean:async()=>f.board}));t.mock.method(Board,'exists',async()=>false);
 const {processBookingPaAllocation}=await import('../services/paAllocationService.js');
 const result=await processBookingPaAllocation(ids.board,{dryRun:true});assert.equal(result.actions[0].role,'Keyboard');assert.equal(result.actions[0].fee,325);
});
test('a missing original profile is held for review instead of silently selecting their deputy',async t=>{
 const f=providerFixture(t);f.board.assignedMusicians.push({musicianId:ids.david,role:'Keyboard',roleSlotId:'keyboard-1',status:'confirmed',duties:['PA Provision','Sound Engineering']});
 f.history.splice(0);t.mock.method(Board,'findById',()=>({lean:async()=>f.board}));t.mock.method(Board,'exists',async()=>false);
 t.mock.method(Musician,'findById',id=>({lean:async()=>id===ids.paolo?null:{_id:id,phone:'+447000000000'}}));
 const {processBookingPaAllocation}=await import('../services/paAllocationService.js');
 const result=await processBookingPaAllocation(ids.board,{dryRun:true});assert.ok(result.actions.some(a=>a.role==='Electric Guitar'&&a.route==='original_contact_needs_review'));
 assert.ok(!result.actions.some(a=>a.role==='Electric Guitar'&&a.route==='act_deputy'));
});
