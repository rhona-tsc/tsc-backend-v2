import test from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import {runBookingCalendarSync} from '../services/bookingCalendarSync.js';
import {bookingLineupFingerprint, calendarSyncRequest, installBookingCalendarSyncHooks} from '../services/bookingCalendarSyncState.js';

const at = new Date('2026-11-30T16:00:00Z');
const member = {musicianId:'person', name:'Mark C.', email:'mark@example.test', status:'confirmed', role:'Saxophone'};
const read = (obj, key) => key.split('.').reduce((value, part) => value?.[part], obj);
const set = (obj, key, value) => {const parts = key.split('.'), leaf = parts.pop(); for (const part of parts) obj = obj[part] ||= {}; obj[leaf] = value;};
function matches(obj, filter) {
  return Object.entries(filter).every(([key, value]) => key === '$or' ? value.some(choice => matches(obj, choice)) :
    value && typeof value === 'object' && !(value instanceof Date) ?
      ('$in' in value ? value.$in.includes(read(obj,key)) : '$lte' in value ? read(obj,key) != null && read(obj,key) <= value.$lte : false) :
      value === null ? read(obj,key) == null : read(obj,key) === value);
}
function fixture() {
  const board = {_id:'board', bookingRef:'REF', assignedMusicians:[{...member}], calendarSync:calendarSyncRequest(at)};
  const booking = {_id:'booking', calendarEventId:'existing'};
  let writes=0, alerts=0, mirrors=0, receipts=0;
  const apply = update => {
    for (const [key,value] of Object.entries(update.$set || {})) set(board,key,value);
    for (const [key,value] of Object.entries(update.$inc || {})) set(board,key,(read(board,key) || 0)+value);
    for (const key of Object.keys(update.$unset || {})) set(board,key,undefined);
  };
  const deps = {ready:true,
    boards:{findOneAndUpdate: async(filter,update) => {if(!matches(board,filter))return null;apply(update);return structuredClone(board);},
      updateOne:async(filter,update)=>{if(!matches(board,filter))return {matchedCount:0};apply(update);return {matchedCount:1};}},
    loadBooking:async()=>booking, loadMembers:async rows=>structuredClone(rows),
    mirrorAssignments:async()=>{mirrors++;}, syncCalendar:async()=>{writes++;return 'existing';},
    markInvited:async()=>{receipts++;}, alert:async()=>{alerts++;},
  };
  const run = (time=at) => runBookingCalendarSync({deps,now:()=>time,limit:1});
  return {board,booking,deps,run,counts:()=>({writes,alerts,mirrors,receipts})};
}

