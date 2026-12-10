import test from 'node:test';import assert from 'node:assert/strict';import mongoose from 'mongoose';
import {defaultBookingReviewPlan,installNewBookingClientPreparationHooks} from '../utils/newBookingClientPreparation.js';
import {bookingInvoicePreparationDecision,preparePendingBookingClientDocuments} from '../services/bookingClientDocumentPreparation.js';
test('new weddings get three reviews, birthdays keep birthday wording, and opt-outs are respected',()=>{
 assert.deepEqual(defaultBookingReviewPlan({eventType:'Wedding'}).items.map(x=>x.offsetDays),[3,10,17]);
 assert.equal(defaultBookingReviewPlan({eventType:'Birthday Party'}).items[2].automationNumber,41);
 assert.equal(defaultBookingReviewPlan({review:{doNotRequest:true}}),undefined);
});
test('new document validation seeds preparation without replacing an explicitly paused plan',async()=>{
 const s=new mongoose.Schema({eventType:String,reviewRequestPlan:mongoose.Schema.Types.Mixed,clientDocumentPreparation:mongoose.Schema.Types.Mixed});installNewBookingClientPreparationHooks(s);const M=mongoose.model('NewBookingPreparationTest',s);
 const a=new M({eventType:'Wedding'});await a.validate();assert.equal(a.reviewRequestPlan.items.length,3);assert.equal(a.clientDocumentPreparation.state,'pending');
 const b=new M({eventType:'Wedding',reviewRequestPlan:{enabled:false}});await b.validate();assert.equal(b.reviewRequestPlan.enabled,false);
});
test('Encore, external invoices and cancelled rows cannot generate a new main invoice',()=>{
 assert.equal(bookingInvoicePreparationDecision({agent:'Encore'}),'externally_settled');
 assert.equal(bookingInvoicePreparationDecision({invoicePdfUrl:'https://existing'}),'existing_document');
 assert.equal(bookingInvoicePreparationDecision({bookingStatus:'cancelled'}),'cancelled');
 assert.throws(()=>bookingInvoicePreparationDecision({bookingRef:'new'}),/positive agreed total/);
});
test('preparation records a recoverable retry and never sends client messages',async()=>{
 const rows=[{_id:'a',bookingRef:'new',eventDateISO:'2027-07-03',grossValue:2000,bandSize:2,assignedMusicians:[{name:'Singer',fee:400},{name:'Bassist',fee:400}]}];let writes=[];
 const result=await preparePendingBookingClientDocuments({deps:{boards:{findOneAndUpdate:async()=>rows.shift(),updateOne:async(q,u)=>writes.push(u)},generate:async()=>{throw Error('temporary provider failure');}},now:()=>new Date('2026-12-09T12:00:00Z')});
 assert.equal(result[0].state,'retry');assert.equal(writes[0].$set['clientDocumentPreparation.state'],'retry');assert.equal(writes[0].$set['clientDocumentPreparation.nextAttemptAt'].toISOString(),'2026-12-09T12:05:00.000Z');
});

test('new invoices wait for complete fees instead of showing all income as supplier pass-through',()=>{assert.throws(()=>bookingInvoicePreparationDecision({bookingRef:'new',eventDateISO:'2027-07-03',grossValue:2000}),/approved musician fees/);assert.equal(bookingInvoicePreparationDecision({bookingRef:'new',eventDateISO:'2027-07-03',grossValue:2000,bandSize:2,assignedMusicians:[{name:'Singer',fee:400},{name:'Bassist',fee:400}]}),'generate');});
