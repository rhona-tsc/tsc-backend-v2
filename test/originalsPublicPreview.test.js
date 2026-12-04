import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import Project from '../models/originalProjectModel.js';
import Round from '../models/originalRoundModel.js';
import Reservation from '../models/originalReservationModel.js';
import Submission from '../models/originalSubmissionModel.js';
import { publicOriginalProject, getPublicOriginal, listPublicOriginals } from '../controllers/originalsPublicController.js';
const id='111111111111111111111111';
const project={_id:id,title:'Our song',description:'A creative brief',genres:['Pop'],ownerAnonymous:true,ownerCreditName:'Sleepless',ownerName:'Secret Real Name',ownerEmail:'private@example.test',ownerId:'private-owner',currentRoundId:'round',state:'role_round_open',moderation:{status:'approved'},requestedRoles:[{name:'Drums',recordingOrder:1},{name:'Guitar',recordingOrder:2}],ownerAgreement:{secret:true}};
const q=value=>({lean:async()=>value,select:()=>q(value),sort:()=>q(value)});
const response=()=>({code:200,status(code){this.code=code;return this;},set(){return this;},json(body){this.body=body;return this;}});
test('public overview includes only creative details, anonymous role counts and the owner alias',()=>{
 const result=publicOriginalProject(project,{round:{_id:'round',roleName:'Guitar',type:'instrument',state:'open',slotLimit:3},reservations:[{_id:'r',state:'active',expiresAt:new Date(Date.now()+60000),musicianId:'secret-competitor'}],submissions:[{roleName:'Drums',state:'accepted',musicianId:'secret-drummer'}]});
 assert.equal(result.ownerName,'Sleepless');assert.equal(result.roles[0].status,'Recording approved');assert.equal(result.roles[1].availablePlaces,2);
 for(const secret of ['Secret Real Name','private@example.test','secret-competitor','secret-drummer','ownerAgreement','ownerId','musicianId','currentRoundId'])assert.ok(!JSON.stringify(result).includes(secret),secret);
});
test('public controller uses approved/live restrictions and never returns draft data',async t=>{
 let filter;t.mock.method(Project,'findOne',f=>{filter=f;return q(null);});
 const res=response();await getPublicOriginal({params:{id}},res);assert.equal(res.code,404);assert.equal(filter['moderation.status'],'approved');assert.ok(!filter.state.$in.includes('draft'));assert.ok(!filter.state.$in.includes('paused'));
});
test('public list drops private fields and validates project IDs without database access',async t=>{
 t.mock.method(Project,'find',()=>q([project]));const res=response();await listPublicOriginals({},res);assert.equal(res.body.projects[0].ownerName,'Sleepless');assert.equal(res.body.projects[0].ownerEmail,undefined);
 t.mock.method(Project,'findOne',()=>assert.fail('invalid id must not reach MongoDB'));const invalid=response();await getPublicOriginal({params:{id:'not-an-id'}},invalid);assert.equal(invalid.code,404);
});
test('anonymous visitors can read the overview while workspace and reservation writes remain authenticated',async t=>{
 const {default:router}=await import('../routes/originalsRoutes.js');
 t.mock.method(Project,'findOne',()=>q(project));t.mock.method(Round,'findById',()=>q({roleName:'Guitar',state:'open',slotLimit:3}));t.mock.method(Reservation,'find',()=>q([]));t.mock.method(Submission,'find',()=>q([]));
 const app=express();app.use(express.json());app.use('/api/originals',router);const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));t.after(()=>new Promise(r=>server.close(r)));
 const base=`http://127.0.0.1:${server.address().port}/api/originals`;
 const preview=await fetch(`${base}/public/projects/${id}`);assert.equal(preview.status,200);assert.equal((await preview.json()).project.title,'Our song');
 for(const [method,path]of [['GET',`projects/${id}/workspace`],['POST',`projects/${id}/role-reservations`],['POST','rounds/round/reservations']]){const res=await fetch(`${base}/${path}`,{method});assert.notEqual((await res.json()).success,true,path);}
});
