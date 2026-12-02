// A saved rule supplied by the automation board is authoritative. Distinctive
// copy makes the tests fail if the sender silently uses a generated alternative.
export const savedDetailsRules = [37,38].map(sourceNumber=>({
  sourceNumber,enabled:true,subject:'{{event_details_reminder_subject}}',
  body:`Hi {{client_first_name}},\n\nI hope you are doing well.\n\n${sourceNumber===37?'Just a gentle reminder that your completed event sheet and playlists are due on {{invoice_due_date}}.':'Your completed event sheet and playlists are due today.'}\n\n[Follow This Link to your Event Sheet]({{client_event_sheet_link}})\n\n{{extras_invoice_reminder}}\n\n{{event_details_completion_reminder}}\n\nWarmest wishes,\nRhona ✨`,
}));
