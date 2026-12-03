import test from 'node:test';
import assert from 'node:assert/strict';
import musician from '../models/musicianModel.js';
import jobs from '../models/socialHighlightVettingModel.js';
import {eligibleForVetting,processHighlightVetting} from '../services/socialHighlightVettingWorker.js';
const post={_id:'6afe1750f4ea1e512c580488',mediaType:'video',mediaUrl:'https://res.cloudinary.com/test/video/upload/v1/musicians/m/social/clip.mp4',visible:true,moderationStatus:'pending'};
const job={_id:'job',musicianId:'musician',postId:post._id,mediaUrl:post.mediaUrl,leaseId:'lease'};
test('review decisions and hidden/unsupported clips are never queued',()=>{
 assert.equal(eligibleForVetting(post),true);
 for(const change of [{moderationStatus:'approved'},{moderationStatus:'rejected'},{visible:false},{mediaUrl:'https://instagram.com/reel/x'},{mediaType:'image'}])assert.equal(eligibleForVetting({...post,...change}),false);
});
test('approval is conditional on unchanged media, visibility and pending status',async()=>{
 const originals={find:musician.findById,update:musician.updateOne,exists:jobs.exists,jobUpdate:jobs.updateOne};
 const writes=[],jobWrites=[];
 musician.findById=()=>({select:()=>({lean:async()=>({socialHighlightPostLinks:[post]})})});
 musician.updateOne=async(filter,update,options)=>{writes.push({filter,update,options});return{modifiedCount:writes.length===1?1:0};};
 jobs.exists=async()=>true;jobs.updateOne=async(filter,update)=>jobWrites.push(update);
 try{
  await processHighlightVetting(job,{vet:async()=>({status:'approved',summary:'Passed'})});
  const last=writes.at(-1);assert.equal(last.update.$set['socialHighlightPostLinks.$[post].moderationStatus'],'approved');
  assert.deepEqual(last.options.arrayFilters[0]['post.moderationStatus'],{$nin:['approved','rejected']});
  assert.equal(last.options.arrayFilters[0]['post.mediaUrl'],post.mediaUrl);
  assert.equal(last.options.arrayFilters[0]['post.visible'].$ne,false);
  assert.equal(jobWrites.at(-1).$set.status,'superseded');
 }finally{musician.findById=originals.find;musician.updateOne=originals.update;jobs.exists=originals.exists;jobs.updateOne=originals.jobUpdate;}
});
test('provider failure holds the clip and never writes approval',async()=>{
 const originals={find:musician.findById,update:musician.updateOne,exists:jobs.exists,jobUpdate:jobs.updateOne};const writes=[];
 musician.findById=()=>({select:()=>({lean:async()=>({socialHighlightPostLinks:[post]})})});
 musician.updateOne=async(filter,update)=>{writes.push(update);return{modifiedCount:1};};jobs.exists=async()=>true;jobs.updateOne=async()=>{};
 try{await processHighlightVetting(job,{vet:async()=>{throw new Error('Provider unavailable');}});assert.ok(writes.every(w=>!w.$set['socialHighlightPostLinks.$[post].moderationStatus']));assert.equal(writes.at(-1).$set['socialHighlightPostLinks.$[post].vetting'].status,'error');}
 finally{musician.findById=originals.find;musician.updateOne=originals.update;jobs.exists=originals.exists;jobs.updateOne=originals.jobUpdate;}
});
