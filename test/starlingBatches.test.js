import test from 'node:test';
import assert from 'node:assert/strict';
import { parseStarlingTemplate, starlingBankFingerprint, validateStarlingPayee, starlingInstruction, starlingCsv, encryptStarlingFile, decryptStarlingFile, reserveStarlingClaims, assertStarlingSnapshot } from '../services/starlingBatchPolicy.js';
import { mondayAfterGig, musicianPaymentNotice, performanceFundsReceived, MONDAY_PAYMENT_TERMS_VERSION } from '../utils/musicianPaymentTerms.js';
import { paymentTermsDecision, paymentTermsClientDraft, nextBandBalanceUpdate, bandNoticeForRecipient } from '../services/bandPaymentTermsPolicy.js';
const bank = { sort_code: '001234', account_number: '01234567', account_name: 'Test Player' }, musician = { _id: 'musician', bank_account: bank };
const payee = { ...validateStarlingPayee(bank, { legalType: 'PRIVATE', firstName: 'Test', lastName: 'Player' }), verifiedAt: new Date(), bankFingerprint: starlingBankFingerprint(bank, 'secret') };
const entry = { key: 'board:musician', bookingId: 'board', musicianId: 'musician', bookingRef: 'TEST-1', treatment: 'Contractor', state: 'due', clientPaid: true, amountPence: 22500, reasons: [] };
const headers = 'Payee Sort Code,Payee Account Number,Payee First Name,Payee Last Name,Payee Business Name,Payment Reference,Amount';
test('weekly runs use the following Monday for every gig day, including Monday itself', () => {
  for (const date of ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']) assert.equal(mondayAfterGig(date), '2026-12-07');
});
test('Encore deposits, invoice flags and zero extras balances never stand in for funds received by TSC', () => {
  const row = { agent: 'Encore', balancePaid: true, balanceStatus: 'paid', totals: { remainingAmount: 0, balancePaid: true }, payments: { invoicePaid: true, balancePaymentReceived: true, extrasInvoicePaid: true, depositChargedAmount: 100 } };
  assert.equal(performanceFundsReceived(row), false);
  assert.equal(performanceFundsReceived({ ...row, payments: { ...row.payments, performanceFundsReceived: 'true' } }), false);
  assert.equal(performanceFundsReceived({ ...row, payments: { ...row.payments, performanceFundsReceived: true } }), true);
  const notice = musicianPaymentNotice({ ...row, eventDateISO: '2026-12-05', invoiceDueDateISO: '2026-12-10' }, '2026-12-07');
  assert.equal(notice.plannedMonday, '2026-12-14'); assert.equal(notice.fundsReceived, false);
});
test('funds received later carry the gig into the next Monday run without a five-day wait', () => {
  const notice = musicianPaymentNotice({ agent: 'Encore', eventDateISO: '2026-12-05', payments: { performanceFundsReceived: true, performanceFundsReceivedAt: new Date('2026-12-09T12:00Z') } }, '2026-12-10');
  assert.equal(notice.plannedMonday, '2026-12-14');
});
test('the original Starling headers and leading zeros survive CSV export; existing payee rows are discarded', () => {
  const template = parseStarlingTemplate(`${headers}\n999999,99999999,Ignore,Me,,SAMPLE,1.00`);
  const csv = starlingCsv(template, [starlingInstruction(entry, musician, payee, 'secret')]);
  assert.match(csv, /"001234","01234567","Test","Player","","TSC TEST-1","225.00"/);
  assert.ok(!csv.includes('99999999')); assert.equal(csv.split('\r\n')[0], headers.split(',').map(h => `"${h}"`).join(','));
  assert.throws(() => parseStarlingTemplate('Name,Amount,Sort Code,Account Number'), /template/);
});
test('the downloaded Starling template keeps its instruction row and actual column headings', () => {
  const preamble = 'DO NOT ALTER THIS TEMPLATE,,,,,,';
  const actualHeaders = 'Sort Code,Account Number,First Name,Last Name,Business Name,Reference,Amount (GBP)';
  const template = parseStarlingTemplate(`${preamble}\r\n${actualHeaders}`);
  assert.deepEqual(template.headers, actualHeaders.split(','));
  const csv = starlingCsv(template, [starlingInstruction(entry, musician, payee, 'secret')]);
  assert.equal(csv.split('\r\n')[0], preamble);
  assert.equal(csv.split('\r\n')[1], template.headers.map(value => `"${value}"`).join(','));
  assert.deepEqual(parseStarlingTemplate(csv), template);
  assert.throws(() => parseStarlingTemplate(`DO NOT ALTER THIS TEMPLATE,,\r\n${actualHeaders}`), /header/);
});
test('business and individual names use the correct mutually exclusive columns', () => {
  const businessBank = { ...bank, account_name: 'Player Music Ltd' };
  const businessPayee = { ...validateStarlingPayee(businessBank, { legalType: 'BUSINESS', businessName: 'Player Music Ltd' }), verifiedAt: new Date(), bankFingerprint: starlingBankFingerprint(businessBank, 'secret') };
  const csv = starlingCsv(parseStarlingTemplate(headers), [starlingInstruction(entry, { ...musician, bank_account: businessBank }, businessPayee, 'secret')]);
  assert.match(csv, /"","","Player Music Ltd"/);
  assert.throws(() => validateStarlingPayee(bank, { legalType: 'PRIVATE', firstName: 'Wrong', lastName: 'Name' }), /match/);
});
test('unpaid funds, PAYE, invalid amounts and changed bank details cannot produce an instruction', () => {
  for (const update of [{ state: 'awaiting_funds' }, { clientPaid: false }, { treatment: 'PAYE' }, { amountPence: 0 }, { amountPence: 25000001 }, { amountPence: 1.1 }]) assert.throws(() => starlingInstruction({ ...entry, ...update }, musician, payee, 'secret'));
  assert.throws(() => starlingInstruction(entry, { ...musician, email: 'ewanneilmcintosh@gmail.com' }, payee, 'secret'));
  assert.throws(() => starlingInstruction(entry, { ...musician, bank_account: { ...bank, account_number: '87654321' } }, payee, 'secret'));
});
test('bank-file snapshots are encrypted and authenticated at rest', () => {
  const csv = starlingCsv(parseStarlingTemplate(headers), [starlingInstruction(entry, musician, payee, 'secret')]);
  const file = encryptStarlingFile(csv, 'secret'); assert.ok(!JSON.stringify(file).includes(bank.account_number)); assert.equal(decryptStarlingFile(file, 'secret'), csv);
  assert.throws(() => decryptStarlingFile(file, 'wrong-secret'));
});
test('parallel batch requests cannot reserve the same musician/gig twice', async () => {
  const docs = new Map(); const claims = { findOneAndUpdate: async (query, update) => { if (docs.has(query._id) && docs.get(query._id).status !== 'void') { const error = new Error('duplicate'); error.code = 11000; throw error; } docs.set(query._id, update.$set); } };
  const result = await Promise.allSettled([reserveStarlingClaims(claims, [entry], 'first'), reserveStarlingClaims(claims, [entry], 'second')]);
  assert.equal(result.filter(r => r.status === 'fulfilled').length, 1); assert.equal(docs.size, 1); assert.equal(docs.get(entry.key).status, 'reserved');
});
test('a cancelled, changed, already paid or unfunded booking invalidates a downloaded snapshot', () => {
  const item = { ...entry, bankFingerprint: payee.bankFingerprint }, current = { ...entry, state: 'reserved', batchId: 'batch' };
  assert.doesNotThrow(() => assertStarlingSnapshot(item, current, musician, 'batch', 'secret'));
  for (const changed of [{ state: 'cancelled' }, { state: 'already_paid' }, { clientPaid: false }, { amountPence: 1 }, { batchId: 'other' }, { reasons: ['Allocation changed'] }]) assert.throws(() => assertStarlingSnapshot(item, { ...current, ...changed }, musician, 'batch', 'secret'));
});
test('agreed musician terms stay distinct from client extensions and PAYE members do not receive contractor timing terms', () => {
  const row = { bandSize: 2, eventDateISO: '2026-12-05', invoiceDueDateISO: '2026-12-01', payments: { balancePaymentReceived: true }, assignedMusicians: [{ musicianId: 'a', status: 'confirmed' }, { musicianId: '6a05f1a00358e40a87adb33d', status: 'confirmed' }] };
  const proposal = { _id: 'proposal', kind: 'musician_payment_terms', active: true, eventDate: row.eventDateISO, originalDueDate: row.invoiceDueDateISO, participantIds: ['a'], votes: { a: { decision: 'accept' } } };
  const decision = paymentTermsDecision(proposal, row); assert.equal(decision.state, 'unanimous'); assert.equal(paymentTermsClientDraft(proposal, decision), '');
  assert.equal(musicianPaymentNotice(row).agreementStatus, 'agreement_required');
  const agreed = { ...row, musicianPaymentAgreement: { version: MONDAY_PAYMENT_TERMS_VERSION, eventDate: row.eventDateISO, participantIds: ['a'] } };
  assert.equal(musicianPaymentNotice(agreed).agreementStatus, 'agreed');
  assert.equal(musicianPaymentNotice({ ...agreed, assignedMusicians: [{ musicianId: 'b', status: 'confirmed' }] }).agreementStatus, 'agreement_required');
});
test('agency settlement is explained before the gig and overdue updates continue after the gig', () => {
  const row = { bookingRef: 'EXAMPLE', agent: 'Encore', eventDateISO: '2026-12-05', invoiceDueDateISO: '2026-12-10' };
  assert.equal(nextBandBalanceUpdate(row, null, '2026-12-03').kind, 'arrangement');
  assert.equal(nextBandBalanceUpdate(row, null, '2026-12-11').kind, 'overdue');
});

test('PAYE notices explain band cash status without applying contractor timing to Ewan',()=>{const row={bookingRef:'TEST',agent:'Encore',eventDateISO:'2026-12-05',invoiceDueDateISO:'2026-12-10'};const message=bandNoticeForRecipient(nextBandBalanceUpdate(row,null,'2026-12-03'),{musicianId:'6a05f1a00358e40a87adb33d'});assert.match(message.body,/does not apply to you/);assert.doesNotMatch(message.body,/Your agreed performance fee/);});
test('an audited correction can remove a mistaken funds-received status',()=>{assert.equal(performanceFundsReceived({payments:{invoicePaid:true,performanceFundsReceived:false,performanceFundsReceiptReference:'Correction after checking bank'}}),false);});

test('historical or already settled bookings do not promise a second Monday payment',()=>{
 const historical=musicianPaymentNotice({eventDateISO:'2026-10-29',payments:{invoicePaid:true}},'2026-12-03');assert.match(historical.timing,/Historical booking/);assert.doesNotMatch(historical.timing,/Planned Monday payment/);
 const paid=musicianPaymentNotice({eventDateISO:'2026-12-05',assignedMusicians:[{musicianId:'a',status:'confirmed',fee:200}],payments:{bandPayments:[{musicianId:'a',amount:200,status:'paid'}]}},'2026-12-07');assert.match(paid.timing,/recorded as sent/);
});
