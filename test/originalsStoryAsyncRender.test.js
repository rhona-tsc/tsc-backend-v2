import test from 'node:test';import assert from 'node:assert/strict';
import { renderOriginalRoundStory, storyMediaReady } from '../services/originalRoundStoryRenderer.js';
import { processOriginalRoundStory } from '../services/originalRoundStoryService.js';
const guide={_id:'guide',cloudinaryPublicId:'private/guide',mimeType:'audio/wav',deliveryType:'authenticated'};
test('long guides and composition use asynchronous eager rendering and resume rather than repeating requests',async()=>{
 const calls=[];const job={_id:'job',title:'Song',roleName:'Guitar',render:{posterPublicId:'poster'},save:async()=>{}};
 const media={api:{resource:async()=>({duration:258})},url:()=> 'https://private-signed-audio',uploader:{explicit:async(id,options)=>{calls.push({id,options});return{eager:[{secure_url:'https://public-video'}]};},upload:async(source,options)=>{assert.equal(source,'https://private-signed-audio');assert.equal(options.transformation,undefined);return{public_id:'short-audio'};}}};
 assert.equal(await renderOriginalRoundStory(job,guide,{media,ready:async()=>false}),null);assert.equal(calls.length,1);assert.equal(calls[0].options.eager_async,true);assert.equal(calls[0].options.type,'authenticated');assert.equal(calls[0].options.eager[0].transformation[0].duration,20);
 assert.equal(await renderOriginalRoundStory(job,guide,{media,ready:async()=>false}),null);assert.equal(calls.length,1);
 assert.equal(await renderOriginalRoundStory(job,guide,{media,ready:async()=>true}),null);assert.equal(calls.length,2);assert.equal(calls[1].options.eager_async,true);
 assert.equal(await renderOriginalRoundStory(job,guide,{media,ready:async()=>false}),null);assert.equal(calls.length,2);
 assert.equal(await renderOriginalRoundStory(job,guide,{media,ready:async()=>true}),'https://public-video');assert.equal(calls.length,2);
});
test('pending media never reaches Instagram, and media readiness respects pending and failure responses',async()=>{
 const job={status:'queued',instagram:{state:'pending'},save:async()=>{}};
 await processOriginalRoundStory(job,{project:{_id:'p',moderation:{status:'approved'},state:'role_round_open',currentRoundId:'r'},round:{_id:'r',type:'instrument',state:'open'},guide,connection:{ready:true},render:async()=>null,publish:async()=>assert.fail('not ready')});assert.equal(job.status,'processing');
 assert.equal(await storyMediaReady('url',{fetcher:async()=>({status:423,ok:false})}),false);assert.equal(await storyMediaReady('url',{fetcher:async()=>({status:200,ok:true})}),true);await assert.rejects(storyMediaReady('url',{fetcher:async()=>({status:401,ok:false})}),/unavailable/);
});
test('a provider stage that never completes produces an actionable timeout instead of waiting forever',async()=>{
 const job={_id:'job',render:{posterPublicId:'poster',audioRequestedAt:new Date(0),audioTransformation:[{duration:20}]},save:async()=>{}};
 await assert.rejects(renderOriginalRoundStory(job,guide,{media:{url:()=> 'https://audio'},ready:async()=>false}),{code:'STORY_RENDER_TIMEOUT'});
});
