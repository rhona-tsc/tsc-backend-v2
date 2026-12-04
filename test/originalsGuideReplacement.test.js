import test from 'node:test';
import assert from 'node:assert/strict';
import { v2 as cloudinary } from 'cloudinary';
import Asset from '../models/originalAssetModel.js';
import Event from '../models/originalEventModel.js';
import { uploadOriginalAsset } from '../controllers/originalsWorkflowController.js';
import { saveOriginalGuideReplacement } from '../services/originalsGuideReplacementService.js';
import { originalsTransactionStore } from './helpers/originalsTransactionStore.js';
const projectId='111111111111111111111111',owner='222222222222222222222222',guideId='333333333333333333333333',stemId='444444444444444444444444';
const data={projectId,ownerId:owner,kind:'guide_track',originalName:'Vocals only.wav',mimeType:'audio/wav',bytes:10,cloudinaryPublicId:'new-private-file',cloudinaryResourceType:'video',songwritingClaim:false};
const input={assetId:guideId,projectId,data,user:{id:owner}};
function setup(t){return originalsTransactionStore(t,{projects:[{_id:projectId,ownerId:owner,state:'role_round_open',initialAssetIds:[guideId,stemId],ownerSongwritingClaim:true}],assets:[{_id:guideId,projectId,kind:'guide_track',state:'active',originalName:'Old guide.wav'},{_id:stemId,projectId,kind:'initial_stem',state:'active'}]});}
test('replacement swaps the chosen guide atomically, preserves stems and songwriting, and retains the previous file',async t=>{
 const store=setup(t),replacement=await saveOriginalGuideReplacement(input);
 assert.equal(store.data.assets[0].state,'hidden');assert.equal(store.data.assets[1].state,'active');assert.equal(replacement.finalEligible,false);
 assert.deepEqual(store.data.projects[0].initialAssetIds,[stemId,replacement._id]);assert.equal(store.data.projects[0].ownerSongwritingClaim,true);
 assert.equal(store.data.events[0].type,'project_guide_replaced');assert.equal(store.data.assets[0].originalName,'Old guide.wav');
});
test('transaction failure keeps the original available and creates no active replacement',async t=>{
 const store=setup(t);t.mock.method(Event,'create',async()=>{throw Error('Audit unavailable');});
 await assert.rejects(saveOriginalGuideReplacement(input),/Audit unavailable/);
 assert.equal(store.data.assets.length,2);assert.equal(store.data.assets[0].state,'active');assert.deepEqual(store.data.projects[0].initialAssetIds,[guideId,stemId]);
});
test('ordinary participants, another project, changed guides and production files cannot be replaced',async t=>{
 const store=setup(t);await assert.rejects(saveOriginalGuideReplacement({...input,user:{id:stemId}}),{status:403});
 await assert.rejects(saveOriginalGuideReplacement({...input,projectId:stemId}),{status:409});
 for(const change of [{kind:'initial_stem'},{kind:'guide_track',reservationId:stemId},{state:'hidden'}]){
  Object.assign(store.data.assets[0],change);await assert.rejects(saveOriginalGuideReplacement(input));assert.equal(store.data.assets.length,2);
 }
});
test('two replacement requests cannot both supersede the same guide',async t=>{
 const store=setup(t);const results=await Promise.allSettled([saveOriginalGuideReplacement(input),saveOriginalGuideReplacement(input)]);
 assert.equal(results.filter(result=>result.status==='fulfilled').length,1);assert.equal(store.data.assets.filter(a=>a.kind==='guide_track'&&a.state==='active').length,1);
});
test('failed private upload never hides the original guide',async t=>{
 const store=setup(t);t.mock.method(cloudinary.uploader,'upload_stream',(_options,callback)=>({end(){callback(Error('Upload failed'));}}));t.mock.method(console,'error',()=>{});
 const res={code:200,status(code){this.code=code;return this;},json(body){this.body=body;return this;}};
 await uploadOriginalAsset({params:{id:projectId},user:{id:owner},body:{kind:'guide_track',replacesAssetId:guideId,songwritingClaim:'false'},file:{originalname:'New.wav',mimetype:'audio/wav',size:10,buffer:Buffer.from('data')}},res);
 assert.equal(res.code,500);assert.equal(store.data.assets[0].state,'active');assert.equal(store.data.assets.length,2);
});
