import test from 'node:test';import assert from 'node:assert/strict';
import {createActMusicianTransferService,planActMusicianTransfer,musicianVideoKey} from '../services/actMusicianTransfer.js';
const pid='507f1f77bcf86cd799439011',sid='507f1f77bcf86cd799439012';
const source={_id:sid,musicianId:pid,musicianName:'Amy',musicianEmail:'amy@example.test',actName:'Amy Sue',videoLink1:'https://youtu.be/0sBtmPkFAF8?si=other',videoLink2:'https://youtube.com/shorts/-6fx2pr1poQ',videoLink3:'https://youtu.be/KDpxTH0EVkQ',extraInfo:'Submitted biography and live work details.',status:'pending'};
const profile={_id:pid,firstName:'Amy',lastName:'Sue',email:'amy@example.test',musicianSlug:'amy-s',bio:'Keep the more detailed existing biography.',functionBandVideoLinks:[{url:'https://youtube.com/watch?v=0sBtmPkFAF8',title:'Keep this title',moderationStatus:'approved'}],status:'pending'};
const value=(row,path)=>path.split('.').reduce((at,key)=>at?.[key],row);
const matches=(row,filter)=>Object.entries(filter).every(([key,expected])=>expected&&typeof expected==='object'&&'$exists'in expected?expected.$exists===(value(row,key)!==undefined):JSON.stringify(value(row,key))===JSON.stringify(expected));
function fixture(p=profile,s=source){let person=structuredClone(p),submission=structuredClone(s);const writes=[];const query=data=>({select(){return this;},lean:async()=>structuredClone(data)});
 const musicianModel={findById:()=>query(person),find:()=>query(person?[person]:[]),updateOne:async(filter,update)=>{if(!person||!matches(person,filter))return{modifiedCount:0};writes.push(update);person={...person,...structuredClone(update.$set)};return{modifiedCount:1};}};
 const submissionModel={findById:()=>query(submission),updateOne:async(filter,update)=>{if(!matches(submission,filter))return{matchedCount:0,modifiedCount:0};submission={...submission,...structuredClone(update.$set)};return{matchedCount:1,modifiedCount:1};}};
 const service=createActMusicianTransferService({submissionModel,musicianModel,now:()=>new Date('2026-12-03T19:30:00Z')});return{service,musicianModel,submissionModel,writes,person:()=>person,submission:()=>submission};}
