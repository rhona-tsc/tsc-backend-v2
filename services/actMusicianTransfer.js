import crypto from 'node:crypto';
import mongoose from 'mongoose';
import ActPreSubmission from '../models/ActPreSubmissionModel.js';
import Musician from '../models/musicianModel.js';

const fail = (message, status = 400) => { throw Object.assign(new Error(message), {status}); };
const clean = value => String(value || '').trim();
const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sameId = (a,b) => String(a || '') === String(b || '');
const personName = row => [row.firstName || row.basicInfo?.firstName, row.lastName || row.basicInfo?.lastName].filter(Boolean).join(' ') || 'Musician';
const personEmail = row => clean(row.email || row.basicInfo?.email);
export function musicianVideoKey(value) {
  try {
    const url = new URL(clean(value));
    if (!['http:','https:'].includes(url.protocol) || url.username || url.password) return '';
    const host = url.hostname.replace(/^www\./,'').toLowerCase();
    const parts = url.pathname.split('/').filter(Boolean);
    if (host === 'youtu.be' || host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtube-nocookie.com') {
      const id = host === 'youtu.be' ? parts[0] : url.searchParams.get('v') || (['shorts','embed','live'].includes(parts[0]) ? parts[1] : '');
      if (id) return `youtube:${id}`;
    }
    if (host === 'vimeo.com' || host.endsWith('.vimeo.com')) { const id=parts.find(part=>/^\d+$/.test(part));if(id)return `vimeo:${id}`; }
    if (host === 'instagram.com' || host.endsWith('.instagram.com')) return `instagram:${url.pathname.replace(/\/+$/,'')}`;
    url.hash='';for(const key of [...url.searchParams.keys()])if(/^(utm_|si$|is$|igsh$)/i.test(key))url.searchParams.delete(key);
    return url.href;
  } catch { return ''; }
}
const sourceVideos = source => [source.videoLink1,source.videoLink2,source.videoLink3].map(clean).filter(Boolean);
const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');

export function planActMusicianTransfer(source, person) {
  const allSaved = ['functionBandVideoLinks','originalBandVideoLinks','tscApprovedFunctionBandVideoLinks','tscApprovedOriginalBandVideoLinks']
    .flatMap(field=>Array.isArray(person[field])?person[field]:[]);
  const keys = new Set(allSaved.map(video=>musicianVideoKey(video.url)).filter(Boolean));
  const videos = sourceVideos(source).map((url,index)=>{
    const key=musicianVideoKey(url);const state=!key?'invalid':keys.has(key)?'present':'add';if(key)keys.add(key);
    return {url,label:`Video ${index+1}`,state};
  });
  const notes=clean(source.extraInfo), existingBio=clean(person.bio);
  const publicWithoutReviewedBio=/^approved/i.test(clean(person.status))&&!clean(person.tscApprovedBio);
  const biographyAction=!existingBio&&notes.length>=120&&!publicWithoutReviewedBio?'copy':existingBio?'keep':notes?'notes_only':'none';
  const sourceHash=digest({actName:source.actName,notes,videos:sourceVideos(source)});
  const archived=(person.actPreSubmissionImports||[]).some(item=>sameId(item.submissionId,source._id)&&item.sourceHash===sourceHash);
  const profileEmail=personEmail(person);
  const confirmationRequired=source.isBandLeader===false || Boolean(source.bandLeaderEmail&&profileEmail&&clean(source.bandLeaderEmail).toLowerCase()!==profileEmail.toLowerCase());
  return {musicianId:String(person._id),musicianSlug:person.musicianSlug||String(person._id),name:personName(person),email:profileEmail,
    videos,biographyAction,hasNotes:Boolean(notes),notesAlreadySaved:archived,confirmationRequired,
    sourceHash,fingerprint:digest({sourceHash,musicianId:String(person._id),videos:allSaved,bio:person.bio,biographyAction,status:person.status,imports:person.actPreSubmissionImports})};
}

