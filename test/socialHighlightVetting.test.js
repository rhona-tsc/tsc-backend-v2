import test from 'node:test';
import assert from 'node:assert/strict';
import {hostedVideoIdentity,frameOffsets,parseAssessment,vettingDecision,vetHostedHighlight} from '../services/socialHighlightVettingService.js';
const musicianId='6afdf8476466d0601dc60e8d';
const url=`https://res.cloudinary.com/tsc/video/upload/v123/musicians/${musicianId}/social/instagram/clip.mp4`;
const safe={performance:true,clean:true,uncertain:false,summary:'Clear musical performance',flags:[]};
const reply=value=>({choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}]});
test('only this musician’s own immutable Cloudinary asset can be analysed',()=>{
  assert.equal(hostedVideoIdentity(url,musicianId,'tsc').publicId,`musicians/${musicianId}/social/instagram/clip`);
  for(const bad of [url.replace('res.cloudinary.com','res.cloudinary.com.evil.test'),url.replace('/tsc/','/other/'),url+'?redirect=elsewhere',url.replace('v123/','so_1/v123/'),url.replace(musicianId,'111111111111111111111111')])assert.throws(()=>hostedVideoIdentity(bad,musicianId,'tsc'));
});
test('coverage includes start, one-second samples and last tenth; long/unknown clips held',()=>{
  assert.deepEqual(frameOffsets(2.5),[0,1,2,2.4]);
  for(const n of [NaN,0,-1,121,Infinity])assert.throws(()=>frameOffsets(n));
});
test('never approves incomplete, uncertain, flagged or non-performance assessments',()=>{
  assert.equal(vettingDecision([safe,safe]).status,'approved');
  for(const second of [{...safe,uncertain:true},{...safe,performance:false},{...safe,clean:false},{...safe,flags:[{type:'contact',evidence:'@example',seconds:1}]}])assert.equal(vettingDecision([safe,second]).status,'held');
  assert.equal(vettingDecision([safe]).status,'held');
});
test('invalid output, truncation and impossible evidence cannot approve',()=>{
  for(const r of [reply({...safe,clean:'yes'}),{...reply(safe),choices:[{finish_reason:'length',message:{content:JSON.stringify(safe)}}]},reply({...safe,flags:[{type:'contact',evidence:'email',seconds:999}]})])assert.throws(()=>parseAssessment(r,3));
});
const mockCloud={config:()=>({cloud_name:'tsc'}),api:{resource:async()=>({duration:2.5,width:720,height:1280,version:123})},url:(id,opts)=>`https://res.cloudinary.com/tsc/video/upload/${opts.format==='mp3'?'br_64k':'so_'+opts.start_offset}/v123/${id}.${opts.format}`};
test('full audio and all visual batches must pass; one flagged image holds whole clip',async()=>{
  const oldFetch=global.fetch;global.fetch=async()=>new Response(new Uint8Array([1,2,3]),{headers:{'content-type':'audio/mpeg'}});
  try{
    const calls=[];
    const client={chat:{completions:{create:async req=>{calls.push(req);return reply(calls.length===1?safe:{...safe,clean:false,flags:[{type:'branding',evidence:'Other Band',seconds:2}]});}}}};
    const result=await vetHostedHighlight({mediaUrl:url,musicianId,cloudinary:mockCloud,client});
    assert.equal(result.status,'held');assert.equal(result.audioChecked,true);assert.equal(result.frameCount,4);
    assert.equal(calls[0].messages[1].content[1].type,'input_audio');
    assert.equal(calls[1].messages[1].content.filter(x=>x.type==='image_url').length,4);
    assert.ok(calls.every(c=>c.store===false));
  }finally{global.fetch=oldFetch;}
});
test('unreadable audio fails closed before any model approval',async()=>{
  const oldFetch=global.fetch;global.fetch=async()=>new Response('not audio',{status:404});
  try{await assert.rejects(vetHostedHighlight({mediaUrl:url,musicianId,cloudinary:mockCloud,client:{chat:{completions:{create:async()=>{throw new Error('should not call');}}}}}),/audio track could not be read/);}finally{global.fetch=oldFetch;}
});

test('a silent source is explicitly held without pretending to analyse audio',async()=>{
 const oldFetch=global.fetch;global.fetch=async()=>new Response(null,{status:400,headers:{'x-cld-error':'Cannot output audio. No audio channel detected'}});
 try{await assert.rejects(vetHostedHighlight({mediaUrl:url,musicianId,cloudinary:mockCloud,client:{chat:{completions:{create:async()=>assert.fail('must not call')}}}}),e=>e.code==='VIDEO_NO_AUDIO');}finally{global.fetch=oldFetch;}
});
