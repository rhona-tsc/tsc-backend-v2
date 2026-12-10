import test from 'node:test';
import assert from 'node:assert/strict';
import {originalBookingPaymentProvider,resolveExternallyCollectedSettlement} from '../utils/encoreSettlement.js';
import {getBalanceAmounts} from '../services/bookingBalancePaymentService.js';
import {bookingInvoicePreparationDecision} from '../services/bookingClientDocumentPreparation.js';
import {buildIntroInvoiceAttachments} from '../utils/introInvoiceAttachment.js';
const row = () => ({bookingRef:'155687F6146',agent:'Freak Music',originalBookingTotal:3216,
  grossValue:3216,importMetadata:{originalBookingCollectedByAgent:true,originalBookingPaymentProvider:'Freak Music'}});
test('verified Freak collection prevents duplicate original charges and retains separate extras',async()=>{
 const b=row(),before=JSON.stringify(b);
 assert.equal(resolveExternallyCollectedSettlement(b).remainingAmount,0);
 assert.equal(resolveExternallyCollectedSettlement(b).paymentArrangement.provider,'Freak Music');
 assert.equal(bookingInvoicePreparationDecision(b),'externally_settled');
 assert.throws(()=>getBalanceAmounts(b),/Freak Music/);
 assert.deepEqual(await buildIntroInvoiceAttachments({...b,invoiceUrl:'https://example.test/old.pdf'}),[]);
 assert.equal(JSON.stringify(b),before);
 b.extras=[{price:150,quantity:1}];assert.equal(resolveExternallyCollectedSettlement(b).remainingAmount,150);
 b.payments={extrasPaymentReceived:true};assert.equal(resolveExternallyCollectedSettlement(b).remainingAmount,0);
});
test('ordinary agent labels do not suppress invoices; unverified agency totals stay unresolved',()=>{
 assert.equal(originalBookingPaymentProvider({agent:'Freak Music'}),'');
 assert.equal(resolveExternallyCollectedSettlement({agent:'Freak Music'}),null);
 assert.equal(resolveExternallyCollectedSettlement({importMetadata:row().importMetadata}),null);
 assert.equal(resolveExternallyCollectedSettlement({agent:'Encore',originalBookingTotal:100}).paymentArrangement.provider,'Encore');
});
