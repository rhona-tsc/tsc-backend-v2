import test from 'node:test';
import assert from 'node:assert/strict';
import { eligibleOriginalRoundStory, processOriginalRoundStory } from '../services/originalRoundStoryService.js';
import { originalRoundStoryTemplate } from '../services/originalRoundStoryRenderer.js';
const project = { _id:'p', title:'Song', moderation:{status:'approved'}, state:'role_round_open',currentRoundId:'r' };
const round = { _id:'r',state:'open',type:'instrument',roleName:'Piano / keys' };
const guide = { _id:'g' };
function job(values={}) {return {status:'queued',instagram:{state:'pending'},save:async()=>{},...values};}
const connection={ready:true};
test('only a current, approved, open instrument round is eligible',()=>{
  assert.equal(eligibleOriginalRoundStory(project,round),true);
  for (const [p,r] of [[{...project,state:'paused'},round],[{...project,currentRoundId:'other'},round],[{...project,moderation:{status:'pending'}},round],[project,{...round,state:'closed'}],[project,{...round,type:'mix'}],[project,{...round,closesAt:new Date(0)}]]) assert.equal(eligibleOriginalRoundStory(p,r),false);
});
test('renders current guide then publishes only to Instagram',async()=>{
  const j=job();let calls=[];
  await processOriginalRoundStory(j,{project,round,guide,connection,render:async(_,g)=>{calls.push(g._id);return 'https://media/story.mp4';},publish:async(j,p)=>{calls.push(p);j.instagram.state='published';}});
  assert.deepEqual(calls,['g','instagram']);assert.equal(j.status,'published');assert.equal(j.guideAssetId,'g');
});
test('published and ambiguous jobs never publish again',async()=>{
  for (const j of [job({status:'published'}),job({status:'needs_check'}),job({instagram:{state:'publishing'}})]) {
    await processOriginalRoundStory(j,{project,round,guide,connection,publish:async()=>assert.fail('duplicate publish')});
    assert.ok(['published','needs_check'].includes(j.status));
  }
});
test('superseded guide or closed round is held instead of publishing',async()=>{
  const j=job({mediaUrl:'https://media/old.mp4',guideAssetId:'old'});
  await processOriginalRoundStory(j,{project,round,guide,connection,publish:async()=>assert.fail('old guide')}); assert.equal(j.status,'needs_check');
  const closed=job();await processOriginalRoundStory(closed,{project,round:{...round,state:'closed'},guide,connection,publish:async()=>assert.fail('closed')});assert.equal(closed.status,'skipped');
});
test('missing guide or connection stays queued with actionable explanation',async()=>{
  const j=job(); await processOriginalRoundStory(j,{project,round,connection});assert.match(j.lastError,/audio guide/);assert.equal(j.status,'queued');
  const k=job();await processOriginalRoundStory(k,{project,round,guide,connection:{ready:false,reason:'Reconnect Instagram'}});assert.equal(k.lastError,'Reconnect Instagram');
});
test('story text escapes project content and names the actual round',()=>{
  const svg=originalRoundStoryTemplate({title:'<script>&Song',roleName:'Piano / keys'});
  assert.ok(svg.includes('&lt;script&gt;&amp;Song'));assert.ok(svg.includes('PIANO / KEYS ROUND OPEN'));assert.ok(!svg.includes('link in bio'));assert.ok(!svg.includes('<script>'));
});
test('rechecks project and guide after rendering, immediately before publication',async()=>{
  const j=job();await processOriginalRoundStory(j,{project,round,guide,connection,render:async()=> 'https://media/new.mp4',beforePublish:async()=>false,publish:async()=>assert.fail('stale story')});assert.equal(j.status,'needs_check');
});
