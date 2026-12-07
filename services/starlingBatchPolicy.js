import { parse } from 'csv-parse/sync';
import { createHmac, createHash, createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { isPayeMusician } from './musicianPaymentPlanService.js';

const normalized = text => String(text || '').toLowerCase().replace(/[^a-z]/g, '').replace(/^payee/, '');
const column = text => ({ sortcode: 'sort', accountnumber: 'account', firstname: 'first', lastname: 'last', businessname: 'business', name: 'name', payeename: 'name', paymentreference: 'reference', reference: 'reference', amount: 'amount', amountgbp: 'amount', paymentamount: 'amount' })[normalized(text)];
export function parseStarlingTemplate(csv) {
  if (typeof csv !== 'string' || csv.length > 100000) throw new Error('Upload the blank Starling CSV template (maximum 100 KB).');
  const rows = parse(csv, { bom: true, skip_empty_lines: true, relax_column_count: true });
  const first = rows[0] || [];
  const hasPreamble = first[0] === 'DO NOT ALTER THIS TEMPLATE' && first.slice(1).every(cell => cell === '');
  const headers = rows[hasPreamble ? 1 : 0] || [], columns = headers.map(column);
  if (headers.some(h => h.length > 255 || /^[=+@-]/.test(h))) throw new Error('Use the original unedited Starling template headers.');
  const supported = ['sort,account,first,last,business,reference,amount', 'sort,account,first,last,reference,amount', 'sort,account,name,reference,amount'];
  if (!supported.includes(columns.join(','))) throw new Error('These columns do not match a supported Starling payment template. Download the blank CSV template from Starling Bulk Payments, keeping its headers and order.');
  if (hasPreamble && first.length !== headers.length) throw new Error('The Starling template header has been changed.');
  // Retain the bank's introductory row and headers. Discard any payee rows.
  return { headers, columns, ...(hasPreamble ? { preamble: first } : {}) };
}
export function starlingBankFingerprint(bank, secret) {
  if (!secret || !/^\d{6}$/.test(bank?.sort_code || '') || !/^\d{8}$/.test(bank?.account_number || '') || !String(bank?.account_name || '').trim()) throw new Error('Complete current bank details are required.');
  const details = [bank.sort_code, bank.account_number, bank.account_name.trim().toLowerCase()];
  if (bank.account_type) details.push(bank.account_type);
  return createHmac('sha256', secret).update(JSON.stringify(details)).digest('hex');
}
export function validateStarlingPayee(bank, details) {
  const clean = v => String(v || '').trim();
  if (!['PRIVATE', 'BUSINESS'].includes(details.legalType)) throw new Error('Choose an individual or business bank account.');
  const expectedType = { Personal: 'PRIVATE', Business: 'BUSINESS' }[bank?.account_type];
  if (expectedType && details.legalType !== expectedType) throw new Error('The account type must match the type saved by the musician.');
  const name = details.legalType === 'BUSINESS' ? clean(details.businessName) : [clean(details.firstName), clean(details.lastName)].filter(Boolean).join(' ');
  if (!name || name.length > 255 || /[\r\n]/.test(name) || /^[=+@-]/.test(name) || name.toLowerCase().replace(/\s+/g, ' ') !== clean(bank?.account_name).toLowerCase().replace(/\s+/g, ' ')) throw new Error('The payee name must exactly match the account name saved in the musician profile.');
  if (details.legalType === 'PRIVATE' && (!clean(details.firstName) || !clean(details.lastName))) throw new Error('Enter the account holder’s first and last names.');
  return { legalType: details.legalType, firstName: details.legalType === 'PRIVATE' ? clean(details.firstName) : '', lastName: details.legalType === 'PRIVATE' ? clean(details.lastName) : '', businessName: details.legalType === 'BUSINESS' ? name : '', name };
}
export function starlingInstruction(entry, musician, payee, secret) {
  if (entry.state !== 'due' || !entry.clientPaid || entry.treatment !== 'Contractor' || isPayeMusician(musician) || isPayeMusician(entry)) throw new Error('This fee is not eligible for the Monday contractor run.');
  if (!Number.isSafeInteger(entry.amountPence) || entry.amountPence <= 0 || entry.amountPence > 25000000) throw new Error('Amount is outside Starling’s supported payment range.');
  if (!payee?.verifiedAt || payee.bankFingerprint !== starlingBankFingerprint(musician.bank_account, secret)) throw new Error('Verify this musician’s payee name against the current bank details.');
  const name = validateStarlingPayee(musician.bank_account, payee);
  return { ...name, sort: musician.bank_account.sort_code, account: musician.bank_account.account_number, reference: `TSC ${entry.bookingRef}`.replace(/[^a-zA-Z0-9 -]/g, '').slice(0, 18), amount: (entry.amountPence / 100).toFixed(2) };
}
export function starlingCsv(template, instructions) {
  if (!instructions.length || instructions.length > 250) throw new Error('A Starling file must contain between 1 and 250 payments.');
  const quote = text => `"${String(text ?? '').replaceAll('"', '""')}"`;
  const templateRows = [...(template.preamble ? [template.preamble] : []), template.headers];
  const checked = parseStarlingTemplate(templateRows.map(row => row.map(quote).join(',')).join('\r\n'));
  const rows = instructions.map(item => checked.columns.map(key => {
    if (key === 'business' && !checked.columns.includes('business')) throw new Error('Unsupported name layout.');
    if (item.legalType === 'BUSINESS' && !checked.columns.includes('business') && !checked.columns.includes('name')) throw new Error('This template cannot represent a business payee. Download the current Starling template.');
    return ({ first: item.firstName, last: item.lastName, business: item.businessName })[key] ?? item[key] ?? '';
  }));
  const preamble = checked.preamble ? `${checked.preamble.join(',')}\r\n` : '';
  return preamble + [checked.headers, ...rows].map(row => row.map(quote).join(',')).join('\r\n') + '\r\n';
}
export async function reserveStarlingClaims(claims, entries, batchId) {
  for (const entry of entries) await claims.findOneAndUpdate({ _id: entry.key, status: 'void' }, { $set: { bookingId: entry.bookingId, musicianId: entry.musicianId, batchId, status: 'reserved', createdAt: new Date() } }, { upsert: true });
}
export function assertStarlingSnapshot(item, current, musician, batchId, secret) {
  if (!current || current.state !== 'reserved' || current.batchId !== batchId || !current.clientPaid || current.amountPence !== item.amountPence || item.bankFingerprint !== starlingBankFingerprint(musician?.bank_account, secret) || current.reasons.length) throw new Error('A booking, fee, payment or bank detail changed. Do not upload the old file. Check/void the bank draft and create a fresh batch.');
}
export const legacyPayoutNeedsChecking = job => !job || ['paid', 'pending'].includes(job.payoutStatus) || Boolean(job.latestTransferId || job.payoutPaidAt) || (job.paymentEvents || []).some(e => ['payout_transfer_succeeded', 'payout_marked_paid'].includes(e.type));
const encryptionKey = secret => { if (!secret) throw new Error('Secure batch storage is not configured.'); return createHash('sha256').update(`starling-batch-v1:${secret}`).digest(); };
export function encryptStarlingFile(csv, secret) {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', encryptionKey(secret), iv);
  const data = Buffer.concat([cipher.update(csv, 'utf8'), cipher.final()]);
  return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
}
export function decryptStarlingFile(file, secret) {
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(secret), Buffer.from(file.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(file.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(file.data, 'base64')), decipher.final()]).toString('utf8');
}
