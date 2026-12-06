// Usage: node --env-file=/path/to/backend.env scripts/importSeoGoogleAiTraffic.mjs
// --month=2026-11 --clicks=12 --impressions=145 [--apply]
// Copy whole-month figures from the verified Search Console generative-AI UI/export.
// Never use sampled mention counts or the ordinary web report here.
import 'dotenv/config';
import mongoose from 'mongoose';
import SeoGoogleAiTraffic from '../models/seoGoogleAiTrafficModel.js';
const arg=name=>process.argv.find(v=>v.startsWith(`--${name}=`))?.split('=')[1];
const month=arg('month'),clicks=Number(arg('clicks')),impressions=Number(arg('impressions'));
if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month||'') || arg('clicks')==null || arg('impressions')==null || !Number.isSafeInteger(clicks)||clicks<0||!Number.isSafeInteger(impressions)||impressions<clicks) throw new Error('Valid month and non-negative whole-number clicks/impressions required');
const periodStart=`${month}-01`,date=new Date(`${periodStart}T00:00:00Z`);
const periodEnd=new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,0)).toISOString().slice(0,10);
if(periodEnd>=new Date().toISOString().slice(0,10))throw new Error('Only completed months may be imported');
const propertyUrl='sc-domain:thesupremecollective.co.uk';
const data={propertyUrl,periodStart,periodEnd,metrics:{clicks,impressions,ctr:impressions?clicks/impressions:0},source:'search_console_verified_import',importedAt:new Date()};
console.log(JSON.stringify({mode:process.argv.includes('--apply')?'apply':'dry-run',...data}));
if(process.argv.includes('--apply'))try{
 await mongoose.connect(process.env.MONGODB_URI||process.env.MONGO_URI,{maxPoolSize:2,serverSelectionTimeoutMS:15000,autoIndex:false});
 await SeoGoogleAiTraffic.findOneAndUpdate({propertyUrl,periodStart},{$setOnInsert:data},{upsert:true,runValidators:true});
 console.log('Imported without overwriting any existing month. No email was sent.');
}finally{await mongoose.disconnect()}
