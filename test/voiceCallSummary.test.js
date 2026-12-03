import test from 'node:test';
import assert from 'node:assert/strict';
import {managementCallEmail} from '../services/voiceCallReview.js';
import {buildVoiceCallSummary} from '../services/voiceCallSummary.js';
import {isVoicePromptEcho,usableVoiceTranscript} from '../services/voiceTranscriptQuality.js';
import {transcribeVoicemail} from '../services/voiceVoicemail.js';
const base={_id:'PHONE-0123456789AB',intent:'guided_enquiry',testMode:false,startedAt:new Date('2026-12-02T11:08:00Z'),caller:'+447700900123',guided:{status:'interrupted',kind:'enquiry',route:'selected',step:0,answers:{}}};
const part=transcript=>({fileId:'private-file-id',sid:'private-provider-id',transcript,status:'stored'});
const echo='The Supreme Collective. UK event enquiries, band names, venue names, postcodes, email addresses and phone numbers. Preserve literal spelling; do not invent speech.';

test('no-message mail says there is nothing to play, without suggesting processing or a completed enquiry',()=>{
 const email=managementCallEmail(base,{captureState:'draft'});
 assert.match(email.subject,/No message recorded/);assert.match(email.text,/No recording was received/);
 assert.doesNotMatch(email.text,/Recording is not yet available|ready_for_review|guided_partial_saved|County:|Budget:|Transcript: 0|Listen to recorded answers:/);
 assert.match(email.html,/Open call review/);assert.equal(email.to,'hello@thesupremecollective.co.uk');
});

test('a callback contains reason and genuine booking time without missing wedding fields or repeated internal notes',()=>{
 const call={...base,guided:{...base.guided,kind:'callback',status:'complete',step:3,answers:{name:part('Peter Example'),phone:part('Use this number'),callback_reason:part('I am a musician returning your call.')}}};
 const enquiry={clientName:'Peter Example',clientPhone:'+447700900123',callbackReason:'I am a musician returning your call.',callAppointment:{label:'Tuesday 14:40 UK time',status:'booked',testMode:false},notes:'GUIDED ANSWERS and noisy raw internals'};
 const email=managementCallEmail(call,enquiry);
 assert.match(email.subject,/Callback request — Peter Example/);assert.match(email.text,/booked in the callback calendar/);
 assert.doesNotMatch(email.text,/Event date|County|Budget|Band style|GUIDED ANSWERS|raw internals|Email address —/);
 assert.equal(email.text.split('I am a musician returning your call.').length-1,1);
 assert.match(email.html,/callReview=PHONE-0123456789AB&amp;listen=1/);assert.doesNotMatch(email.html,/private-file-id|private-provider-id/);
});

test('an interrupted enquiry explains missing preferences and uncertain spelling, preserves supplied details and links each audio part',()=>{
 const call={...base,guided:{...base.guided,step:5,consent:{emailQuotes:true,phoneFollowup:true},answers:{name:part('Зара Петрева'),phone:part('Use this number'),email:part('zara@example.com'),event_date:part('16 January 2027'),location:part('The Royal Oak, Prestbury, GL52 3DL')}}};
 const email=managementCallEmail(call,{clientName:'Зара Петрева',clientPhone:base.caller,clientEmail:'zara@example.com',eventDateISO:'2027-01-16',address:'The Royal Oak, Prestbury',postcode:'GL52 3DL'});
 assert.match(email.text,/Band style, size, instruments and budget — not captured before the call ended/);
 assert.match(email.text,/County — not identified/);assert.match(email.text,/different script/);assert.match(email.text,/Email spelling is machine-transcribed/);
 assert.match(email.html,/answer=email/);assert.match(email.text,/16 January 2027/);assert.match(email.text,/Email quotes: Yes/);
 assert.doesNotMatch(email.text,/Event date —|Email address —/);
});

test('prompt hallucinations never become a caller name or quoted answer; raw audio stays reviewable',()=>{
 const call={...base,guided:{...base.guided,answers:{name:part(echo)}}};
 const email=managementCallEmail(call,{clientName:echo});
 assert.equal(isVoicePromptEcho(echo),true);assert.equal(usableVoiceTranscript(part(echo)),'');
 assert.doesNotMatch(email.subject,/UK event enquiries/);assert.doesNotMatch(email.text,/Preserve literal spelling/);
 assert.match(email.text,/transcription repeated the AI instructions/);assert.match(email.text,/Listen to recorded answers/);
 assert.equal(isVoicePromptEcho('My band is The Supreme Collective'),false);
});

test('HTML and subject cannot render caller markup or injected headers, and private IDs/URLs never leak',()=>{
 const email=managementCallEmail({...base,guided:{...base.guided,answers:{name:part('<img src=x onerror=alert(1)>')}}},{clientName:'<img src=x onerror=alert(1)>\r\nBcc: nobody@example.com',address:'<script>alert(2)</script>'});
 assert.doesNotMatch(email.html,/<img|<script>|private-file-id|private-provider-id/);assert.match(email.html,/&lt;img/);
 assert.doesNotMatch(email.subject,/[\r\n]/);assert.equal(email.to,'hello@thesupremecollective.co.uk');
});

test('pending and failed transcription are distinct from receiving no recording',()=>{
 const call={...base,guided:{...base.guided,answers:{name:{sid:'private-provider-id',status:'queued'}}}};
 const s=buildVoiceCallSummary(call,null);assert.equal(s.audio,false);assert.notEqual(s.status,'No message recorded');assert.match(s.audioNote,/recording was received but playback is not ready/);
 assert.match(s.missing.join('\n'),/Name — recorded; transcription needs checking/);
});

test('transcription omits the echoed vocabulary prompt, stays English and rejects a repeated hint',async()=>{
 let input;const client={audio:{transcriptions:{create:async data=>{input=data;return {text:echo};}}}};
 await assert.rejects(transcribeVoicemail(Buffer.from('fixture'),{client}),/No usable/);assert.equal(input.language,'en');assert.equal(input.prompt,undefined);
});