export function createActMusicianTransferService({submissionModel=ActPreSubmission,musicianModel=Musician,now=()=>new Date()}={}) {
  const select='firstName lastName email basicInfo musicianSlug profileDeletedAt status bio tscApprovedBio functionBandVideoLinks originalBandVideoLinks tscApprovedFunctionBandVideoLinks tscApprovedOriginalBandVideoLinks +actPreSubmissionImports';
  const find = async id => {
    const source=await submissionModel.findById(id).lean();if(!source)fail('Submission not found.',404);
    let person=mongoose.isValidObjectId(source.musicianId)?await musicianModel.findById(source.musicianId).select(select).lean():null;
    if(person?.profileDeletedAt)person=null;
    if(!person){
      const email=clean(source.musicianEmail);if(!email)fail('No existing musician profile could be matched. Please check the submitter’s account before transferring.',404);
      const exact=new RegExp(`^${escapeRegex(email)}$`,'i');
      const matches=await musicianModel.find({profileDeletedAt:null,$or:[{email:exact},{'basicInfo.email':exact},{mergedProfileEmails:exact}]}).select(select).lean();
      if(matches.length!==1)fail(matches.length?'More than one musician profile matches. Please review the accounts manually.':'No existing musician profile was found. Please create or locate the correct profile first.',matches.length?409:404);
      person=matches[0];
    }
    return {source,person,plan:planActMusicianTransfer(source,person)};
  };
  const preview=async id=>(await find(id)).plan;
  const transfer=async(id,{expectedMusicianId,expectedFingerprint,performerConfirmed=false}={})=>{
    const {source,person,plan}=await find(id);
    if(!sameId(expectedMusicianId,person._id)||expectedFingerprint!==plan.fingerprint)fail('The submission or musician profile changed. Run the check again before transferring.',409);
    if(plan.confirmationRequired&&!performerConfirmed)fail('Confirm that this is the performer’s profile, rather than a manager’s account, before transferring.');
    const timestamp=now(), oldVideos=person.functionBandVideoLinks||[];
    const added=plan.videos.filter(video=>video.state==='add').map(video=>({_id:new mongoose.Types.ObjectId(),title:`Act pre-submission — ${video.label}`,url:video.url,
      provider:['youtube','vimeo','instagram'].includes(musicianVideoKey(video.url).split(':')[0])?musicianVideoKey(video.url).split(':')[0]:'unknown',accessStatus:'unchecked',moderationStatus:'not_started',moderationFlags:[]}));
    const imports=person.actPreSubmissionImports||[];
    const imported={submissionId:source._id,sourceHash:plan.sourceHash,actName:source.actName||'',notes:source.extraInfo||'',videoLinks:sourceVideos(source),
      submittedBy:source.musicianName||'',submittedEmail:source.musicianEmail||'',bandLeaderName:source.bandLeaderName||'',bandLeaderEmail:source.bandLeaderEmail||'',submittedAt:source.createdAt,importedAt:timestamp};
    const set={};if(added.length)set.functionBandVideoLinks=[...oldVideos,...added];
    if(plan.biographyAction==='copy')set.bio=clean(source.extraInfo);
    if(!plan.notesAlreadySaved)set.actPreSubmissionImports=[...imports,imported];
    if(Object.keys(set).length){
      set.profileLastEditedAt=timestamp;
      const filter={_id:person._id,functionBandVideoLinks:person.functionBandVideoLinks===undefined?{$exists:false}:oldVideos,
        bio:person.bio===undefined?{$exists:false}:person.bio,actPreSubmissionImports:person.actPreSubmissionImports===undefined?{$exists:false}:imports};
      // Compare the stored legacy arrays exactly. Mongoose's query casting can
      // add modern subdocument defaults, which would make unchanged old arrays fail the check.
      const writer=musicianModel.collection?.updateOne?musicianModel.collection:musicianModel;
      const result=await writer.updateOne(filter,{$set:set});if(result.modifiedCount!==1)fail('The musician profile changed while saving. Run the check again; their existing details have not been overwritten.',409);
    }
    const checked={musicianId:person._id,checkedAt:timestamp,sourceHash:plan.sourceHash,addedVideoCount:added.length,biographyCopied:plan.biographyAction==='copy'};
    const sourceFilter={_id:source._id};
    for(const field of ['videoLink1','videoLink2','videoLink3','extraInfo'])sourceFilter[field]=source[field]===undefined?{$exists:false}:source[field];
    const checkResult=await submissionModel.updateOne(sourceFilter,{$set:{musicianTransfer:checked}});
    if(checkResult.matchedCount===0)fail('The checked material was saved, but the act submission has since changed. Run the check again for the latest details.',409);
    return {musicianTransfer:checked,musicianSlug:plan.musicianSlug,addedVideoCount:added.length,alreadyUpToDate:!Object.keys(set).length,
      biographyCopied:checked.biographyCopied,skippedVideoCount:plan.videos.filter(video=>video.state==='invalid').length};
  };
  const material=async musicianId=>{
    const person=await musicianModel.findById(musicianId).select('+actPreSubmissionImports').lean();if(!person)fail('Musician not found.',404);
    return {imports:person.actPreSubmissionImports||[]};
  };
  return {preview,transfer,material};
}
