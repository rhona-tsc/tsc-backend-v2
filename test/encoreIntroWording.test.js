import test from 'node:test';
import assert from 'node:assert/strict';
import {buildIntroEmail} from '../routes/bookingBoardRoutes.js';

test('Encore intro keeps Encore payment handling and uses the agreed song and event-sheet dates',()=>{
 for(const contactRole of ['direct_client','agent']){
  const email=buildIntroEmail({bookingRef:'1BY7H',clientEmail:'rose@example.com',clientFirstNames:'Rose',actName:'High Voltage',agent:'Encore',contactRole,eventType:'Wedding',eventDateISO:'2027-02-27',songSuggestionsDueDateISO:'2027-01-27',importMetadata:{clientEventSheetDueDateISO:'2027-01-27'}});
  for(const content of [email.text,email.html]){
   assert.match(content,/Payment for your original booking is arranged through Encore\./);
   assert.doesNotMatch(content,/Any extras agreed separately are invoiced directly/);
   assert.match(content,/Song suggestions and First Dance request due on the 27th January 2027/);
   assert.match(content,/Completed event sheet \(including playlists\) due on the 27th January 2027/);
  }
 }
});
