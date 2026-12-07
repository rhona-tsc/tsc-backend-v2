import test from 'node:test';import assert from 'node:assert/strict';
import { canonicalOriginalRecruitmentRole, queueOriginalInstrumentDigests, prepareOriginalInstrumentDigest } from '../services/originalsInstrumentDigestService.js';
const query=v=>({select(){return this;},sort(){return this;},lean:async()=>v});
const projects=['a','b'].map(_id=>({_id,title:`Song ${_id}`,currentRoundId:`r${_id}`,description:'A friendly song',moderation:{status:'approved'},state:'role_round_open',ownerId:'owner'}));
const rounds=projects.map(p=>({_id:p.currentRoundId,type:'instrument',state:'open',roleName:'Guitar'}));
const musician={_id:'m',firstName:'Alex',email:'alex@gmail.com',role:'musician',status:'approved'};
const projectRepository={find:()=>query(projects),findById:id=>query(projects.find(p=>p._id===id))},roundRepository={findById:id=>query(rounds.find(r=>r._id===id))},musicianRepository={find:()=>query([musician]),findById:()=>query(musician)},preferenceRepository={find:()=>query([])},assetRepository={findOne:()=>query(null)};
test('two guitar projects are one per-recipient weekly email, deduplicated on retries',async()=>{
 const records=new Map();const emailRepository={updateOne:async({eventKey},{$setOnInsert})=>{if(records.has(eventKey))return{upsertedCount:0};records.set(eventKey,$setOnInsert);return{upsertedCount:1};}};
 const options={week:'2026-12-08',queue:true,projectRepository,roundRepository,musicianRepository,preferenceRepository,emailRepository,eligible:async()=>true};
 const a=await queueOriginalInstrumentDigests(options);const b=await queueOriginalInstrumentDigests(options);assert.equal(a.groups[0].queued,1);assert.equal(b.groups[0].queued,0);assert.equal(records.size,1);const job=[...records.values()][0];assert.equal(job.digestProjects.length,2);assert.match(job.text,/Song a/);assert.match(job.text,/Song b/);assert.ok(!job.text.includes('ORIGINALS_INVITATION_'));
});
test('preview queues nothing, aliases group guitars together and bass never becomes guitar',async()=>{
 assert.equal(canonicalOriginalRecruitmentRole('Electric guitar'),'Guitar');assert.equal(canonicalOriginalRecruitmentRole('Bass guitar'),'Bass');assert.equal(canonicalOriginalRecruitmentRole('Piano / keys'),'Keys');
 await queueOriginalInstrumentDigests({week:'2026-12-08',projectRepository,roundRepository,musicianRepository,preferenceRepository,emailRepository:{updateOne:()=>assert.fail('preview')},eligible:async()=>true});
});
test('delivery removes a filled anchor project but retains the other available project and secure guide links',async()=>{
 const job={musicianId:'m',to:'alex@gmail.com',roleName:'Guitar',digestProjects:projects.map(p=>({projectId:p._id,roundId:p.currentRoundId,roleName:'Guitar'}))};
 const prepared=await prepareOriginalInstrumentDigest(job,{projectRepository,musicianRepository,preferenceRepository,assetRepository:{findOne:()=>query({_id:'guide'})},eligible:async({project})=>project._id==='b',playbackFor:()=>({listenUrl:'https://secure/listen',audioUrl:'https://secure/audio'})});
 assert.ok(!prepared.text.includes('Song a'));assert.match(prepared.text,/Song b/);assert.match(prepared.html,/https:\/\/secure\/audio/);
 const none=await prepareOriginalInstrumentDigest(job,{projectRepository,musicianRepository,preferenceRepository,assetRepository,eligible:async()=>false});assert.equal(none,null);
});
test('unsubscribed recipients are suppressed before queueing and at delivery',async()=>{
 const {musicianEmailHash}=await import('../utils/musicianEmailPreferences.js');const prefs={find:()=>query([{emailHash:musicianEmailHash(musician.email),originalsOpportunities:false}])};
 const r=await queueOriginalInstrumentDigests({week:'2026-12-08',queue:true,projectRepository,roundRepository,musicianRepository,preferenceRepository:prefs,emailRepository:{updateOne:()=>assert.fail('suppressed')},eligible:async()=>true});assert.equal(r.groups[0].eligibleRecipients,0);
 assert.equal(await prepareOriginalInstrumentDigest({musicianId:'m',to:musician.email},{projectRepository,musicianRepository,preferenceRepository:prefs,assetRepository}),null);
});
test('the production outbox sends one digest even when its first project has closed',async t=>{
 const { originalsTransactionStore }=await import('./helpers/originalsTransactionStore.js');const {deliverOriginalProjectEmails}=await import('../services/originalsProjectEmailService.js');
 const now=new Date('2026-12-08T10:00:00Z');
 const s=originalsTransactionStore(t,{projects:projects.map(p=>({...p})),rounds:[{...rounds[0],state:'closed'},{...rounds[1],slotLimit:3}],musicians:[{...musician,instrument:'Guitar'}],emails:[{_id:'digest',kind:'role_digest',projectId:'a',roleName:'Guitar',musicianId:'m',to:musician.email,digestProjects:projects.map(p=>({projectId:p._id,roundId:p.currentRoundId,roleName:'Guitar'})),state:'queued',sendAfter:now,attempts:0,subject:'stale',text:'stale',html:'stale'}]});
 const sent=[];await deliverOriginalProjectEmails({now,preferenceRepository,emailSender:async mail=>{sent.push(mail);return{ok:true,messageId:'receipt'};}});
 assert.equal(sent.length,1);assert.match(sent[0].text,/Song b/);assert.ok(!sent[0].text.includes('Song a'));assert.equal(sent[0].opportunityCategory,'originals');assert.equal(s.data.emails[0].state,'sent');assert.equal(s.data.emails[0].messageId,'receipt');
});
