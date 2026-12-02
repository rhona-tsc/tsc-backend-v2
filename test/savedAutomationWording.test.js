import test from 'node:test';import assert from 'node:assert/strict';
import {buildAutomation10Email,buildAutomation11Email} from '../services/clientAutomationService.js';
import {separateDetailsEmail} from '../utils/bookingClientSequence.js';
import {savedDetailsRules} from './fixtures/savedDetailsReminderRules.js';
const row={bookingRef:'SYNTHETIC',clientFirstNames:'Test Couple',invoiceDueDateISO:'2027-03-25',paymentTermsVersion:'four-week-thursday-v1',eventDateISO:'2027-04-23',importMetadata:{separateEventDetailsReminders:true,clientEventSheetDueDateISO:'2027-03-25'}};
test('balance-only reminders contain the invoice and due date without a second deadline or sheet link',()=>{
 for(const build of[buildAutomation10Email,buildAutomation11Email]){const email=build(row);assert.match(email.text,/25th March 2027/);assert.match(email.text,/invoice attached/);assert.doesNotMatch(email.text,/separate deadline|Follow This Link|Any questions, please reply/);assert.doesNotMatch(email.html,/separate deadline|event-sheet\/SYNTHETIC/);assert.match(email.html,/TSC_Signature_2026/);}
});
test('details copy follows changes to the saved automation instead of a separate generated checklist',()=>{
 const rule={...savedDetailsRules[0],body:savedDetailsRules[0].body.replace('I hope you are doing well.','This line comes from the saved automation.')};const email=separateDetailsEmail(row,37,rule);assert.match(email.text,/This line comes from the saved automation/);assert.doesNotMatch(email.text,/running order, venue access|contacts and any outstanding details/);assert.match(email.text,/the 25th of March 2027/);assert.throws(()=>separateDetailsEmail(row,37),/saved.*missing/);
});
