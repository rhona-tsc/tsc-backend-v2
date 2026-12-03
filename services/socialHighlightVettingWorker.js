import {randomUUID} from 'node:crypto';
import musicianModel from '../models/musicianModel.js';
import jobs from '../models/socialHighlightVettingModel.js';
import cloudinary from '../config/cloudinary.js';
import {hostedSocialVideo} from './socialHighlightVideoDownload.js';
import {vetHostedHighlight,mediaFingerprint,VETTING_POLICY} from './socialHighlightVettingService.js';
export const eligibleForVetting=post=>Boolean(post?._id && hostedSocialVideo(post) && post.visible !== false && !['approved','rejected'].includes(post.moderationStatus));
export const vettingPostMatch=(postId,mediaUrl)=>({'post._id':postId,'post.mediaUrl':mediaUrl,'post.visible':{$ne:false},'post.moderationStatus':{$nin:['approved','rejected']}});
export async function enqueueHighlightVetting(musicianId,post,{retry=false}={}) {
  if(!eligibleForVetting(post)) return null;
  const identity={musicianId,postId:post._id,fingerprint:mediaFingerprint(post.mediaUrl),policyVersion:VETTING_POLICY};
  let job=await jobs.findOne(identity);
  if(!job)try{job=await jobs.create({...identity,mediaUrl:post.mediaUrl});}catch(error){if(error.code!==11000)throw error;job=await jobs.findOne(identity);}
  if(retry && ['error','held','superseded'].includes(job.status))job=await jobs.findOneAndUpdate({_id:job._id,status:job.status},{$set:{status:'queued',leaseId:null,leaseUntil:null,lastError:'',finishedAt:null}},{new:true})||job;
  if(job.status==='queued')await markPost(musicianId,post._id,post.mediaUrl,{vetting:{status:'queued',summary:'Automatic video check queued',policyVersion:VETTING_POLICY,mediaUrl:post.mediaUrl}});
  return job;
}
async function markPost(musicianId,postId,mediaUrl,fields){
  const match=vettingPostMatch(postId,mediaUrl);
  return musicianModel.updateOne({_id:musicianId,profileDeletedAt:null,privateTestProfile:{$ne:true},socialHighlightPostLinks:{$elemMatch:{_id:postId,mediaUrl,visible:{$ne:false},moderationStatus:{$nin:['approved','rejected']}}}},{$set:Object.fromEntries(Object.entries(fields).map(([k,v])=>[`socialHighlightPostLinks.$[post].${k}`,v]))},{arrayFilters:[match]});
}
export async function discoverHighlightVetting(){
  const cursor=musicianModel.find({'socialHighlightPostLinks.mediaType':'video',profileDeletedAt:null,privateTestProfile:{$ne:true}}).select('socialHighlightPostLinks').lean().cursor();
  for await(const profile of cursor) for(const post of profile.socialHighlightPostLinks||[])await enqueueHighlightVetting(profile._id,post);
}
export async function processHighlightVetting(job,{vet=vetHostedHighlight}={}){
  const profile=await musicianModel.findById(job.musicianId).select('socialHighlightPostLinks profileDeletedAt privateTestProfile').lean();
  const post=profile?.socialHighlightPostLinks?.find(p=>String(p._id)===String(job.postId)&&p.mediaUrl===job.mediaUrl);
  if(!post||profile.profileDeletedAt||profile.privateTestProfile||!eligibleForVetting(post))return jobs.updateOne({_id:job._id,leaseId:job.leaseId},{$set:{status:'superseded',finishedAt:new Date()}});
  await markPost(job.musicianId,post._id,post.mediaUrl,{vetting:{status:'processing',summary:'Checking video frames and complete audio',mediaUrl:post.mediaUrl,policyVersion:VETTING_POLICY}});
  let result;
  try{result=await vet({mediaUrl:post.mediaUrl,musicianId:String(job.musicianId),cloudinary});}
  catch(error){result={status:error.code === 'VIDEO_NO_AUDIO' ? 'held' : 'error',summary:String(error.message||'Automatic checking failed').slice(0,600),...(error.code === 'VIDEO_NO_AUDIO' ? {flags:[{type:'technical',evidence:'No audio track',seconds:0}]} : {}),policyVersion:VETTING_POLICY};}
  if(!await jobs.exists({_id:job._id,status:'processing',leaseId:job.leaseId}))return;
  const now=new Date();
  const {assessments,...display}=result;
  const fields={vetting:{...display,mediaUrl:post.mediaUrl,checkedAt:now}};
  if(result.status==='approved')Object.assign(fields,{moderationStatus:'approved',moderatedAt:now});
  const changed=await markPost(job.musicianId,post._id,post.mediaUrl,fields);
  await jobs.updateOne({_id:job._id,leaseId:job.leaseId},{$set:{status:changed.modifiedCount?result.status:'superseded',result,lastError:result.status==='error'?result.summary:'',finishedAt:now,leaseUntil:null}});
}
let busy=false;
export async function runHighlightVetting(){
  if(busy||process.env.SOCIAL_HIGHLIGHT_VETTING_ENABLED==='false')return;
  busy=true;
  try{
    await discoverHighlightVetting();
    const now=new Date();
    const job=await jobs.findOneAndUpdate({$or:[{status:'queued'},{status:'processing',leaseUntil:{$lt:now}}]},{$set:{status:'processing',leaseId:randomUUID(),leaseUntil:new Date(now.getTime()+20*60000)},$inc:{attempts:1}},{sort:{createdAt:1},new:true}).lean();
    if(job)await processHighlightVetting(job);
  }finally{busy=false;}
}
export function startHighlightVettingWorker(){
  const tick=()=>runHighlightVetting().catch(e=>console.error('Social highlight vetting:',e.message));
  setTimeout(tick,12000).unref();setInterval(tick,45000).unref();
}
