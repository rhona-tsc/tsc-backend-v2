import {guidedQuestions} from './voiceGuidedFlow.js';
import {isVoicePromptEcho,usableVoiceTranscript,voiceSpellingNeedsReview} from './voiceTranscriptQuality.js';

const text = (value, max=1800) => typeof value === 'string' ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,'').trim().slice(0,max) : '';
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const permission = v => v === true ? 'Yes' : v === false ? 'No' : 'Not confirmed';
const dateLabel = iso => /^\d{4}-\d{2}-\d{2}$/.test(iso || '') && Number.isFinite(+new Date(iso)) ? new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',dateStyle:'long'}).format(new Date(iso)) : text(iso);
const money = value => Number(value)>0 ? new Intl.NumberFormat('en-GB',{style:'currency',currency:'GBP',maximumFractionDigits:0}).format(value) : '';

export function buildVoiceCallSummary(call, enquiry) {
  const answers=call.guided?.answers || {}, questions=guidedQuestions(call);
  const answer=key=>usableVoiceTranscript(answers[key]);
  const guided=call.intent==='guided_enquiry'||!!call.guided, callback=call.guided?.kind==='callback'||enquiry?.enquiryTopic==='human_callback';
  const recorded=Object.values(answers).filter(a=>a.fileId||a.sid).length;
  const audio=call.recording?.fileId||Object.values(answers).some(a=>a.fileId);
  const hasSpeech=guided ? Object.values(answers).some(a=>usableVoiceTranscript(a)) : !!(call.voicemail?.transcript||call.turns?.some(t=>t.role==='user'&&t.text));
  const savedDetails=[enquiry?.clientName,enquiry?.clientEmail,enquiry?.clientPhone,enquiry?.eventDateISO,enquiry?.address,enquiry?.callbackReason].some(v=>text(v)&&!isVoicePromptEcho(v)&&v!=='Guided band enquiry');
  const noMessage=!recorded&&!call.recording?.sid&&!audio&&!hasSpeech&&!savedDetails;
  const ref=/^PHONE-[A-F\d]{12}$/.test(call._id||'') ? call._id : '';
  const reviewUrl=`https://admin.thesupremecollective.co.uk/enquiry-board${ref?`?callReview=${encodeURIComponent(ref)}`:''}`;
  const listenUrl=`${reviewUrl}${ref?'&listen=1':''}`;
  const name=isVoicePromptEcho(enquiry?.clientName)?'':text(enquiry?.clientName,120);
  const displayName=voiceSpellingNeedsReview(name)?'Name spelling to check':name;
  const caller=text(call.caller,40), phone=text(enquiry?.clientPhone,40), email=text(enquiry?.clientEmail,150);
  const consent=call.guided?.consent||enquiry?.draftDetails?.guidedConsent;
  const status=noMessage?'No message recorded':callback?'Callback request':guided&&call.guided?.status!=='complete'?'Partial band enquiry':'Band enquiry';
  const sections=[], missing=[], checks=[];
  const add=(title,rows)=>{const present=rows.filter(([,v])=>v!==''&&v!==undefined&&v!==null);if(present.length)sections.push({title,rows:present});};
  const missingAnswer = key => {
    if(!guided)return 'not supplied';
    const q=questions.findIndex(q=>q.key===key), a=answers[key];
    if(a?.fileId||a?.sid)return 'recorded; transcription needs checking';
    if(a?.status==='absent')return 'no answer recorded';
    if(call.guided?.route==='menu'||q>=(call.guided?.step||0))return 'not captured before the call ended';
    return 'no usable answer saved';
  };
  add('Contact',[
    ['Name',name?`${name}${voiceSpellingNeedsReview(name)?' (check the recorded name)':''}`:'Not captured'],
    ['Phone',phone || (caller?`${caller} (caller ID only; preferred contact not confirmed)`:'Not captured')],
    ['Email',email || (!callback&&!noMessage?(consent?.emailQuotes===false?'Email quotes declined':`Not captured${guided?` — ${missingAnswer('email')}`:''}`):'')],
    ['Preferred follow-up',text(enquiry?.preferredContactMethod)],
  ]);
  if(phone&&caller&&phone!==caller)add('Caller ID',[['Number detected',`${caller} (different from supplied phone)`]]);
  if(!noMessage){
    if(callback){
      add('Reason for calling',[['Message',answer('callback_reason')||text(enquiry?.callbackReason)||'Not captured']]);
      const slot=enquiry?.callAppointment;
      const booked=call.testMode===false&&slot?.status==='booked'&&slot?.testMode!==true;
      add('Callback',[['Time',slot?.label ? `${slot.label} — ${booked?'booked in the callback calendar':call.testMode===false?'request only; check calendar status':'test proposal; not booked'}` : answer('callback_preference')||'No callback time booked']]);
      if(!answer('callback_reason')&&!enquiry?.callbackReason)missing.push(`Reason for calling — ${missingAnswer('callback_reason')}`);
    }else{
      add('Event',[
        ['Date',dateLabel(enquiry?.eventDateISO)||answer('event_date')],
        ['Venue / location',text(enquiry?.address)||answer('location')],
        ['County',text(enquiry?.county)],['Postcode',text(enquiry?.postcode)],['Budget',money(enquiry?.maxBudget)],
      ]);
      add('What they are looking for',[
        ['Band preferences',answer('preferences')],
        ['Style',enquiry?.styles?.join(', ')],['Band size',text(enquiry?.preferredSize)],
        ['Instruments',enquiry?.mustHaveInstruments?.join(', ')||enquiry?.draftDetails?.fields?.mustHaveInstruments?.join(', ')],
        ['Bands mentioned',text(enquiry?.preferredBands)||enquiry?.draftDetails?.fields?.preferredBands||(enquiry?.selectedBands||[]).map(b=>b.name).join(', ')],
        ['Additional requests',answer('extras')],
      ]);
      if(!enquiry?.eventDateISO)missing.push(`Event date${answer('event_date')?' — confirm full date and year':` — ${missingAnswer('event_date')}`}`);
      if(!enquiry?.address&&!answer('location'))missing.push(`Venue / location — ${missingAnswer('location')}`);
      if((enquiry?.address||answer('location'))&&!enquiry?.county)missing.push('County — not identified from the venue answer; confirm before pricing travel');
      if((enquiry?.address||answer('location'))&&!enquiry?.postcode)missing.push('Venue postcode — needs confirmation');
      if(!answer('preferences')&&!enquiry?.styles?.length&&!enquiry?.preferredSize)missing.push(`Band style, size, instruments and budget — ${missingAnswer('preferences')}`);
      else if(!enquiry?.maxBudget)missing.push('Budget — not supplied in the saved band preferences');
      if(!answer('extras')&&guided)missing.push(`Additional requests — ${missingAnswer('extras')}`);
    }
    if(!callback&&enquiry?.callAppointment?.label){
      const slot=enquiry.callAppointment, booked=call.testMode===false&&slot.status==='booked'&&slot.testMode!==true;
      add('Callback',[['Time',`${slot.label} — ${booked?'booked in the callback calendar':call.testMode===false?'request only; check calendar status':'test proposal; not booked'}`]]);
    }
    if(!name)missing.unshift(`Name — ${missingAnswer('name')}`);
    if(!phone)missing.push(`Preferred phone number — ${missingAnswer('phone')}`);
    if(!callback&&!email&&consent?.emailQuotes!==false)missing.push(`Email address — ${missingAnswer('email')}`);
  }
  if(voiceSpellingNeedsReview(name))checks.push('Name transcription uses a different script from the English call. Listen to the name answer to check the spelling; no spelling has been guessed.');
  if(Object.values(answers).some(a=>isVoicePromptEcho(a.transcript)||a.transcriptRejected)||isVoicePromptEcho(enquiry?.clientName))checks.push('A transcription repeated the AI instructions. It has been excluded from the summary; check the saved audio.');
  if(email)checks.push('Email spelling is machine-transcribed; check the recorded email before sending quotes.');
  if(call.transcriptHasGaps||Object.values(answers).some(a=>['needs_review','queued'].includes(a.status)))checks.push('Some recorded answers have no reliable transcript. Listen to those answers before using the details.');
  if(!callback&&!guided&&call.voicemail?.transcript)add('Caller message',[['Transcript',text(call.voicemail.transcript,2400)]]);
  if((consent||guided)&&!noMessage)add('Follow-up permission',[[callback?'Phone callback':'Phone follow-up',permission(consent?.phoneFollowup)],...(!callback?[['Email quotes',permission(consent?.emailQuotes)]]:[])]);
  const action=noMessage?'No answers were saved. This is an unanswered intake, not a completed enquiry. The detected caller number is shown above for review.':callback?'Review the caller’s message and callback time, then follow up using the supplied number.':`${audio?'Listen to the recorded answers':'Review the saved transcript'}, check contact spelling and collect the missing details below before preparing quotes or band requests.`;
  let audioNote=audio?'Private audio is available for 90 days after the call. Sign in to the admin portal to listen. Guided calls contain separate answer recordings, not a continuous recording of the greeting and questions.':noMessage?'No recording was received for this call. There is no message to play.':recorded||call.recording?.sid?'A recording was received but playback is not ready. Open the call review to check processing.':'No audio is available for this earlier conversation; any saved transcript is in the call review.';
  const parts=guided?questions.filter(q=>answers[q.key]?.fileId).map(q=>({label:q.label,url:`${listenUrl}&answer=${encodeURIComponent(q.key)}`})):[];
  const date=call.startedAt&&Number.isFinite(+new Date(call.startedAt))?new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/London',dateStyle:'medium',timeStyle:'short'}).format(new Date(call.startedAt)):'Unknown time';
  return {status,name,displayName,date,ref:call._id,reviewUrl,listenUrl,audio:!!audio,audioNote,parts,action,sections,missing,checks,test:call.testMode!==false};
}

