import mongoose from 'mongoose';
import Job from '../models/deputyJobModel.js';
import sendEmail from '../utils/sendEmail.js';
import {escapeEmailHtml} from '../utils/tscEmailBranding.js';
export function directOfferManagerMessage(job) {
 const name=job.bookedMusicianName||'The replacement musician';
 const date=new Date(job.eventDate+'T12:00:00Z').toLocaleDateString('en-GB',{timeZone:'Europe/London',weekday:'long',day:'numeric',month:'long',year:'numeric'});
 const subject=`Cover confirmed: ${job.instrument} — ${date}`;
 const paragraphs=['Hi Rhona,',`${name} has accepted and is confirmed for the ${job.instrument} role.`,`${job.title}\nDate: ${date}\nVenue: ${job.venue}\nArrival: ${job.callTime||'See event sheet'}\nBooked finish: ${job.finishTime||'See event sheet'}\nFee: £${Number(job.fee).toFixed(2)}`,'The job advert is closed. Updates to the other offer recipients are handled automatically.',`Booking board: https://admin.thesupremecollective.co.uk/bookings`,'Best wishes,\nTSC Assistant'];
 return {subject,text:paragraphs.join('\n\n'),html:'<html><body style="font-family:Arial,sans-serif;line-height:1.6"><h2>Replacement confirmed</h2>'+paragraphs.map(p=>'<p>'+escapeEmailHtml(p).replaceAll('\n','<br>')+'</p>').join('')+'</body></html>'};
}
export async function notifyDirectOfferManagers({jobs=Job,outbox=mongoose.connection.collection('directoffermanageremails'),send=sendEmail,now=new Date()}={}) {
 await outbox.updateMany({status:'sending',claimedAt:{$lt:new Date(+now-900000)}},{$set:{status:'uncertain',reason:'Interrupted delivery; reconcile Sent before retrying'}});
 const booked=await jobs.find({managerAcceptanceEmail:{$regex:/^[^\s@]+@[^\s@]+\.[^\s@]+$/},status:'filled',bookedMusicianId:{$ne:null}}).limit(30).lean();
 let sent=0;
 for(const job of booked){
  const key=String(job._id);await outbox.updateOne({_id:key},{$setOnInsert:{jobId:job._id,to:job.managerAcceptanceEmail,status:'pending',sendAfter:now,createdAt:now}},{upsert:true});
  const result=await outbox.findOneAndUpdate({_id:key,status:'pending',sendAfter:{$lte:now}},{$set:{status:'sending',claimedAt:now}},{returnDocument:'after'});const row=result?.value||result;if(!row?._id)continue;
  const messageId=`<direct-offer-accepted-${key}@thesupremecollective.co.uk>`;
  try{const receipt=await send({...directOfferManagerMessage(job),to:row.to,from:'The Supreme Collective <hello@thesupremecollective.co.uk>',messageId});
   if(!receipt?.ok){const retry=['EAUTH','ECONNECTION','EDNS','EENVELOPE'].includes(receipt?.code);await outbox.updateOne({_id:key},{$set:{status:retry?'pending':'uncertain',sendAfter:new Date(+now+900000),reason:receipt?.error||'No receipt'}});continue;}
   await outbox.updateOne({_id:key},{$set:{status:'sent',sentAt:now,messageId:receipt.messageId||messageId}});sent++;
  }catch(e){await outbox.updateOne({_id:key},{$set:{status:'uncertain',reason:e.message}});}
 }
 return {checked:booked.length,sent};
}
