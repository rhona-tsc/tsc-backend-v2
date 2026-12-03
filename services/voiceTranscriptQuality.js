// A short/silent recording can cause a speech model to repeat its vocabulary hint.
// Keep the private audio, but never turn that hint into a customer fact.
export function isVoicePromptEcho(value) {
  return typeof value === 'string' && /UK event enquiries,? band names,? venue names,? postcodes,? email addresses and phone numbers|Preserve literal spelling;? do not invent speech|UK venue names,? band names,? full postcodes/i.test(value);
}
export function usableVoiceTranscript(answer) {
  const text = typeof answer?.transcript === 'string' ? answer.transcript.trim() : '';
  return answer?.transcriptRejected || isVoicePromptEcho(text) ? '' : text;
}
export function voiceSpellingNeedsReview(value) {
  // Do not transliterate or guess a person's name. Flag an unexpected script in
  // this English-language call flow so the team checks the original audio.
  return /[\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Han}\p{Script=Arabic}]/u.test(value || '');
}
