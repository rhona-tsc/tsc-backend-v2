import {birthdayReviewPlan,isBirthdayBooking} from './birthdayReviewSequence.js';

export function defaultBookingReviewPlan(row,now=new Date()) {
 if(row?.review?.doNotRequest || row?.review?.googleReceivedAt || row?.review?.source==='google')return undefined;
 if(isBirthdayBooking(row))return birthdayReviewPlan(now);
 return {enabled:true,exclusive:true,configuredAt:now,items:[{automationNumber:3,offsetDays:3},{automationNumber:13,offsetDays:10},{automationNumber:15,offsetDays:17}]};
}

// Seed only newly-created records. Existing communicated dates, opt-outs,
// approved templates and issued documents are never changed by this hook.
export function installNewBookingClientPreparationHooks(schema){
 schema.pre('validate',function(){
  if(!this.isNew)return;
  if(this.reviewRequestPlan===undefined)this.reviewRequestPlan=defaultBookingReviewPlan(this);
  if(!this.clientDocumentPreparation?.state)this.clientDocumentPreparation={state:'pending',nextAttemptAt:new Date()};
 });
 schema.pre('findOneAndUpdate',function(){
  if(!this.getOptions().upsert)return;
  const update=this.getUpdate()||{},values={...(update.$setOnInsert||{}),...(update.$set||{})};
  if(!Object.hasOwn(values,'reviewRequestPlan')){
   const plan=defaultBookingReviewPlan(values);
   if(plan)update.$setOnInsert={...(update.$setOnInsert||{}),reviewRequestPlan:plan};
  }
  if(!Object.hasOwn(values,'clientDocumentPreparation'))update.$setOnInsert={...(update.$setOnInsert||{}),clientDocumentPreparation:{state:'pending',nextAttemptAt:new Date()}};
  this.setUpdate(update);
 });
}
