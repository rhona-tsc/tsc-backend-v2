import crypto from 'node:crypto';

const clean = value => String(value || '').trim();
const plain = value => value?.toObject?.() || value;
const active = member => ['accepted', 'confirmed'].includes(clean(member?.status).toLowerCase()) && !member?.withdrawnAt;
const identity = member => clean(member?.musicianId) || clean(member?.email).toLowerCase();
const slot = member => clean(member?.roleSlotId);
const digest = values => crypto.createHash('sha256').update(JSON.stringify(values)).digest('hex');

// Keep the departing identity after an offer overwrites its role slot. This is
// saved with the allocation, not after a successful call to Google or WhatsApp.
export function retiredBookingMembers(before = [], after = [], known = [], now = new Date()) {
  const retained = new Map(known.map(member => [member.key, plain(member)]));
  for (const raw of before.filter(active)) {
    const member = plain(raw), id = identity(member);
    if (!id || after.some(next => active(next) && identity(next) === id && slot(next) === slot(member))) continue;
    const withdrawn = after.find(next => identity(next) === id && slot(next) === slot(member));
    const withdrawnAt = withdrawn?.withdrawnAt || now;
    const key = digest([id, slot(member), new Date(withdrawnAt).toISOString()]);
    retained.set(key, {key, musicianId: member.musicianId, name: member.name,
      firstName: member.firstName, lastName: member.lastName, email: member.email,
      phone: member.phone, role: member.role || member.instrument, roleSlotId: slot(member),
      status: 'withdrawn', withdrawnAt});
  }
  return [...retained.values()];
}

export function bookingHandoverPlans(board) {
  const current = (board.assignedMusicians || []).filter(active).map(plain);
  const plans = [];
  for (const departed of board.calendarSync?.retiredMembers || []) {
    if ((board.whatsappHandovers || []).some(task => task.outgoing?.key === departed.key && task.state === 'completed')) continue;
    if (!slot(departed) || current.some(member => identity(member) === identity(departed))) continue;
    const replacements = current.filter(member => slot(member) === slot(departed));
    // An open offer, an unfilled slot or an ambiguous multi-place role is not a
    // confirmed handover. Never ask an admin to remove somebody on that basis.
    if (replacements.length !== 1) continue;
    const incoming = replacements[0];
    plans.push({key: digest([String(board._id), departed.key, identity(incoming)]),
      roleSlotId: slot(departed), role: departed.role, outgoing: plain(departed),
      incoming: {musicianId: incoming.musicianId, name: incoming.name, email: incoming.email,
        phone: incoming.phone, role: incoming.role},
      state: 'pending', createdAt: new Date()});
  }
  return plans;
}

export function bookingHandoverEmail(board, handover) {
  const who = member => [member.name || member.firstName || 'Musician', member.phone, member.email].filter(Boolean).join(' — ');
  const origin = clean(process.env.ADMIN_FRONTEND_URL || 'https://admin.thesupremecollective.co.uk').replace(/\/+$/, '');
  return {subject: `WhatsApp handover needed — ${board.bookingRef} — ${handover.role}`,
    text: [`A replacement is confirmed for ${board.actName || board.actTscName || 'this booking'} on ${board.eventDateISO}.`,
      `Booking: ${board.bookingRef}`, `Role: ${handover.role}`,
      '', `1. Add ${who(handover.incoming)} to the booking's WhatsApp group.`,
      '2. Share all available message history. Forward or export any older messages WhatsApp does not include, including the setlist, arrangements and files.',
      `3. Remove ${who(handover.outgoing)} from this booking's group.`,
      '', `Group: ${board.whatsappGroupLink || 'No group link saved yet — check the booking board.'}`,
      `Booking board: ${origin}/booking-board`,
      'After checking all three steps, mark this handover complete on the booking board.',
      '', 'Twilio cannot change membership or read history in existing WhatsApp groups. This alert is an admin task; it does not mean those steps have already happened.',
      '', 'TSC Assistant'].join('\n')};
}