const save=async f=>{const plan=await f.service.preview(sid);return f.service.transfer(sid,{expectedMusicianId:plan.musicianId,expectedFingerprint:plan.fingerprint});};
test('video identity matches YouTube short/watch/shorts links despite tracking parameters',()=>{
 assert.equal(musicianVideoKey(source.videoLink1),musicianVideoKey(profile.functionBandVideoLinks[0].url));
 assert.equal(musicianVideoKey('https://instagram.com/reel/abc/?utm_source=x'),musicianVideoKey('https://www.instagram.com/reel/abc/?igsh=y'));
 assert.equal(musicianVideoKey('javascript:alert(1)'),'');
});
test('check is read-only and identifies two missing videos without changing an existing biography',async()=>{
 const f=fixture();const plan=await f.service.preview(sid);assert.deepEqual(plan.videos.map(v=>v.state),['present','add','add']);assert.equal(plan.biographyAction,'keep');assert.equal(f.writes.length,0);
});
test('transfer merges missing media, preserves metadata and saves all submission notes privately',async()=>{
 const f=fixture();const result=await save(f);assert.equal(result.addedVideoCount,2);assert.equal(f.person().functionBandVideoLinks.length,3);
 assert.equal(f.person().functionBandVideoLinks[0].title,'Keep this title');assert.equal(f.person().bio,profile.bio);assert.equal(f.person().status,'pending');assert.equal(f.submission().status,'pending');
 assert.equal(f.person().actPreSubmissionImports[0].notes,source.extraInfo);assert.equal(f.person().actPreSubmissionImports[0].videoLinks.length,3);assert.equal(String(f.submission().musicianTransfer.musicianId),pid);
 assert.equal(f.person().tscApprovedFunctionBandVideoLinks,undefined);
});
test('repeating the action is idempotent, with no duplicate videos or imported notes',async()=>{
 const f=fixture();await save(f);const result=await save(f);assert.equal(result.addedVideoCount,0);assert.equal(result.alreadyUpToDate,true);assert.equal(f.person().actPreSubmissionImports.length,1);assert.equal(f.writes.length,1);
});
test('a biography fills only an empty biography, while short act notes stay in the private notes section',async()=>{
 const text='A detailed performer biography with live performance, repertoire and career information. '.repeat(3);
 const f=fixture({...profile,bio:''},{...source,extraInfo:text});await save(f);assert.equal(f.person().bio,text.trim());
 const short=fixture({...profile,bio:''},{...source,extraInfo:'Can perform with a band on request.'});await save(short);assert.equal(short.person().bio,'');assert.equal(short.person().actPreSubmissionImports[0].notes,'Can perform with a band on request.');
});
test('approved videos are recognised and are never demoted or duplicated',()=>{
 const plan=planActMusicianTransfer(source,{...profile,functionBandVideoLinks:[],tscApprovedOriginalBandVideoLinks:[{url:source.videoLink1}]});assert.equal(plan.videos[0].state,'present');
});
test('manager/performer mismatches need explicit confirmation and cannot write blindly',async()=>{
 const f=fixture(profile,{...source,isBandLeader:false,bandLeaderEmail:'manager@example.test'});const plan=await f.service.preview(sid);assert.equal(plan.confirmationRequired,true);
 await assert.rejects(f.service.transfer(sid,{expectedMusicianId:plan.musicianId,expectedFingerprint:plan.fingerprint}));assert.equal(f.writes.length,0);
 await f.service.transfer(sid,{expectedMusicianId:plan.musicianId,expectedFingerprint:plan.fingerprint,performerConfirmed:true});assert.equal(f.writes.length,1);
});
test('wrong profiles, stale previews and concurrent profile changes cannot overwrite data',async()=>{
 const f=fixture();const plan=await f.service.preview(sid);
 await assert.rejects(f.service.transfer(sid,{expectedMusicianId:'different',expectedFingerprint:plan.fingerprint}),error=>error.status===409);
 await assert.rejects(f.service.transfer(sid,{expectedMusicianId:pid,expectedFingerprint:'stale'}),error=>error.status===409);
 f.musicianModel.updateOne=async()=>({modifiedCount:0});await assert.rejects(save(f),error=>error.status===409);assert.equal(f.submission().musicianTransfer,undefined);
});
test('transferring a rejected act does not reopen or approve that act',async()=>{
 const f=fixture(profile,{...source,status:'rejected'});await save(f);assert.equal(f.submission().status,'rejected');assert.equal(f.person().status,'pending');
});
test('missing or ambiguous accounts are reported instead of creating another musician',async()=>{
 const f=fixture(null);await assert.rejects(f.service.preview(sid),error=>error.status===404);assert.equal(f.writes.length,0);
 f.musicianModel.find=()=>({select(){return this;},lean:async()=>[profile,{...profile,_id:'another'}]});await assert.rejects(f.service.preview(sid),error=>error.status===409);
});
test('unsafe video links are kept as source notes but never become active profile video links',async()=>{
 const f=fixture(profile,{...source,videoLink2:'javascript:alert(1)'});const result=await save(f);assert.equal(result.skippedVideoCount,1);assert.ok(f.person().functionBandVideoLinks.every(v=>!v.url.startsWith('javascript:')));assert.match(f.person().actPreSubmissionImports[0].videoLinks[1],/^javascript:/);
});

test('an already public profile with no reviewed biography does not publish imported notes automatically',async()=>{
 const text='Detailed new act application information that must be checked before publication. '.repeat(3);
 const f=fixture({...profile,bio:'',status:'approved'},{...source,extraInfo:text});const plan=await f.service.preview(sid);assert.equal(plan.biographyAction,'notes_only');await save(f);assert.equal(f.person().bio,'');assert.equal(f.person().actPreSubmissionImports[0].notes,text);
});

test('imported application details are excluded from ordinary musician queries',async()=>{
 const {default:Musician}=await import('../models/musicianModel.js');assert.equal(Musician.schema.path('actPreSubmissionImports').options.select,false);
});

test('transfer and private-note routes require admin access',async t=>{
 const {default:express}=await import('express');const {createServer}=await import('node:http');const {createActMusicianTransferRouter}=await import('../routes/actMusicianTransferRoutes.js');
 const f=fixture();const app=express();app.use(express.json());app.use(createActMusicianTransferRouter({service:f.service,adminAuth:(req,res,next)=>req.headers.authorization==='Bearer test-admin'?next():res.status(401).json({success:false})}));
 const server=createServer(app);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));const root=`http://127.0.0.1:${server.address().port}`;
 for(const [method,path] of [['POST',`/musician-transfer-preview/${sid}`],['POST',`/musician-transfer/${sid}`],['GET',`/musician-material/${pid}`]])assert.equal((await fetch(root+path,{method,headers:{'content-type':'application/json'},...(method==='POST'?{body:'{}'}:{})})).status,401);
 assert.equal(f.writes.length,0);
 const response=await fetch(root+`/musician-transfer-preview/${sid}`,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer test-admin'},body:'{}'});assert.equal(response.status,200);assert.equal((await response.json()).plan.musicianId,pid);
});
