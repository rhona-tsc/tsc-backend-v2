export function whatsAppFailureAdvice(code) {
  switch (String(code || '')) {
    case '63024':
      return 'WhatsApp rejected the recipient. This can mean the number is not registered, or a recipient-side restriction such as pending WhatsApp terms or an outdated app. Verify the saved number and ask the musician to open/update WhatsApp. Do not assume they declined, delete their profile or keep retrying the same request.';
    case '63049':
      return 'Meta chose not to deliver this marketing-template message. This does not mean the number is wrong or the musician declined. Do not immediately resend the same template; use an appropriate email follow-up or wait before retrying.';
    default:
      return 'Check the provider receipt and whether an email reply or corrected request already resolved this offer before retrying. A failed delivery is not a musician declining.';
  }
}
