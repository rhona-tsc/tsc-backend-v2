import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import {retiredBookingMembers, bookingHandoverPlans, bookingHandoverEmail} from '../services/bookingHandoverState.js';
import {installBookingCalendarSyncHooks} from '../services/bookingCalendarSyncState.js';
import {runBookingMusicianHandovers} from '../services/bookingMusicianHandovers.js';

const now = new Date('2026-12-02T15:30:00Z');
const paolo = {musicianId:'old',name:'Paolo M.',email:'paolo@example.test',phone:'+447000000001',role:'Guitar',roleSlotId:'guitar-1',status:'confirmed'};
const josh = {...paolo,musicianId:'new',name:'Josh D.',email:'josh@example.test',phone:'+447000000002'};
const retired = retiredBookingMembers([paolo],[{...paolo,status:'withdrawn',withdrawnAt:now}],[],now);
const board = () => ({_id:'board',bookingRef:'REF',eventDateISO:'2026-12-10',actName:'Band',whatsappGroupLink:'https://chat.whatsapp.com/example',
  assignedMusicians:[josh],calendarSync:{retiredMembers:retired},whatsappHandovers:[]});

test('withdrawal identity survives an offered replacement and an intermediate diary sync',()=>{
  const history=retiredBookingMembers([paolo],[{...paolo,status:'withdrawn',withdrawnAt:now}],[],now);
  assert.equal(history[0].email,paolo.email);
  assert.equal(bookingHandoverPlans({...board(),assignedMusicians:[{...josh,status:'offered'}]}).length,0);
  const later=retiredBookingMembers([{...paolo,status:'withdrawn'}],[josh],history,new Date(+now+60000));
  assert.deepEqual(later,history);
  assert.equal(bookingHandoverPlans({...board(),calendarSync:{managedMembers:[josh],retiredMembers:later}})[0].incoming.name,'Josh D.');
});
test('a second role, missing slot, ambiguous slot and an unconfirmed candidate do not remove a booked musician',()=>{
  assert.equal(bookingHandoverPlans({...board(),assignedMusicians:[josh,{...paolo,roleSlotId:'other'}]}).length,0);
  assert.equal(bookingHandoverPlans({...board(),assignedMusicians:[{...josh,roleSlotId:'different'}]}).length,0);
  assert.equal(bookingHandoverPlans({...board(),assignedMusicians:[josh,{...josh,musicianId:'third'}]}).length,0);
  assert.equal(bookingHandoverPlans({...board(),assignedMusicians:[{...josh,withdrawnAt:now}]}).length,0);
});
test('a completed outgoing handover is not recreated if its replacement later cancels',()=>{
  const b=board(),plan=bookingHandoverPlans(b)[0];
  b.whatsappHandovers=[{...plan,state:'completed'}];b.assignedMusicians=[{...josh,musicianId:'third'}];
  assert.equal(bookingHandoverPlans(b).length,0);
});
test('Mongoose saves retain cancellation history in the allocation write, before its slot is overwritten',async()=>{
  const schema=new mongoose.Schema({assignedMusicians:[mongoose.Schema.Types.Mixed],calendarSync:mongoose.Schema.Types.Mixed});
  installBookingCalendarSyncHooks(schema);
  const Model=mongoose.model('BookingHandoverAtomicTest',schema);
  Model.collection.findOne=async()=>null;
  let saved;
  Model.collection.updateOne=async(_filter,update)=>{saved=update;return {matchedCount:1};};
  const doc=Model.hydrate({_id:new mongoose.Types.ObjectId(),assignedMusicians:[paolo]});
  doc.assignedMusicians=[{...paolo,status:'withdrawn',withdrawnAt:now}];await doc.save();
  assert.equal(saved.$set.calendarSync.retiredMembers[0].musicianId,'old');
  doc.assignedMusicians=[{...josh,status:'offered'}];await doc.save();
  assert.equal(doc.calendarSync.retiredMembers.length,1);
  doc.assignedMusicians=[josh];await doc.save();
  assert.equal(doc.calendarSync.retiredMembers.length,1);
  assert.equal(bookingHandoverPlans(doc)[0].incoming.musicianId,'new');
});

function fixture() {
  const b=board();let mails=0;
  const matched=filter => {
    if(filter['whatsappHandovers.key']?.$ne && b.whatsappHandovers.some(task=>task.key===filter['whatsappHandovers.key'].$ne))return -1;
    const match=filter.whatsappHandovers?.$elemMatch;
    if(match)return b.whatsappHandovers.findIndex(task=>Object.entries(match).every(([key,value])=>task[key]===value));
    if(typeof filter['whatsappHandovers.key']==='string')return b.whatsappHandovers.findIndex(task=>task.key===filter['whatsappHandovers.key']);
    return 0;
  };
  const apply=(filter,update)=>{
    const index=matched(filter);if(index<0)return false;
    if(update.$push?.whatsappHandovers)b.whatsappHandovers.push(structuredClone(update.$push.whatsappHandovers));
    for(const [path,value] of Object.entries(update.$set || {}))b.whatsappHandovers[index][path.split('.').at(-1)]=value;
    return true;
  };
  const deps={ready:true,boards:{
    find:()=>({limit:()=>({toArray:async()=>[structuredClone(b)]})}),
    updateOne:async(filter,update)=>({matchedCount:apply(filter,update)?1:0}),
    findOneAndUpdate:async(filter,update)=>apply(filter,update)?structuredClone(b):null,
  },sendEmail:async mail=>{mails++;assert.match(mail.text,/TSC Assistant/);return {ok:true,messageId:'receipt'};}};
  return {b,deps,mails:()=>mails,run:()=>runBookingMusicianHandovers({deps,now:()=>now})};
}
test('overlapping handover checks produce one persistent task and one admin alert, never false group completion',async()=>{
  const f=fixture();await Promise.all([f.run(),f.run()]);await f.run();
  assert.equal(f.b.whatsappHandovers.length,1);assert.equal(f.mails(),1);
  assert.equal(f.b.whatsappHandovers[0].state,'awaiting_admin');
  assert.equal(f.b.whatsappHandovers[0].notificationState,'sent');
  assert.equal(f.b.whatsappHandovers[0].completedAt,undefined);
});
test('an uncertain alert delivery or a process restart during sending never blindly resends it',async()=>{
  const f=fixture();let calls=0;
  f.deps.sendEmail=async()=>{calls++;throw Error('SMTP connection closed after DATA');};
  await f.run();await f.run();
  assert.equal(calls,1);assert.equal(f.b.whatsappHandovers[0].notificationState,'review_required');
  f.b.whatsappHandovers[0].notificationState='sending';await f.run();assert.equal(calls,1);
});
test('superseded replacements are not chased, and cancelled bookings do not trigger handovers',async()=>{
  const f=fixture();await f.run();f.b.assignedMusicians=[{...josh,status:'withdrawn',withdrawnAt:now}];await f.run();
  assert.equal(f.b.whatsappHandovers[0].state,'superseded');assert.equal(f.mails(),1);
  const cancelled=fixture();cancelled.b.cancellation={cancelledAt:now};await cancelled.run();assert.equal(cancelled.mails(),0);
});
test('the admin notice distinguishes a join-link from actual membership and history sharing',()=>{
  const b=board(),email=bookingHandoverEmail(b,bookingHandoverPlans(b)[0]);
  assert.match(email.text,/Add Josh/);assert.match(email.text,/Remove Paolo/);
  assert.match(email.text,/Share all available message history/);assert.match(email.text,/does not mean those steps have already happened/);
});
