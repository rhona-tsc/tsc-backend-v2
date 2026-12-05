import test from 'node:test';
import assert from 'node:assert/strict';
import { originalsTransactionStore } from './helpers/originalsTransactionStore.js';
import { acceptAfterOriginalRecordingWindows, requireOriginalRecordingWindowsComplete, extendOriginalRecordingWindow } from '../services/originalsRoundFairnessService.js';
import { closeOriginalRoundApplications } from '../controllers/originalsRoundApplicationsController.js';
import { createOriginalRecordingReservation } from '../services/originalsReservationService.js';
import { queueOriginalRoundsReady, originalRoundReadyEligible } from '../services/originalsRoundReadyService.js';
import { advanceOriginalRound } from '../services/originalsRoundProgressionService.js';
import { originalReviewStatus } from '../services/originalsReviewService.js';
const projectId='111111111111111111111111',roundId='222222222222222222222222',owner='333333333333333333333333';
const now=new Date('2026-12-05T10:00:00Z');
const setup=(t,extra={})=> originalsTransactionStore(t,{
 projects:[{_id:projectId,ownerId:owner,currentRoundId:roundId,state:'role_round_open',moderation:{status:'approved'},title:'Song',requestedRoles:[{name:'Guitar'},{name:'Keys'}]}],
 rounds:[{_id:roundId,projectId,state:'open',type:'instrument',roleName:'Guitar',sequence:1,slotLimit:3,applicationsClosedAt:null,selectionSealedAt:null}],
 reservations:[{_id:'working',projectId,roundId,state:'active',slotHeld:true,expiresAt:new Date(+now+3600000),reservedAt:now}],
 musicians:[{_id:owner,email:'owner@example.test',firstName:'Owner'}],...extra});
const response=()=>({code:200,status(n){this.code=n;return this;},json(body){this.body=body;return this;}});
test('no owner or admin acceptance can commit while another slot is active',async t=>{
 const s=setup(t);let accepted=false;await assert.rejects(acceptAfterOriginalRecordingWindows({roundId,now,commit:async()=>{accepted=true;}}),{status:409});assert.equal(accepted,false);assert.equal(s.data.rounds[0].applicationsClosedAt,null);
});
test('extended deadlines and revision windows protect the round; released and expired slots do not',async t=>{
 const s=setup(t);s.data.reservations[0].state='released';await requireOriginalRecordingWindowsComplete(roundId,{now});
 s.data.reservations[0].state='active';s.data.reservations[0].expiresAt=new Date(+now-1);await requireOriginalRecordingWindowsComplete(roundId,{now});
 s.data.submissions.push({_id:'rev',roundId,state:'submitted',revisionSession:{status:'editing',expiresAt:new Date(+now+1000)}});await assert.rejects(requireOriginalRecordingWindowsComplete(roundId,{now}),{status:409});
});
test('successful acceptance closes new admission atomically and rollback retains the round on save failure',async t=>{
 const s=setup(t);s.data.reservations[0].state='submitted';
 await assert.rejects(acceptAfterOriginalRecordingWindows({roundId,now,commit:async()=>{throw new Error('storage failed');}}),/storage failed/);assert.equal(s.data.rounds[0].selectionSealedAt,null);
 await acceptAfterOriginalRecordingWindows({roundId,now,commit:async()=>{}});assert.equal(+s.data.rounds[0].applicationsClosedAt,+now);assert.equal(+s.data.rounds[0].selectionSealedAt,+now);
});
test('closing applications preserves every existing slot and blocks public, invited and advance recording admissions',async t=>{
 const s=setup(t);const before=structuredClone(s.data.reservations);const res=response();await closeOriginalRoundApplications({params:{roundId},body:{},user:{id:owner}},res);assert.equal(res.code,200);assert.deepEqual(s.data.reservations,before);
 await assert.rejects(createOriginalRecordingReservation({round:s.data.rounds[0],musicianId:'new',roleName:'Guitar',now}),/closed to new applicants/);
 const stranger=response();await closeOriginalRoundApplications({params:{roundId},body:{},user:{id:'outsider'}},stranger);assert.equal(stranger.code,403);
});
test('old already-approved takes still cannot bypass the next-round guard',async t=>{
 const s=setup(t,{submissions:[{_id:'old-approved',projectId,roundId,state:'accepted',category:'contribution',roleName:'Guitar'}]});await assert.rejects(advanceOriginalRound({projectId,fromRoundId:roundId,type:'instrument',roleName:'Keys',user:{id:owner},now}),{status:409});assert.equal(s.data.rounds.length,1);
});
test('owner email waits for last slot, queues once and is cancelled if a new active window appears',async t=>{
 const s=setup(t);await queueOriginalRoundsReady({now});assert.equal(s.data.emails.length,0);
 s.data.reservations[0].expiresAt=new Date(+now-1);await queueOriginalRoundsReady({now});await queueOriginalRoundsReady({now});assert.equal(s.data.emails.length,1);assert.equal(s.data.emails[0].kind,'round_ready');assert.match(s.data.emails[0].text,/Everyone holding a recording place/);
 assert.equal(await originalRoundReadyEligible(s.data.emails[0],s.data.projects[0],now),true);
 s.data.reservations.push({_id:'new',roundId,state:'active',slotHeld:true,expiresAt:new Date(+now+1000)});assert.equal(await originalRoundReadyEligible(s.data.emails[0],s.data.projects[0],now),false);
});
test('extension and selection serialize; an approved extension must be honoured',async t=>{
 const s=setup(t);Object.assign(s.data.reservations[0],{extensionRequest:{status:'pending'},extensionCount:0});
 await extendOriginalRecordingWindow({reservationId:'working',hours:12,now});assert.equal(+s.data.reservations[0].expiresAt,+now+13*3600000);await assert.rejects(acceptAfterOriginalRecordingWindows({roundId,now,commit:async()=>{}}),{status:409});
 s.data.reservations[0].state='submitted';await acceptAfterOriginalRecordingWindows({roundId,now,commit:async()=>{}});s.data.reservations[0].extensionRequest.status='pending';await assert.rejects(extendOriginalRecordingWindow({reservationId:'working',hours:12,now}),/Selection has started/);
});
test('owner review poll refreshes when a recording slot expires without a new submission',()=>{
 const reservations=[{state:'active',slotHeld:true,expiresAt:new Date(+now+1000)}];assert.notEqual(originalReviewStatus([],reservations,now).signature,originalReviewStatus([],reservations,new Date(+now+1001)).signature);
});
