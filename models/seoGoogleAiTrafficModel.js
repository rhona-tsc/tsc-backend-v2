import mongoose from 'mongoose';
const metric = new mongoose.Schema({clicks:{type:Number,min:0,required:true},impressions:{type:Number,min:0,required:true},ctr:{type:Number,min:0,max:1,required:true}},{_id:false});
const schema = new mongoose.Schema({propertyUrl:{type:String,required:true},periodStart:{type:String,required:true},periodEnd:{type:String,required:true},metrics:{type:metric,required:true},source:{type:String,enum:['search_console_verified_import'],required:true},importedAt:{type:Date,required:true}},{timestamps:true});
schema.index({propertyUrl:1,periodStart:1},{unique:true});
export default mongoose.models.SeoGoogleAiTraffic || mongoose.model('SeoGoogleAiTraffic',schema);
