import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express from 'express';
import { createActVideoRevisionService, buildActVideoRevisionMessage, replacementVideoLinks } from '../services/actVideoRevision.js';
import { createActVideoRevisionRouter } from '../routes/actVideoRevisionRoutes.js';
const id='507f1f77bcf86cd799439011',token='a'.repeat(64),newUrl='https://youtu.be/dQw4w9WgXcQ';
const base={_id:id,status:'pending',actName:'Suphena',bandLeaderName:'Suphena',bandLeaderEmail:'act@example.test',musicianEmail:'submitter@example.test',videoLink1:'https://youtu.be/old12345678',extraInfo:'Keep these notes',inviteCodeHash:'unchanged'};
const read=(value,path)=>path.split('.').reduce((current,key)=>current?.[key],value);
const put=(value,path,next)=>{const keys=path.split('.');let target=value;for(const key of keys.slice(0,-1))target=target[key]??=( {} );target[keys.at(-1)]=structuredClone(next);};
const matches=(row,filter)=>Boolean(row)&&Object.entries(filter).every(([path,value])=>{
 const actual=read(row,path);
 if(value&&typeof value==='object'&&!Array.isArray(value)&&!(value instanceof Date)){
  if('$exists' in value)return value.$exists?actual!==undefined:actual===undefined;
  if('$gt' in value)return actual>value.$gt;
 }
 return actual===value;
});
function fixture(seed=base){
 let row=structuredClone(seed),time=new Date('2026-12-03T19:00:00Z'),calls=0;
 const emails=[],writes=[];
 const query=value=>({select(){return this;},lean:async()=>structuredClone(value)});
 const apply=(filter,update)=>{
  if(!matches(row,filter))return false;
  writes.push(structuredClone(update));
  for(const [key,value]of Object.entries(update.$set||{}))put(row,key,value);
  for(const key of Object.keys(update.$unset||{})){const parts=key.split('.');let target=row;for(const part of parts.slice(0,-1))target=target?.[part];if(target)delete target[parts.at(-1)];}
  for(const [key,value]of Object.entries(update.$push||{})){const list=read(row,key)||[];list.push(structuredClone(value));put(row,key,list);}
  return true;
 };
 const model={findById:()=>query(row),findOne:filter=>query(matches(row,filter)?row:null),findOneAndUpdate:async(filter,update)=>apply(filter,update)?structuredClone(row):null,
  updateOne:async(filter,update)=>({modifiedCount:apply(filter,update)?1:0})};
 const options={model,now:()=>time,makeToken:()=> (++calls===1?token:'b'.repeat(64)),mailer:async email=>{emails.push(email);return {ok:true};}};
 return {model,emails,writes,options,service:()=>createActVideoRevisionService(options),row:()=>row,advance:days=>{time=new Date(time.getTime()+days*86400000);}};
}
const request=(service,requestId='request-1234567890')=>service.request(id,{note:'The video is unavailable.',requestId,expectedRecipient:base.bandLeaderEmail});
test('preview is read-only and shows the actual saved recipient and resubmission wording',async()=>{
 const f=fixture();const preview=await f.service().preview(id,'Your video is private.');
 assert.equal(preview.to,base.bandLeaderEmail);assert.match(preview.text,/still like your act to be considered/);assert.match(preview.text,/private/);assert.match(preview.text,/personal resubmission link/);
 assert.equal(f.emails.length,0);assert.equal(f.writes.length,0);assert.equal(f.row().status,'pending');
});
test('request emails a private link, stores only a hash and leaves the act open without changing its videos',async()=>{
 const f=fixture();const result=await request(f.service());
 assert.equal(f.emails.length,1);assert.match(f.emails[0].text,new RegExp(token));assert.equal(f.emails[0].to,base.bandLeaderEmail);
 assert.equal(f.row().status,'pending');assert.equal(f.row().videoLink1,base.videoLink1);assert.equal(f.row().inviteCodeHash,'unchanged');
 assert.equal(f.row().videoRevision.status,'awaiting');assert.equal(f.row().videoRevision.deliveryState,'sent');
 assert.notEqual(f.row().videoRevision.tokenHash,token);assert.equal(f.row().videoRevision.expiresAt.toISOString(),'2027-01-02T19:00:00.000Z');
 assert.doesNotMatch(JSON.stringify(result),new RegExp(token));assert.equal(result.videoRevision.recipient,base.bandLeaderEmail);
});
test('repeated and concurrent requests do not send duplicate emails',async()=>{
 const f=fixture(),service=f.service();await request(service);assert.equal((await request(service)).alreadySent,true);assert.equal(f.emails.length,1);
 await assert.rejects(request(service,'different-request-12345'),error=>error.status===409);assert.equal(f.emails.length,1);
 const concurrent=fixture(),shared=concurrent.service();const results=await Promise.allSettled([request(shared,'concurrent-request-one'),request(shared,'concurrent-request-two')]);
 assert.equal(results.filter(result=>result.status==='fulfilled').length,1);assert.equal(concurrent.emails.length,1);
});
test('a mail failure does not mark an unsent request as awaiting and a failed resend preserves the previous link',async()=>{
 const f=fixture();f.options.mailer=async()=>({ok:false});await assert.rejects(request(f.service()),error=>error.status===502);
 assert.equal(f.row().videoRevision.status,'none');assert.equal(f.row().videoRevision.deliveryState,'failed');assert.equal(f.row().videoRevision.tokenHash,undefined);
 const resend=fixture();await request(resend.service());const originalHash=resend.row().videoRevision.tokenHash;
 resend.advance(1);resend.options.mailer=async()=>{throw new Error('SMTP refused');};await assert.rejects(request(resend.service(),'resend-request-1234567'));
 assert.equal(resend.row().videoRevision.status,'awaiting');assert.equal(resend.row().videoRevision.tokenHash,originalHash);assert.equal((await resend.service().get(token)).actName,'Suphena');
});
test('accepted emails retain their working link if recording delivery success fails',async()=>{
 const f=fixture();f.model.updateOne=async()=>{throw new Error('Database unavailable');};await assert.rejects(request(f.service()));
 assert.equal(f.emails.length,1);assert.equal(f.row().videoRevision.status,'awaiting');assert.equal((await f.service().get(token)).actName,'Suphena');
});
test('recipient changes, missing contacts and closed submissions cannot send',async()=>{
 const f=fixture();await assert.rejects(f.service().request(id,{requestId:'valid-request-1234567',expectedRecipient:'different@example.test'}),error=>error.status===409);assert.equal(f.emails.length,0);
 for(const row of [{...base,bandLeaderEmail:'',musicianEmail:''},{...base,status:'approved'},{...base,status:'rejected'}]){
  const candidate=fixture(row);await assert.rejects(request(candidate.service()));assert.equal(candidate.writes.length,0);assert.equal(candidate.emails.length,0);
 }
});
test('opening a link does not consume it and returns only the act name and video links',async()=>{
 const f=fixture();await request(f.service());const count=f.writes.length;
 assert.deepEqual(await f.service().get(token),{actName:'Suphena',videoLinks:[base.videoLink1]});await f.service().get(token);assert.equal(f.writes.length,count);
 await assert.rejects(f.service().get('invalid'),error=>error.status===410);f.advance(31);await assert.rejects(f.service().get(token),error=>error.status===410);
});
test('replacement updates the same open submission, keeps history, consumes the link and never approves automatically',async()=>{
 const f=fixture();await request(f.service());assert.deepEqual(await f.service().submit(token,[newUrl]),{received:true});
 assert.equal(f.row().videoLink1,newUrl);assert.equal(f.row().videoRevision.status,'received');assert.equal(f.row().status,'pending');
 assert.equal(f.row().extraInfo,base.extraInfo);assert.equal(f.row().bandLeaderEmail,base.bandLeaderEmail);assert.equal(f.row().inviteCodeHash,'unchanged');
 assert.deepEqual(f.row().videoLinkHistory[0].links,[base.videoLink1]);assert.equal(f.row().videoRevision.tokenHash,undefined);
 await assert.rejects(f.service().submit(token,[newUrl]),error=>error.status===410);assert.equal(f.row().videoLinkHistory.length,1);
});
test('unchanged, unsafe, duplicated or too many links cannot complete a request',async()=>{
 const f=fixture();await request(f.service());
 for(const links of [[base.videoLink1],['javascript:alert(1)'],['https://user:pass@example.test/a'],[],[newUrl,newUrl],[newUrl,newUrl,newUrl,newUrl]]) await assert.rejects(f.service().submit(token,links),error=>error.status===400);
 assert.equal(f.row().videoRevision.status,'awaiting');assert.equal(f.row().videoLink1,base.videoLink1);
 assert.deepEqual(replacementVideoLinks(['https://vimeo.com/123456789/abc123']),['https://vimeo.com/123456789/abc123']);
});
test('email HTML escapes submitted act names and admin explanations',()=>{
 const email=buildActVideoRevisionMessage({...base,actName:'<img src=x onerror=alert(1)>\r\nInjected header'},'<script>bad</script>','https://admin.example.test/replace');
 assert.doesNotMatch(email.html,/<script>|<img src=x/);assert.match(email.html,/&lt;script&gt;/);assert.doesNotMatch(email.subject,/[\r\n]/);
});
test('routes require admin authentication for emails; the private form exposes no contact details',async t=>{
 const f=fixture(),service=f.service();const app=express();app.use(express.json());app.use(createActVideoRevisionRouter({service,adminAuth:(req,res,next)=>req.headers.authorization==='Bearer test-admin'?next():res.status(401).json({success:false})}));
 const server=createServer(app);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));const baseUrl=`http://127.0.0.1:${server.address().port}`;
 for(const path of [`/video-revision-preview/${id}`,`/request-video-revision/${id}`])assert.equal((await fetch(baseUrl+path,{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status,401);
 const response=await fetch(baseUrl+`/request-video-revision/${id}`,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer test-admin'},body:JSON.stringify({requestId:'route-request-123456',expectedRecipient:base.bandLeaderEmail})});assert.equal(response.status,200);
 const publicResponse=await fetch(baseUrl+`/video-revision/${token}`);assert.equal(publicResponse.headers.get('cache-control'),'no-store');const payload=await publicResponse.json();assert.deepEqual(Object.keys(payload).sort(),['actName','success','videoLinks']);
 const saved=await fetch(baseUrl+`/video-revision/${token}`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({videoLinks:[newUrl],status:'approved',bandLeaderEmail:'hijack@example.test'})});assert.equal(saved.status,200);assert.equal(f.row().status,'pending');assert.equal(f.row().bandLeaderEmail,base.bandLeaderEmail);
});
