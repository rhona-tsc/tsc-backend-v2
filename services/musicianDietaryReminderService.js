import mongoose from 'mongoose';
import BookingBoardItem from '../models/bookingBoardItem.js';
import Musician from '../models/musicianModel.js';
import sendEmail from '../utils/sendEmail.js';
import {buildTscEmailFooter,escapeEmailHtml} from '../utils/tscEmailBranding.js';

const missing=value=>/^(?:|tbc|unknown|not specified|to be confirmed)$/i.test(String(value||'').trim());
export const dietaryProfileReminderEmail=profile=>{
 const name=String(profile.firstName||'there').trim(),url='https://admin.thesupremecollective.co.uk/musicians-dashboard';
 const subject='Please add your dietary requirements for your upcoming bookings';
 const paragraphs=[`Hi ${name},`,'I hope you are doing well.','We are missing the dietary requirements on your musician profile. Could you please sign in and add them, so the correct details appear on the event sheets for your upcoming bookings?',"If you have no dietary requirements, please enter ‘No dietary requirements’ so we know you have checked this.",'Thank you for helping us pass the right information to the client and caterer.','Warmest wishes,','Rhona ✨'];
 return {to:profile.email,subject,text:[...paragraphs.slice(0,4),`Update your musician profile: ${url}`,...paragraphs.slice(4)].join('\n\n'),html:`<div style="font:15px/1.8 Arial,sans-serif;max-width:720px">${paragraphs.slice(0,4).map(p=>`<p>${escapeEmailHtml(p)}</p>`).join('')}<p><a href="${url}" style="color:#ff6667;font-weight:bold">Update your musician profile</a></p>${paragraphs.slice(4).map(p=>`<p>${escapeEmailHtml(p)}</p>`).join('')}${buildTscEmailFooter({audience:'musician'})}</div>`};
};

// One request per musician, across all their upcoming confirmed allocations.
// A database claim prevents different workers or new allocations duplicating it.
export async function runDietaryProfileReminders({now=new Date(),bookingModel=BookingBoardItem,musicianModel=Musician,ledger=mongoose.connection.collection('musiciandietaryreminders'),emailSender=sendEmail,limit=50}={}){
 const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/London',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
 const hour=Number(new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',hour:'2-digit',hourCycle:'h23'}).format(now));
 const summary={sent:0,skipped:0,failed:0,missing:0};if(hour<8||hour>=20)return {...summary,outsideHours:true};
 const boards=await bookingModel.find({eventDateISO:{$gte:today},bookingStatus:{$ne:'cancelled'},'assignedMusicians.status':{$in:['confirmed','accepted']}}).lean();
 const ids=[...new Set(boards.filter(b=>b.bookingStatus!=='cancelled'&&b.eventDateISO>=today).flatMap(b=>b.assignedMusicians||[]).filter(m=>['confirmed','accepted'].includes(m.status)&&!m.withdrawnAt).map(m=>String(m.musicianId)).filter(id=>mongoose.isValidObjectId(id)))];
 if(!ids.length)return summary;
 const profiles=await musicianModel.find({_id:{$in:ids}}).select('firstName email dietaryRequirements mergedIntoMusicianId profileDeletedAt').lean();
 for(const profile of profiles){
  if(!missing(profile.dietaryRequirements)||profile.mergedIntoMusicianId||profile.profileDeletedAt)continue;
  summary.missing++;if(summary.sent>=limit)continue;
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(profile.email||''))){summary.skipped++;continue;}
  let claim;
  try{claim=await ledger.findOneAndUpdate({_id:profile._id,status:{$nin:['sent','review_required']},$or:[{claimUntil:{$exists:false}},{claimUntil:{$lte:now}}]},{$set:{status:'sending',claimUntil:new Date(now.getTime()+30*60*1000),lastAttemptAt:now},$setOnInsert:{createdAt:now}},{upsert:true,returnDocument:'after'});}catch(e){if(e.code===11000){summary.skipped++;continue;}throw e;}
  if(!claim){summary.skipped++;continue;}
  const fresh=await musicianModel.findById(profile._id).select('firstName email dietaryRequirements').lean();
  if(!fresh||!missing(fresh.dietaryRequirements)){await ledger.updateOne({_id:profile._id},{$set:{status:'not_needed'},$unset:{claimUntil:1}});summary.skipped++;continue;}
  try{
   const result=await emailSender(dietaryProfileReminderEmail(fresh));
   if(!result?.ok){await ledger.updateOne({_id:profile._id},{$set:{status:'failed',claimUntil:new Date(now.getTime()+86400000),error:String(result?.error||'Email not accepted').slice(0,300)}});summary.failed++;continue;}
   await ledger.updateOne({_id:profile._id},{$set:{status:'sent',sentAt:now,messageId:result.messageId||''},$unset:{claimUntil:1,error:1}});summary.sent++;
  }catch(e){await ledger.updateOne({_id:profile._id},{$set:{status:'review_required',error:'Delivery outcome needs staff review before retrying.'}});summary.failed++;}
 }
 return summary;
}
