import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLandingPageRows, renderTrafficSummary } from '../services/seoTrafficSummary.js';
import { compareAiCohort, getAiVisibility, fetchAiObservation } from '../services/seoAiVisibilityService.js';
import SeoAiSnapshot from '../models/seoAiSnapshotModel.js';
const sample=(prompt,more={})=>({platform:'chatgpt',prompt,status:'observed',mentioned:false,cited:false,model:'fixed',...more});
test('adding London keeps the existing cohort separate from the new baseline',()=>{
 const before=[sample('Surrey'),sample('Essex')];
 const now=[sample('Surrey',{mentioned:true}),sample('Essex'),sample('London',{mentioned:true})];
 assert.deepEqual(compareAiCohort(now,before,'chatgpt'),{promptCount:2,currentMentions:1,previousMentions:0,citationPromptCount:2});
 assert.equal(compareAiCohort([sample('Surrey',{model:'new'})],before,'chatgpt').promptCount,0);
});
test('changing the watchlist reuses a saved month without purchasing all answers again',async t=>{
 let count=0;const record={status:'complete',samples:[sample('Surrey')],completedAt:new Date()};
 t.mock.method(SeoAiSnapshot,'findOne',()=>{count++;return {lean:async()=>count===1?null:record,sort(){return this}}});
 t.mock.method(globalThis,'fetch',()=>{throw new Error('Must not buy a request')});
 const result=await getAiVisibility({tracker:{propertyUrl:'test',aiPrompts:['Surrey','London']},periods:{periodStart:'2026-11-01',comparisonStart:'2026-10-01'},collect:true});
 assert.deepEqual(result.pendingPrompts,['London']);assert.equal(result.samples.length,1);
});
test('not-ready Google sources get bounded free follow-ups and preserve unknown outcomes',async()=>{
 let calls=0;
 const result=await fetchAiObservation({platform:'google_ai_overview',prompt:'test',request:async(url)=>{
  calls++;
  if(calls===1)return new Response(JSON.stringify({search_metadata:{status:'Success'},ai_overview:{markdown:'The Supreme Collective',reference_links:[{link:'https://www.google.com/goto?url=encrypted',link_token:'synthetic'}]}}));
  assert.equal(url.searchParams.get('engine'),'google_resolve');
  return new Response(JSON.stringify({results:[{id:'0',link_token:'synthetic',retry_after:0}]}));
 }});
 assert.equal(calls,4);assert.equal(result.cited,null);assert.equal(result.unresolvedReferenceCount,1);
});
test('landing-page totals use page-only rows and exclude private, query-string and foreign URLs',()=>{
 const url='https://thesupremecollective.co.uk/blog/party-band-with-horns/';
 const rows=buildLandingPageRows([{keys:[url],clicks:2,impressions:100,position:15},{keys:['https://admin.thesupremecollective.co.uk/deputy-jobs'],clicks:9},{keys:[url+'?private=value'],clicks:3}], [{keys:[url],clicks:1,impressions:40,position:18}]);
 assert.equal(rows.length,1);assert.equal(rows[0].previous.clicks,1);assert.equal(rows[0].impressions,100);
});
test('missing monthly AI traffic is not inferred from sampled mentions or an old import',()=>{
 const html=renderTrafficSummary({propertyUrl:'test',organicSummary:{status:'unavailable'},aiVisibility:{summary:[{mentions:2}]}});
 assert.match(html,/Awaiting this month/);assert.match(html,/No zero traffic/);assert.doesNotMatch(html,/2 mentions/);
});
test('measured traffic and page links render distinctly, with safe escaping',()=>{
 const html=renderTrafficSummary({propertyUrl:'test',organicSummary:{status:'complete',current:{clicks:72,impressions:5898,ctr:.012,position:42.7},previous:{clicks:57,impressions:1388,ctr:.041,position:29.9},pages:[]},googleAiTraffic:{current:{clicks:12,impressions:145,ctr:12/145},previous:{clicks:3,impressions:73,ctr:3/73},importedAt:'2026-12-06'}});
 assert.match(html,/5?898/);assert.match(html,/verified monthly Search Console/);assert.match(html,/Do not add them to web totals/);
});
