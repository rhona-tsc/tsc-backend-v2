// Every reminder belongs to the same offer as the original WhatsApp message.
// Match an exact provider reference and sender; never guess the latest gig.
export async function findBookingReplyBySid(Messages, { repliedSid, phone }) {
  if (!repliedSid || !phone) return null;
  return await Messages.findOne({
    phone,
    'meta.kind': 'booking',
    $or: [
      { messageSid: repliedSid },
      { bookingReminderSid: repliedSid },
      { bookingReminderSids: repliedSid },
    ],
  });
}
