import test from 'node:test';
import assert from 'node:assert/strict';
import Preferences from '../models/musicianEmailPreferenceModel.js';
import { announceCurrentOriginalRound } from '../controllers/originalsRoundRecruitmentController.js';
import { originalsTransactionStore } from './helpers/originalsTransactionStore.js';
const owner='111111111111111111111111',projectId='222222222222222222222222',roundId='333333333333333333333333';
function setup(t){t.mock.method(Preferences,'find',()=>({lean:async()=>[]}));return originalsTransactionStore(t,{projects:[{_id:projectId,ownerId:owner,currentRoundId:roundId,state:'role_round_open',moderation:{status:'approved'},requestedRoles:[{name:'Piano / keys'}]}],rounds:[{_id:roundId,projectId,type:'instrument',state:'open',roleName:'Piano / keys',slotLimit:3,recruitmentEmailRequestedAt:null,recruitmentEmailPending:false}]});}
const response=()=>({code:200,status(code){this.code=code;return this;},json(body){this.body=body;return this;}});
test('an owner who missed the checkbox can request the current round announcement exactly once',async t=>{
 const store=setup(t),req={params:{roundId},user:{id:owner}};
 let res=response();await announceCurrentOriginalRound(req,res);assert.equal(res.code,200);assert.ok(store.data.rounds[0].recruitmentEmailRequestedAt);assert.equal(store.data.rounds[0].recruitmentEmailPending,false);
 const at=+store.data.rounds[0].recruitmentEmailRequestedAt;res=response();await announceCurrentOriginalRound(req,res);assert.equal(res.code,200);assert.equal(+store.data.rounds[0].recruitmentEmailRequestedAt,at);assert.equal(res.body.invitationEmails.alreadyRequested,true);
});
test('a member cannot email everyone and a closed round cannot be announced',async t=>{
 const store=setup(t);let res=response();await announceCurrentOriginalRound({params:{roundId},user:{id:projectId}},res);assert.equal(res.code,403);assert.equal(store.data.rounds[0].recruitmentEmailPending,false);
 store.data.rounds[0].state='closed';res=response();await announceCurrentOriginalRound({params:{roundId},user:{id:owner}},res);assert.equal(res.code,409);assert.equal(store.data.rounds[0].recruitmentEmailPending,false);
});
