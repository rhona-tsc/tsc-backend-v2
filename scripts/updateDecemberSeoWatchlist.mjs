// Idempotent, dry-run by default. Uses the standard backend DB connection.
import 'dotenv/config';
import mongoose from 'mongoose';
import SeoKeywordTracker from '../models/seoKeywordTrackerModel.js';
const root='https://thesupremecollective.co.uk';
const targets={
 'wedding bands london':'/wedding-bands-london/', 'london wedding band':'/wedding-bands-london/',
 'party band with horns':'/blog/party-band-with-horns/',
 'festival style wedding band':'/act/magnolia-sky/',
 'uk garage wedding band':'/uk-garage-wedding-bands/', 'uk garage wedding bands':'/uk-garage-wedding-bands/',
 'funk wedding band':'/funk-soul-wedding-bands/', 'funk wedding bands':'/funk-soul-wedding-bands/',
 'soul wedding band':'/funk-soul-wedding-bands/', 'motown wedding band':'/funk-soul-wedding-bands/',
};
try {
 await mongoose.connect(process.env.MONGODB_URI||process.env.MONGO_URI,{maxPoolSize:2,serverSelectionTimeoutMS:15000,autoIndex:false});
 const tracker=await SeoKeywordTracker.findOne({key:'primary'}); if(!tracker) throw new Error('Existing tracker required');
 const old=tracker.toObject(); const next=old.keywords.map(k=>({...k,targetUrl:k.targetUrl|| (targets[k.term.toLowerCase()] ? root+targets[k.term.toLowerCase()] : '')}));
 for(const [term,path] of Object.entries(targets)) if(!next.some(k=>k.term.toLowerCase()===term)) next.push({term,targetUrl:root+path,source:'manual',active:true});
 // Unset aiPrompts uses the reviewed defaults including London. Preserve custom lists.
 const london='Which live wedding bands can I hire in London?';
 let prompts=old.aiPrompts;
 if(Array.isArray(prompts) && prompts.length && !prompts.includes(london)) {
  if(prompts.length>=12) throw new Error('Custom AI watchlist is full; no question will be replaced');
  prompts=[...prompts,london];
 }
 console.log(JSON.stringify({mode:process.argv.includes('--apply')?'apply':'dry-run',keywordsBefore:old.keywords.length,keywordsAfter:next.length,londonAi:prompts ? prompts.includes(london) : 'default after deployment'}));
 if(process.argv.includes('--apply')){
  const query={_id:tracker._id,updatedAt:old.updatedAt};
  const result=await SeoKeywordTracker.updateOne(query,{$set:{keywords:next,...(prompts ? {aiPrompts:prompts}: {})}});
  if(result.matchedCount!==1)throw new Error('Tracker changed concurrently; rerun dry-run');
  console.log('Watchlist updated. No emails or paid AI checks were run.');
 }
}finally{await mongoose.disconnect()}
