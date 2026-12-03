const ids = new Set(['6a05f1a00358e40a87adb33d']);
const emails = new Set(['ewanneilmcintosh@gmail.com']);
export const isPayeMusician = person => Boolean(person && (
  [person._id, person.musicianId, ...(person.mergedProfileIds || [])].some(id => ids.has(String(id || ''))) ||
  [person.email, ...(person.mergedProfileEmails || [])].some(email => emails.has(String(email || '').trim().toLowerCase()))
));
