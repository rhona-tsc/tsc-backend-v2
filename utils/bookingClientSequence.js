import {clientEventSheetUrl} from './bookingClientLinks.js';
import {finalDetailsDueISO} from './finalDetailsDueDate.js';
import {automation37SendISO} from './automation37Schedule.js';
import {isWeddingBooking} from './referralDiscountCode.js';
import {brandedClientAutomationEmail} from './brandedClientAutomationEmail.js';
import {prepareEventDetailsReminderRule,renderEventDetailsReminderConditions} from './automation37Extras.js';
export const hasSeparateDetailsReminders = row => row?.importMetadata?.separateEventDetailsReminders === true;
export const referralSendISO = row => {
  if(!row?.importMetadata?.referralEmailEnabled || !isWeddingBooking(row) || !row.referralDiscountCode || row.bookingStatus==='cancelled') return '';
  const d=new Date(`${row.eventDateISO}T12:00:00Z`);if(Number.isNaN(d.getTime()))return '';d.setUTCDate(d.getUTCDate()+30);return d.toISOString().slice(0,10);
};
export function separateDetailsEmail(row,number,savedRule){
  if (!savedRule?.body || Number(savedRule.sourceNumber) !== Number(number)) throw new Error('The saved event-sheet reminder template is missing.');
  const rule=prepareEventDetailsReminderRule(savedRule);
  const date=finalDetailsDueISO(row),day=new Date(`${date}T12:00:00Z`),n=day.getUTCDate(),lastTwo=n%100;
  const suffix=lastTwo>=11&&lastTwo<=13?'th':({1:'st',2:'nd',3:'rd'}[n%10]||'th');
  const formatted=Number.isNaN(day.getTime())?'agreed date':`${n}${suffix} of ${day.toLocaleDateString('en-GB',{month:'long',year:'numeric',timeZone:'UTC'})}`;
  const today=Number(number)===38;
  const values={'{{client_first_name}}':row.clientFirstNames||'there','{{invoice_due_date}}':`the ${formatted}`,'{{client_event_sheet_link}}':clientEventSheetUrl(row)};
  const text=Object.entries(values).reduce((value,[tag,replacement])=>value.split(tag).join(replacement),renderEventDetailsReminderConditions(rule.body,row,rule));
  if (/\{\{[^}]+\}\}|\{pulse\.[^}]+\}/.test(text)) throw new Error('The saved event-sheet reminder has unresolved fields.');
  return brandedClientAutomationEmail({subject:rule.templateSourceNumber===40?rule.subject:`Automated Reminder: Event Sheet and Playlists Due ${today?'Today':'Soon'}`,text});
}
export function referralEmail(row,rule,actName){
  if(!referralSendISO(row))throw Error('Referral email prerequisites missing');
  const values={'{{client_names}}':row.clientFirstNames||row.bookerName,'{{act_name}}':actName,'{pulse.text__1}':row.referralDiscountCode};
  const render=s=>Object.entries(values).reduce((v,[k,r])=>v.split(k).join(r),String(s||''));const email={subject:render(rule?.subject),text:render(rule?.body)};
  if(!email.subject||!email.text||/\{(?:\{|pulse\.)/.test(email.subject+email.text))throw Error('Referral email template incomplete');
  email.text=email.text.replace(/\n[ \t]*The Supreme Collective[ \t]*\n[ \t]*https:\/\/thesupremecollective\.co\.uk\/?[ \t]*$/i,'').trim();email.text+='\n\nWarmest wishes,\nRhona ✨';return email;
}
