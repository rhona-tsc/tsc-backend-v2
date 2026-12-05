import { DateTime } from 'luxon';

export const readablePaymentDate = value => new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/London',
}).format(new Date(`${value}T12:00:00Z`));

export function readPaymentExpectation(value) {
  if (!value || !['client', 'agent'].includes(value.source)) return null;
  const validDate = date => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && DateTime.fromISO(date).toISODate() === date;
  if (!validDate(value.by) || (value.from && (!validDate(value.from) || value.from > value.by))) return null;
  return { source: value.source, from: value.from || '', by: value.by, note: String(value.note || '').trim().slice(0, 1200) };
}

export function paymentExpectationSentence(value, today) {
  const expectation = readPaymentExpectation(value);
  if (!expectation) return '';
  const { source, from, by } = expectation;
  let when = `by ${readablePaymentDate(by)}`;
  if (from && from !== by) {
    when = from.slice(0, 7) === by.slice(0, 7) && Number(by.slice(-2)) - Number(from.slice(-2)) === 1
      ? `on ${Number(from.slice(-2))} or ${readablePaymentDate(by)}`
      : `between ${readablePaymentDate(from)} and ${readablePaymentDate(by)}`;
  } else if (from === by) {
    when = `on ${readablePaymentDate(by)}`;
  }
  return `The ${source} said they expected to pay ${when}.${by < today ? ' That date has passed and we’re still waiting for the money to reach us.' : ''}`;
}
