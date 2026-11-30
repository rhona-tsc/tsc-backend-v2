import {isBirthdayBooking} from './birthdayReviewSequence.js';
// Reference the saved standard templates; do not fork their wording per booking.
export function clientReviewSequence(row,now=new Date(),{firstSubject}={}) {
 const birthday=isBirthdayBooking(row);
 return {enabled:true,exclusive:true,configuredAt:now,items:[
  {automationNumber:birthday?13:3,offsetDays:3,...(firstSubject?{subject:firstSubject}:{})},
  {automationNumber:birthday?15:13,offsetDays:10},
  {automationNumber:birthday?41:15,offsetDays:17},
 ]};
}
