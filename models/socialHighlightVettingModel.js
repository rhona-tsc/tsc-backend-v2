import mongoose from 'mongoose';
const schema=new mongoose.Schema({
  musicianId:{type:mongoose.Schema.Types.ObjectId,required:true},postId:{type:mongoose.Schema.Types.ObjectId,required:true},
  mediaUrl:{type:String,required:true},fingerprint:{type:String,required:true},policyVersion:{type:String,required:true},
  status:{type:String,enum:['queued','processing','approved','held','error','superseded'],default:'queued'},
  leaseId:String,leaseUntil:Date,attempts:{type:Number,default:0},lastError:String,result:mongoose.Schema.Types.Mixed,finishedAt:Date,
},{timestamps:true});
schema.index({musicianId:1,postId:1,fingerprint:1,policyVersion:1},{unique:true});
schema.index({status:1,createdAt:1});
export default mongoose.models.SocialHighlightVetting || mongoose.model('SocialHighlightVetting',schema);