export function renderVoiceCallEmail(call,enquiry,{to}={}) {
  const s=buildVoiceCallSummary(call,enquiry);
  const footer=s.test?'Pilot test — no customer or musician messages were sent.':'Team review required. No quotes or band availability requests have been sent by this call intake.';
  const lines=[`${s.test?'TEST · ':''}${s.status}`,`${s.date} UK time · ${s.ref}`,`Next step: ${s.action}`,s.audio?`Listen to recorded answers: ${s.listenUrl}`:`Open call review: ${s.reviewUrl}`,s.audioNote];
  for(const section of s.sections)lines.push(`${section.title}\n${section.rows.map(([k,v])=>`${k}: ${v}`).join('\n')}`);
  if(s.missing.length)lines.push(`Still needed\n${s.missing.map(v=>`• ${v}`).join('\n')}`);
  if(s.checks.length)lines.push(`Check against the audio\n${s.checks.map(v=>`• ${v}`).join('\n')}`);
  lines.push(footer);
  const sectionHtml=s.sections.map(section=>`<h2 style="font-size:17px;margin:26px 0 8px">${escape(section.title)}</h2><table role="presentation" style="border-collapse:collapse;width:100%">${section.rows.map(([k,v])=>`<tr><td style="padding:9px 12px 9px 0;border-bottom:1px solid #e5e7eb;color:#59636d;vertical-align:top;width:130px">${escape(k)}</td><td style="padding:9px 0;border-bottom:1px solid #e5e7eb;white-space:pre-wrap;overflow-wrap:anywhere">${escape(v)}</td></tr>`).join('')}</table>`).join('');
  const list=(title,items)=>items.length?`<h2 style="font-size:17px;margin:26px 0 8px">${title}</h2><ul style="padding-left:22px;margin:8px 0">${items.map(v=>`<li style="margin:7px 0">${escape(v)}</li>`).join('')}</ul>`:'';
  const html=`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Call summary | The Supreme Collective</title></head><body style="margin:0;background:#f3f5f5;font-family:Arial,Helvetica,sans-serif;color:#172b2a;line-height:1.5"><div style="max-width:640px;margin:24px auto;background:#fff;padding:28px;border-radius:12px"><p style="font-size:12px;letter-spacing:1px;color:#526461;margin:0">THE SUPREME COLLECTIVE · ${s.test?'TEST CALL':'PHONE CALL'}</p><h1 style="font-size:26px;line-height:1.2;margin:12px 0">${escape(s.status)}${s.displayName?` — ${escape(s.displayName)}`:''}</h1><p style="color:#59636d;margin:0 0 20px">${escape(s.date)} UK time</p><div style="background:#eff7f5;border-left:4px solid #006b60;padding:14px 16px"><strong>Next step</strong><br>${escape(s.action)}</div><p style="margin:24px 0 12px"><a href="${escape(s.audio?s.listenUrl:s.reviewUrl)}" style="background:#006b60;color:#fff;padding:12px 18px;border-radius:6px;display:inline-block;text-decoration:none;font-weight:bold">${s.audio?'Listen to recorded answers':'Open call review'}</a></p><p style="font-size:13px;color:#59636d">${escape(s.audioNote)}</p>${s.parts.length?`<p style="font-size:13px">Jump to: ${s.parts.map(p=>`<a style="color:#006b60" href="${escape(p.url)}">${escape(p.label)}</a>`).join(' · ')}</p>`:''}${sectionHtml}${list('Still needed',s.missing)}${list('Check against the audio',s.checks)}<p style="border-top:1px solid #e5e7eb;padding-top:20px;margin-top:28px;color:#59636d;font-size:12px">${escape(footer)}<br>Reference: ${escape(s.ref)}<br><a href="${escape(s.reviewUrl)}" style="color:#006b60">Open the enquiry board and full transcript</a></p></div></body></html>`;
  return {to,subject:`${s.test?'[AI test call]':'[AI call]'} ${s.status}${s.displayName?` — ${s.displayName.replace(/[\r\n]/g,' ')}`:''} — ${s.ref}`,text:lines.join('\n\n'),html};
}
