import test from 'node:test';import assert from 'node:assert/strict';
import {hasBookedDJ,selectEventDetailsReminderRule} from '../utils/eventDetailsReminderVariant.js';
import {separateDetailsEmail} from '../utils/bookingClientSequence.js';
const row={bookingRef:'TEST-DJ',actName:'Test Agency Band',clientFirstNames:'Test Couple',eventDateISO:'2027-04-23',performancePlan:'2 x 60 or 3 x 40; band-member DJ',importMetadata:{clientEventSheetDueDateISO:'2027-03-25'}};
const rules=[37,38].map(sourceNumber=>({sourceNumber,enabled:true,subject:'Standard reminder',body:'Standard playlists reminder'}));
rules.push({sourceNumber:40,subject:'Saved DJ reminder',body:'Hi {pulse.text7},\n\nYour Advanced DJ Requests are due next week on {pulse.date3}. Please also add any playlists you would like the DJ to use.\nThe Event Sheet should also be complete by this date too, to ensure {pulse.dropdown} has the details.\n[Follow This Link to your Event Sheet]({pulse.link})\n\nWarmest wishes,\nRhona ✨'});
test('a booked DJ uses the saved DJ template on both existing reminder dates',()=>{
  for(const number of [37,38]) {
    const rule=selectEventDetailsReminderRule(row,number,rules),mail=separateDetailsEmail(row,number,rule);
    assert.equal(rule.sourceNumber,number);assert.equal(rule.templateSourceNumber,40);
    assert.match(mail.text,/Advanced DJ Requests/);assert.match(mail.text,/any playlists you would like the DJ to use/);
    assert.match(mail.text,/Test Agency Band/);assert.doesNotMatch(mail.text,/\{pulse\.|\{\{/);assert.match(mail.html,/TSC_Signature_2026/);
    if(number===38){assert.match(mail.text,/due today/);assert.doesNotMatch(mail.text,/next week|by this date/)}else assert.match(mail.text,/the 25th of March 2027/);
  }
});
test('playlist-only bookings keep their saved standard reminders and service must be booked',()=>{
  assert.equal(hasBookedDJ({bookingDetails:{playlistService:'manned_playlist'}}),false);
  assert.equal(hasBookedDJ({bookingDetails:{playlistService:'spotify_playlist'}}),false);
  assert.equal(hasBookedDJ({bookingDetails:{playlistService:'pro_dj'}}),true);
  assert.equal(hasBookedDJ({bookingDetails:{playlistService:'manned_playlist',djServicesBooked:true}}),true);
  assert.equal(selectEventDetailsReminderRule({},37,rules),rules[0]);
  assert.throws(()=>selectEventDetailsReminderRule(row,37,rules.slice(0,2)),/saved Advanced DJ/);
});
