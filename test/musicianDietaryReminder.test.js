import test from 'node:test';import assert from 'node:assert/strict';
import {runDietaryProfileReminders} from '../services/musicianDietaryReminderService.js';
const id='6920b022cddfe7353a7806a6';
test('only confirmed upcoming musicians with a missing diet get one email across bookings and runs',async()=>{
 const rows=[{eventDateISO:'2027-05-15',assignedMusicians:[{musicianId:id,status:'confirmed'},{musicianId:'69b966867ff9abd751f948b3',status:'offered'}]},{eventDateISO:'2027-05-30',assignedMusicians:[{musicianId:id,status:'accepted'}]}];
 const p={_id:id,firstName:'Test',email:'test@example.test',dietaryRequirements:''},records=new Map(),messages=[];
 const chain=value=>({select(){return this},lean:async()=>value});
 const ledger={async findOneAndUpdate(q,u){if(records.get(q._id)?.status==='sent')throw Object.assign(Error('duplicate'),{code:11000});const r={...records.get(q._id),...u.$set};records.set(q._id,r);return r;},async updateOne(q,u){records.set(q._id,{...records.get(q._id),...u.$set})}};
 const options={now:new Date('2026-12-03T14:00:00Z'),bookingModel:{find:()=>chain(rows)},musicianModel:{find:q=>{assert.deepEqual(q._id.$in,[id]);return chain([p])},findById:()=>chain(p)},ledger,emailSender:async email=>{messages.push(email);return {ok:true,messageId:'synthetic'}}};
 assert.equal((await runDietaryProfileReminders(options)).sent,1);assert.equal((await runDietaryProfileReminders(options)).sent,0);assert.equal(messages.length,1);assert.match(messages[0].text,/No dietary requirements/);assert.match(messages[0].html,/musicians-dashboard/);
 p.dietaryRequirements='No dietary requirements';assert.equal((await runDietaryProfileReminders(options)).missing,0);
});
test('quiet hours do not query bookings or send messages',async()=>{
 const result=await runDietaryProfileReminders({now:new Date('2026-12-03T02:00:00Z'),ledger:{},bookingModel:{find(){throw Error('must not query')}}});assert.equal(result.outsideHours,true);
});
