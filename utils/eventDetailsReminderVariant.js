const clean=value=>String(value||'').trim();
export const hasBookedDJ = (row={}) => {
  if (row.bookingDetails?.djServicesBooked === true || row.djServicesBooked === true || row.bookedDj === true || row.djBooked === true) return true;
  const items=Array.isArray(row.actsSummary)?row.actsSummary:[];
  const extras=[...(Array.isArray(row.extras)?row.extras:[]),...(Array.isArray(row.bookingDetails?.extras)?row.bookingDetails.extras:[]),...items.flatMap(item=>item.selectedExtras||[])];
  return /band[\s_-]*member[\s_-]*dj|pro[\s_-]*dj|\bdj_member\b/i.test([
    row.playlistService,row.bookingDetails?.playlistService,row.performancePlan,row.bookingDetails?.performancePlan,
    ...items.map(item=>item.performancePlan),...extras.flatMap(extra=>[extra.name,extra.key,extra.label]),
  ].map(clean).join(' | '));
};

// Reuse the saved DJ reminder body, while keeping the existing two reminder
// delivery identities, dates and deduplication history.
export function selectEventDetailsReminderRule(row, number, rules=[]) {
  const base=rules.find(rule=>Number(rule.sourceNumber)===Number(number));
  if(!base || !hasBookedDJ(row))return base;
  const dj=rules.find(rule=>Number(rule.sourceNumber)===40);
  if(!dj?.body)throw Error('The saved Advanced DJ Requests reminder template is missing.');
  const today=Number(number)===38;
  let body=String(dj.body);
  if(today)body=body.replace(/due next week on \{pulse\.date3\}/gi,'due today').replace(/by this date too/gi,'by today').replace(/by this date also/gi,'by today also');
  body=body.replaceAll('{pulse.text7}','{{client_first_name}}').replaceAll('{pulse.date3}','{{invoice_due_date}}')
    .replaceAll('{pulse.dropdown}',clean(row.actName||row.actTscName)||'the band').replaceAll('{pulse.link}','{{client_event_sheet_link}}');
  body=body.replace(/(\[Follow This Link to your Event Sheet\]\([^\n]+\))/,'$1\n{{extras_invoice_reminder}}');
  return {...base,templateSourceNumber:40,subject:`Automated Reminder: Advanced DJ Requests, Event Sheet and Playlists Due ${today?'Today':'Soon'}`,body};
}
