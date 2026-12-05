import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import router from '../routes/musicianRoute.js';
import Musician from '../models/musicianModel.js';
import { nextBandBalanceUpdate } from '../services/bandPaymentTermsPolicy.js';
import { starlingBankFingerprint, starlingInstruction } from '../services/starlingBatchPolicy.js';

test('musicians save their own password-confirmed bank details and only get a masked response', async t => {
  const id = '599999999999999999999999';
  const secret = 'bank-details-test-only';
  const previous = process.env.JWT_SECRET;
  process.env.JWT_SECRET = secret;
  t.after(() => { if (previous === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = previous; });
  const password = await bcrypt.hash('test-password', 4);
  let bank;
  t.mock.method(Musician, 'findOne', filter => {
    assert.equal(filter._id, id);
    return { select: () => ({ lean: async () => ({ password, bank_account: bank }) }) };
  });
  const write = t.mock.method(Musician, 'updateOne', async (filter, patch) => {
    assert.equal(filter._id, id);
    assert.equal(filter.password, password);
    bank = patch.$set.bank_account;
    return { matchedCount: 1 };
  });
  const app = express(); app.use(express.json()); app.use(router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}/account/bank-details`;
  const headers = role => ({ Authorization: `Bearer ${jwt.sign({ id, role }, secret)}`, 'Content-Type': 'application/json' });
  const data = { musicianId: '699999999999999999999999', accountName: 'Example Music Ltd', accountType: 'Business', sortCode: '00-12-30', accountNumber: '00123456', currentPassword: 'test-password' };
  const save = (role, fields) => fetch(url, { method: 'PUT', headers: headers(role), body: JSON.stringify(fields) });
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await save('agent', data)).status, 403);
  assert.equal((await save('musician', { ...data, currentPassword: 'wrong' })).status, 403);
  assert.equal((await save('musician', { ...data, accountNumber: 123456 })).status, 400);
  assert.equal(write.mock.callCount(), 0);
  const result = await save('musician', data);
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { complete: true, ending: '3456' });
  assert.equal(bank.sort_code, '001230');
  assert.equal(bank.account_number, '00123456');
  const status = await fetch(url, { headers: headers('musician') });
  assert.equal(status.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await status.json(), { complete: true, ending: '3456' });
  const entry = { state: 'due', clientPaid: true, treatment: 'Contractor', amountPence: 15000, bookingRef: 'EXAMPLE' };
  const payee = { legalType: 'BUSINESS', businessName: data.accountName, verifiedAt: new Date(), bankFingerprint: starlingBankFingerprint(bank, secret) };
  assert.equal(starlingInstruction(entry, { bank_account: bank }, payee, secret).businessName, data.accountName);
  assert.notEqual(payee.bankFingerprint, starlingBankFingerprint({ ...bank, account_type: 'Personal' }, secret));
});

test('overdue email uses client and event date, shows the reported payment window and protects the internal note', () => {
  const booking = { bookingRef: 'PRIVATE-REF', agent: 'Entertainment Nation', clientFirstNames: 'Georgia', eventDateISO: '2026-12-10', invoiceDueDateISO: '2026-12-03', paymentExpectation: { source: 'client', from: '2026-12-03', by: '2026-12-04', note: 'Internal source message.' } };
  const notice = nextBandBalanceUpdate(booking, null, new Date('2026-12-05T12:00:00Z'));
  assert.equal(notice.subject, 'Payment update for Georgia’s event on 10 December 2026');
  assert.equal(notice.dueDate, '2026-12-03');
  assert.match(notice.body, /expected to pay on 3 or 4 December 2026/);
  assert.match(notice.body, /That date has passed/);
  assert.match(notice.body, /Monday 14 December 2026/);
  assert.match(notice.body, /after the performance/);
  assert.doesNotMatch(notice.body, /PRIVATE-REF|Internal source message/);
});
