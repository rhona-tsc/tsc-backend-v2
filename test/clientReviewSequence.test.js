import {savedDetailsRules} from './fixtures/savedDetailsReminderRules.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { clientReviewSequence } from '../utils/clientReviewSequence.js';
import { separateDetailsEmail } from '../utils/bookingClientSequence.js';
import { buildClientReviewEmail, runClientAutomations } from '../services/clientAutomationService.js';

const rules = [3, 13, 15, 41].map(sourceNumber => ({
  sourceNumber, enabled: true, subject: 'Thank you from {pulse.dropdown} 💖',
  body: 'Hi {pulse.text7},\n\n{pulse.dropdown} really enjoyed performing for your {pulse.dup__of_event_type}!\n\nYour opinion is so important to us.\n\nWarmest wishes,\nRhona & {pulse.dropdown} ✨',
}));
const row = {
  _id: 'synthetic-booking', bookingRef: 'SYNTHETIC-REVIEW', clientEmail: 'client@example.com',
  clientFirstNames: 'Test Client', actName: 'RnB Magic', actTscName: 'Committed to Kisstory',
  eventType: 'Wedding', eventDateISO: '2026-11-28', siteAutomationsEnabled: true,
  invoiceDueDateISO: '2026-11-19', songSuggestionsDueDateISO: '2026-10-28',
  importMetadata: { clientAutomationMode: 'reviews_only', clientEventSheetDueDateISO: '2027-05-20', clientEventSheetUrl: 'https://example.com/original-sheet', separateEventDetailsReminders: true, referralEmailEnabled: true },
};
row.reviewRequestPlan = clientReviewSequence(row, new Date('2026-11-30'), { firstSubject: 'Thank you from {{act_name}} 💖' });

test('review plans reference saved standard bodies, preserve booked names and include one branded footer', () => {
  assert.deepEqual(row.reviewRequestPlan.items.map(i => i.offsetDays), [3,10,17]);
  assert.ok(row.reviewRequestPlan.items.every(i => !i.body));
  for (const item of row.reviewRequestPlan.items) {
    const email = buildClientReviewEmail(rules.find(r => r.sourceNumber === item.automationNumber), row);
    assert.match(email.text, /Your opinion is so important to us/);
    assert.match(email.text, /Rhona & RnB Magic/);
    assert.doesNotMatch(email.text, /Committed to Kisstory|\{pulse\.|\{\{/);
    assert.equal(email.html.split('TSC_Signature_2026').length - 1, 1);
    assert.match(email.text, /Registered Office:/);
  }
  assert.equal(buildClientReviewEmail(rules[0], row).subject, 'Thank you from RnB Magic 💖');
  assert.deepEqual(clientReviewSequence({...row,eventType:'60th Birthday Party'}).items.map(i=>i.automationNumber), [13,15,41]);
});

test('details reminders use the saved template, ordinal date, original link and footer', () => {
  for (const [number,word] of [[37,'Soon'],[38,'Today']]) {
    const email=separateDetailsEmail(row,number,savedDetailsRules.find(rule=>rule.sourceNumber===number));
    assert.equal(email.subject, `Automated Reminder: Event Sheet and Playlists Due ${word}`);
    assert.match(email.text, /I hope you are doing well\./);
    assert.doesNotMatch(email.text, /Please check the running order|venue access, contacts/);
    assert.doesNotMatch(email.text, /playlist requests|Payment has a separate deadline|Please keep the sheet updated/);
    assert.match(email.text, /please disregard this email\./);
    assert.match(email.text, /Warmest wishes,/);
    assert.match(email.html, /href="https:\/\/example.com\/original-sheet"/);
    assert.equal(email.html.split('TSC_Signature_2026').length-1,1);
  }
  assert.match(separateDetailsEmail(row,37,savedDetailsRules[0]).text, /are due on the 20th of May 2027/);
  for(const [day,ordinal] of [['01','1st'],['02','2nd'],['03','3rd'],['11','11th'],['12','12th'],['13','13th'],['21','21st']]) {
    assert.ok(separateDetailsEmail({...row,importMetadata:{...row.importMetadata,clientEventSheetDueDateISO:`2027-05-${day}`}},37,savedDetailsRules[0]).text.includes(`on the ${ordinal} of May 2027`));
  }
});

test('reviews-only sends the three reviews once and never calls non-review workflows or external services', async () => {
  process.env.CLIENT_AUTOMATIONS_ENABLED='true';process.env.CLIENT_AUTOMATIONS_NOT_BEFORE='';
  process.env.CLIENT_AUTOMATION_EMAIL_ALLOWLIST='client@example.com';process.env.CLIENT_AUTOMATION_BOOKING_REF_ALLOWLIST='SYNTHETIC-REVIEW';
  const history=[],sent=[];
  const options={
    bookingModel:{find:()=>({lean:async()=>[row]})},
    automationConfigModel:{findOne:()=>({lean:async()=>({rules})})},
    deliveryModel:{find:()=>({lean:async()=>history.filter(h=>h.status==='sent')}),findOne:async q=>history.find(h=>h.automationKey===q.automationKey),create:async v=>{const h={...v,save:async()=>{}};history.push(h);return h;}},
    emailSender:async m=>{sent.push(m);return {ok:true,messageId:'synthetic'};},
    actProfileModel:{findOne:()=>{throw Error('No profile lookup in reviews-only mode');}},
    attachmentBuilder:async()=>{throw Error('No invoice in reviews-only mode');},
    extrasAttachmentBuilder:async()=>{throw Error('No extras in reviews-only mode');},
    clientLinkBuilder:async()=>{throw Error('No generated sheet link for reviews');},
  };
  for(const day of ['2026-11-30','2026-12-01','2026-12-01','2026-12-08','2026-12-15','2027-01-01']) {
    const result=await runClientAutomations({...options,now:new Date(day+'T09:00:00Z')});
    assert.equal(result.failed,0);
  }
  assert.equal(sent.length,3);
  assert.deepEqual(history.map(h=>h.automationNumber),[3,13,15]);
  row.review={doNotRequest:true};history.length=0;sent.length=0;
  await runClientAutomations({...options,now:new Date('2026-12-01T09:00:00Z')});
  assert.equal(sent.length,0);delete row.review;
});


test('activating an imported booking skips its old add-on catch-up', async () => {
  process.env.CLIENT_AUTOMATIONS_ENABLED='true';process.env.CLIENT_AUTOMATIONS_NOT_BEFORE='';
  process.env.CLIENT_AUTOMATION_EMAIL_ALLOWLIST='client@example.com';process.env.CLIENT_AUTOMATION_BOOKING_REF_ALLOWLIST='SYNTHETIC-REVIEW';
  const imported={...row,eventDateISO:'2027-04-03',invoiceDueDateISO:'2027-03-25',songSuggestionsDueDateISO:'2027-03-03',introEmailSentAt:'2025-12-16',importMetadata:{clientAutomationMode:'all',skipPastClientAutomations:true}};
  const sent=[];
  const result=await runClientAutomations({now:new Date('2026-11-30T09:00:00Z'),bookingModel:{find:()=>({lean:async()=>[imported]})},automationConfigModel:{findOne:()=>({lean:async()=>({rules})})},deliveryModel:{find:()=>({lean:async()=>[]}),findOne:async()=>null},emailSender:async m=>{sent.push(m);return {ok:true};},actProfileModel:{findOne:()=>{throw Error('Old add-on must not load pricing');}}});
  assert.equal(result.failed,0);assert.equal(sent.length,0);
});