test('a failed Google write preserves acceptance, records retry and sends no false invitation receipt', async()=>{
  const f=fixture(), sync=f.deps.syncCalendar;
  f.deps.syncCalendar=async()=>{throw new Error('Google unavailable');};
  assert.equal((await f.run()).results[0].state,'retry');
  assert.equal(f.board.assignedMusicians[0].status,'confirmed');
  assert.equal(f.board.calendarSync.nextAttemptAt.toISOString(),'2026-11-30T16:01:00.000Z');
  assert.deepEqual(f.counts(),{writes:0,alerts:1,mirrors:1,receipts:0});
  assert.equal((await f.run()).results.length,0);
  f.deps.syncCalendar=sync;
  assert.equal((await f.run(new Date(+at+60000))).results[0].state,'synced');
  assert.equal(f.board.calendarSync.leaseOwner,undefined);
  assert.equal(f.counts().receipts,1);
  assert.equal((await f.run(new Date(+at+120000))).results.length,0);
});
test('workers cannot overlap or acknowledge a newer acceptance with an older result', async()=>{
  const f=fixture(); let release, entered;
  const inside=new Promise(resolve=>{entered=resolve;});
  f.deps.syncCalendar=async()=>{entered();await new Promise(resolve=>{release=resolve;});return 'existing';};
  const running=f.run();await inside;
  assert.equal((await f.run()).results.length,0);
  Object.assign(f.board.calendarSync,calendarSyncRequest(at));
  f.board.assignedMusicians.push({...member,musicianId:'new',email:'new@example.test'});
  release();
  assert.equal((await running).results[0].state,'newer_change_pending');
  assert.equal(f.board.calendarSync.state,'pending');
  f.deps.syncCalendar=async(_booking,members)=>{assert.equal(members.filter(m=>m.status==='confirmed').length,2);return 'existing';};
  assert.equal((await f.run()).results[0].state,'synced');
});
test('a process restart recovers an expired lease and retry alerts are deduplicated',async()=>{
  const f=fixture();f.board.calendarSync.state='syncing';f.board.calendarSync.leaseUntil=new Date(+at-1);
  f.deps.syncCalendar=async()=>{throw new Error('Still unavailable');};
  await f.run();await f.run(new Date(+at+60000));
  assert.equal(f.counts().alerts,1);assert.equal(f.board.calendarSync.attempts,2);
});
test('replacing a musician removes their managed guest while retaining the new confirmed musician',async()=>{
  const f=fixture();f.board.calendarSync.managedMembers=[{...member,musicianId:'old',email:'old@example.test'}];
  f.deps.syncCalendar=async(_booking,members)=>{
    assert.equal(members.find(m=>m.email==='old@example.test').status,'withdrawn');
    assert.equal(members.find(m=>m.email==='mark@example.test').status,'confirmed');return 'existing';};
  await f.run();assert.deepEqual(f.board.calendarSync.managedMembers,[{musicianId:'person',email:member.email,status:'confirmed'}]);
});
test('a prior withdrawal still removes its diary guest after a different replacement offer overwrote the slot',async()=>{
  const f=fixture();f.board.calendarSync.managedMembers=[member];
  f.board.calendarSync.retiredMembers=[{...member,musicianId:'old',email:'old@example.test',status:'withdrawn'}];
  let checked=false;
  f.deps.syncCalendar=async(_booking,members)=>{
    assert.equal(members.find(m=>m.email==='old@example.test').status,'withdrawn');checked=true;return 'existing';};
  await f.run();assert.equal(checked,true);
});
test('uncertain diary identity remains queued for review instead of creating another invitation',async()=>{
  const f=fixture();f.deps.syncCalendar=async()=>{throw Object.assign(new Error('Ambiguous diary'),{code:'BOOKING_CALENDAR_REVIEW_REQUIRED'});};
  assert.equal((await f.run()).results[0].state,'review_required');
  assert.equal(f.board.calendarSync.nextAttemptAt.toISOString(),'2026-11-30T17:00:00.000Z');
  assert.equal(f.counts().receipts,0);assert.equal(f.counts().alerts,1);
});
test('unchanged lineup repairs core mirrors without sending another calendar update',async()=>{
  const f=fixture();f.board.calendarSync.syncedHash=bookingLineupFingerprint([member]);
  await f.run();assert.equal(f.counts().writes,0);assert.equal(f.counts().mirrors,1);
});
test('a known cancelled booking is never re-created in the diary',async()=>{
  const f=fixture();f.board.bookingStatus='cancelled';await f.run();assert.equal(f.counts().writes,0);
});
test('an unallocated manual row without a core booking never generates a false diary failure alert',async()=>{
  const f=fixture();f.board.assignedMusicians=[];f.deps.loadBooking=async()=>null;
  assert.equal((await f.run()).results[0].state,'not_required');assert.equal(f.counts().alerts,0);
});

test('Mongoose saves and query updates persist a sync request alongside the allocation',async()=>{
  const schema=new mongoose.Schema({assignedMusicians:[mongoose.Schema.Types.Mixed],calendarSync:mongoose.Schema.Types.Mixed});
  installBookingCalendarSyncHooks(schema);
  const Model=mongoose.model('CalendarSyncAtomicTest',schema);
  let saved;
  Model.collection.insertOne=async value=>{saved=structuredClone(value);return {insertedId:value._id};};
  const doc=new Model({assignedMusicians:[member]});await doc.save();
  assert.equal(saved.assignedMusicians[0].status,'confirmed');assert.equal(saved.calendarSync.state,'pending');
  Model.collection.findOne=async()=>({_id:doc._id,assignedMusicians:[{...member,musicianId:'old'}]});
  for(const op of ['updateOne','updateMany','findOneAndUpdate']) {
    Model.collection[op]=async(_filter,update)=>{saved=update;return op==='findOneAndUpdate'?null:{matchedCount:1};};
    await Model[op]({_id:doc._id},{$set:{assignedMusicians:[member]}});
    assert.equal(saved.$set['calendarSync.state'],'pending');assert.ok(saved.$set['calendarSync.version']);
    if(op!=='updateMany') assert.equal(saved.$set['calendarSync.managedMembers'][0].musicianId,'old');
  }
});
