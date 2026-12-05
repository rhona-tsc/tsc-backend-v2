import { localISO, musicianPaymentNotice } from './musicianPaymentTerms.js';
import { isEncoreBooking } from './encoreSettlement.js';
import { paymentExpectationSentence } from './bookingPaymentExpectation.js';

const dateLabel = iso => new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/London',
}).format(new Date(`${iso}T12:00:00Z`));

export function musicianPaymentParagraphs(booking, asOf = new Date()) {
  const notice = booking.musicianPaymentNotice || musicianPaymentNotice(booking, asOf);
  const paragraphs = [];
  if (notice.timing.startsWith('Contractor payments are recorded as sent')) {
    paragraphs.push('The band payments for this booking are recorded as sent. Please contact TSC if you are still waiting for yours.');
  } else if (notice.timing.startsWith('Historical booking:')) {
    paragraphs.push('Please refer to the payment terms already agreed for this booking. The new Monday payment schedule does not change earlier agreements.');
  } else {
    paragraphs.push('We pay for completed gigs in our Monday payment run, once the performance funds have reached TSC. If the money arrives later, your fee goes into the next Monday run.');
    if (notice.fundsReceived) {
      paragraphs.push(`We have received the performance funds.${notice.plannedMonday ? ` Your planned payment run is Monday ${dateLabel(notice.plannedMonday)}.` : ''} Payment is sent once TSC approves the bank file.`);
    } else {
      const payer = isEncoreBooking(booking) ? 'the agent' : 'the client or booking agent';
      const expectedRun = notice.expectedFundsDate && notice.plannedMonday
        ? `, but is expected on Monday ${dateLabel(notice.plannedMonday)}` : '';
      const recordedUpdate = paymentExpectationSentence(notice.paymentExpectation, localISO(asOf));
      const expectedReceipt = notice.expectedFundsDate && !recordedUpdate ? ` Payment is expected on ${dateLabel(notice.expectedFundsDate)}.` : '';
      paragraphs.push(`We are still waiting for payment from ${payer}.${expectedReceipt}${recordedUpdate ? ` ${recordedUpdate}` : ''} We will let you know when it arrives. Your payment date remains provisional until then${expectedRun}.`);
    }
    paragraphs.push(notice.agreementStatus === 'agreed'
      ? 'The current band has agreed to this payment arrangement.'
      : 'If we have already agreed different payment terms with you, those stay in place unless you agree to change them. Please contact TSC before the gig if anything is unclear.');
    paragraphs.push('Cancelled gigs are handled separately under the cancellation terms.');
  }
  if (notice.clientExtension) {
    const iso = notice.clientExtension.match(/\d{4}-\d{2}-\d{2}/)?.[0];
    if (iso) paragraphs.push(`The band has agreed that the client can pay by ${dateLabel(iso)}.`);
  }
  return paragraphs;
}
