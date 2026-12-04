import test from 'node:test';
import assert from 'node:assert/strict';
import Round from '../models/originalRoundModel.js';
import Reservation from '../models/originalReservationModel.js';
import Submission from '../models/originalSubmissionModel.js';
import Future from '../models/originalRoleReservationModel.js';
import Invitation from '../models/originalInvitationModel.js';
import { originalRoleInvitationEligible } from '../services/originalsRoleInvitationService.js';
const q=value=>({lean:async()=>value,select:()=>q(value)});
const project={_id:'project',ownerId:'owner',currentRoundId:'round',state:'role_round_open'};
const job={musicianId:'player',to:'player@music.co.uk',roundId:'round',roleName:'Guitar'};
const round={_id:'round',state:'open',type:'instrument',roleName:'Guitar',slotLimit:3};
function setup(t,{reservations=[],profile={},submissions=[]}={}){
 t.mock.method(Round,'findById',()=>q(round));t.mock.method(Round,'find',()=>q([round]));
 t.mock.method(Reservation,'find',()=>q(reservations));t.mock.method(Submission,'find',()=>q(submissions));t.mock.method(Future,'find',()=>q([]));t.mock.method(Invitation,'find',()=>q([]));
 return{findOne:filter=>{assert.equal(filter._id,'player');assert.ok(filter.$or.length);return q({_id:'player',email:job.to,role:'musician',status:'approved',...profile});}};
}
test('only current open roles with capacity invite eligible matching musicians',async t=>{
 const musicianRepository=setup(t);assert.equal(await originalRoleInvitationEligible({job,project,musicianRepository,now:new Date()}),true);
 for(const change of [{state:'paused'},{currentRoundId:'next'}])assert.equal(await originalRoleInvitationEligible({job,project:{...project,...change},musicianRepository,now:new Date()}),false);
});
test('a filled round or an existing active recording reservation cancels recruitment',async t=>{
 const reservations=[1,2,3].map(n=>({_id:String(n),roundId:'round',musicianId:'other'+n,state:'active',expiresAt:new Date(Date.now()+60000)}));
 const musicianRepository=setup(t,{reservations});assert.equal(await originalRoleInvitationEligible({job,project,musicianRepository,now:new Date()}),false);
 reservations.splice(1);reservations[0].musicianId='player';assert.equal(await originalRoleInvitationEligible({job,project,musicianRepository,now:new Date()}),false);
});
test('deleted profiles and changed recipient addresses are not sent old queued invitations',async t=>{
 for(const profile of [{profileDeletedAt:new Date()},{email:'changed@music.co.uk'},{status:'pending'}]){
  const musicianRepository=setup(t,{profile});assert.equal(await originalRoleInvitationEligible({job,project,musicianRepository,now:new Date()}),false);
 }
});
