import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import pdfParse from 'pdf-parse/lib/pdf-parse.js';
import router, { buildEventSheetPdfBuffer } from '../routes/bookingRoutes.js';
import Booking from '../models/bookingModel.js';
import BookingBoardItem from '../models/bookingBoardItem.js';
import { clientBookingResponse, clientEventSheetFields } from '../utils/clientBookingPrivacy.js';
import { musicianPaymentNotice } from '../utils/musicianPaymentTerms.js';
import { musicianPaymentParagraphs } from '../utils/musicianPaymentCopy.js';

const fixture = {
  _id: '699999999999999999999991', bookingId: 'PAYMENT-PRIVACY',
  clientName: 'Example Client', eventDateISO: '2026-12-10', agent: 'Encore',
  invoiceDueDateISO: '2026-12-15', eventSheet: { answers: {}, complete: {},
    bandSheetToken: 'private-token', bandPdfUrl: 'https://example.test/api/booking/band-sheet/private-token' },
  bandSheetTokens: ['old-private-token'],
};
fixture.musicianPaymentNotice = musicianPaymentNotice(fixture, new Date('2026-12-04T12:00:00Z'));

test('client PDFs exclude every musician payment detail, even when supplied by the caller', async () => {
  const source = { ...fixture, musicianPaymentNotice: { ...fixture.musicianPaymentNotice,
    terms: 'PRIVATE_PAYMENT_CANARY', clientExtension: 'PRIVATE_EXTENSION_CANARY' } };
  for (const options of [undefined, { audience: 'client' }, { audience: 'anything-else' }]) {
    const pdf = await buildEventSheetPdfBuffer(source, null, options);
    const { text } = await pdfParse(pdf);
    assert.doesNotMatch(text, /Your payment|PRIVATE_PAYMENT|PRIVATE_EXTENSION|Monday payment|waiting for payment from Encore|band has agreed that the client/);
    assert.match(text, /Event overview/i);
  }
});

test('musician PDFs retain the friendly booking-specific payment note', async () => {
  const { text } = await pdfParse(await buildEventSheetPdfBuffer(fixture, null, { audience: 'musician' }));
  assert.match(text, /Your payment/);
  assert.match(text, /still waiting for payment from the agent/);
  assert.match(text, /15 December 2026/);
  assert.match(text, /different payment terms with you/);
  assert.match(text, /expected on Monday 21 December 2026/);
  assert.doesNotMatch(text, /Encore|PAYE|payroll|Performance funds|Agreement status|Payment arrangement/);
});

test('expected musician dates use the Monday after receipt without promising a date when none is recorded', () => {
  for (const [receipt, monday] of [['2026-12-14', '21 December 2026'], ['2026-12-20', '21 December 2026'], ['2026-12-31', '4 January 2027']]) {
    const row = { ...fixture, musicianPaymentNotice: undefined, invoiceDueDateISO: receipt };
    const text = musicianPaymentParagraphs(row, new Date('2026-12-04T12:00:00Z')).join(' ');
    assert.match(text, new RegExp(`expected on Monday ${monday}`));
  }
  const unknown = musicianPaymentParagraphs({ ...fixture, musicianPaymentNotice: undefined, invoiceDueDateISO: '' }, new Date('2026-12-04T12:00:00Z')).join(' ');
  assert.doesNotMatch(unknown, /Payment is expected on|expected on Monday/);
});

test('client JSON cannot disclose band tokens, band links or private payment notes', () => {
  const source = { booking: fixture, eventSheetPdfUrl: fixture.eventSheet.bandPdfUrl,
    eventSheetUrl: 'https://example.test/sheet/private-token',
    contractUrl: 'https://example.test/client-contract.pdf',
    submitted: true };
  const result = clientBookingResponse(source);
  assert.equal(result.booking.eventSheet.bandSheetToken, undefined);
  assert.equal(result.booking.bandSheetTokens, undefined);
  assert.equal(result.booking.musicianPaymentNotice, undefined);
  assert.equal(result.eventSheetUrl, undefined);
  assert.equal(result.eventSheetPdfUrl, undefined);
  assert.equal(result.contractUrl, source.contractUrl);
  assert.deepEqual(result.booking.eventSheet.answers, {});
  assert.equal(source.booking.eventSheet.bandSheetToken, 'private-token', 'does not mutate stored source');
});

test('client autosave cannot supply a private band token or change its link', () => {
  assert.deepEqual(clientEventSheetFields({ answers: { song: 'Example' }, complete: { songs: true },
    submitted: true, bandSheetToken: 'chosen-by-client', bandPdfUrl: 'fake',
    'bandSheetToken.value': 'fake', updatedAt: 'fake' }),
  { answers: { song: 'Example' }, complete: { songs: true }, submitted: true });
});

test('paid and historical notes do not promise another payment; extensions use readable dates', () => {
  const paid = { ...fixture, musicianPaymentNotice: { ...fixture.musicianPaymentNotice,
    timing: 'Contractor payments are recorded as sent for this booking. PAYE payroll remains separate.' } };
  assert.match(musicianPaymentParagraphs(paid).join(' '), /recorded as sent/);
  assert.doesNotMatch(musicianPaymentParagraphs(paid).join(' '), /next Monday run/);
  const extended = { ...fixture, musicianPaymentNotice: { ...fixture.musicianPaymentNotice,
    clientExtension: 'The band-approved client payment date recorded for this booking is 2026-12-16.' } };
  assert.match(musicianPaymentParagraphs(extended).join(' '), /band has agreed that the client can pay by 16 December 2026/);
});

test('public PDF route stays client-safe while the private token route includes payment information', async t => {
  t.mock.method(Booking, 'findOne', () => ({ select() { return this; }, lean: async () => fixture,
    then(resolve, reject) { return Promise.resolve(fixture).then(resolve, reject); } }));
  t.mock.method(BookingBoardItem, 'findOne', () => ({ lean: async () => null }));
  const app = express(); app.use(express.json()); app.use(router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const client = await fetch(`${base}/PAYMENT-PRIVACY/event-sheet/pdf?audience=musician`);
  assert.equal(client.status, 200);
  assert.doesNotMatch((await pdfParse(Buffer.from(await client.arrayBuffer()))).text, /Your payment|waiting for payment from Encore/);
  const band = await fetch(`${base}/band-sheet/private-token`);
  assert.equal(band.status, 200);
  assert.match((await pdfParse(Buffer.from(await band.arrayBuffer()))).text, /Your payment/);
  const json = await (await fetch(`${base}/by-ref/PAYMENT-PRIVACY`)).json();
  assert.equal(json.musicianPaymentNotice, undefined);
  assert.equal(json.eventSheet.bandSheetToken, undefined);
  assert.equal(json.bandSheetTokens, undefined);
  let saved;
  t.mock.method(Booking, 'findOneAndUpdate', (_filter, patch) => {
    saved = patch;
    return { lean: async () => fixture };
  });
  const save = await fetch(`${base}/update-event-sheet`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bookingId: fixture.bookingId,
      eventSheet: { answers: { song: 'Saved song' }, complete: {}, bandSheetToken: 'client-chosen-token', bandPdfUrl: 'client-chosen-link' } }) });
  assert.equal(save.status, 200);
  assert.deepEqual(saved.$set['eventSheet.answers'], { song: 'Saved song' });
  assert.equal(saved.$set['eventSheet.bandSheetToken'], undefined);
  assert.equal(saved.$set['eventSheet.bandPdfUrl'], undefined);
  assert.equal(saved.$addToSet, undefined);
});
