import { DateTime } from 'luxon';

const ROOTS = { sandbox: 'https://sandbox.telleroo.com', live: 'https://api.telleroo.com' };
const uuid = value => /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(String(value || ''));
export const validTellerooId = uuid;

export function tellerooConfig(env = process.env) {
  const mode = env.TELLEROO_MODE || 'sandbox';
  const validMode = Object.hasOwn(ROOTS, mode);
  const prefix = mode === 'live' ? 'TELLEROO_LIVE' : 'TELLEROO_SANDBOX';
  const token = String(env[`${prefix}_API_TOKEN`] || '').trim();
  const accountId = String(env[`${prefix}_ACCOUNT_ID`] || '').trim();
  const fingerprintSecret = env.TELLEROO_BANK_FINGERPRINT_SECRET || env.JWT_SECRET || '';
  const activationDate = String(env.MUSICIAN_PAYMENTS_ACTIVATION_DATE || '');
  const issues = [];
  issues.push('TSC uses Starling Monday batches; Telleroo execution is retired');
  if (!validMode) issues.push('TELLEROO_MODE must be sandbox or live');
  if (!token) issues.push(`${prefix}_API_TOKEN is missing`);
  if (!uuid(accountId)) issues.push(`${prefix}_ACCOUNT_ID is missing or invalid`);
  if (!fingerprintSecret) issues.push('A bank fingerprint secret is required');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(activationDate) || !DateTime.fromISO(activationDate).isValid) issues.push('Set a valid musician-payment activation date');
  if (mode === 'live' && env.TELLEROO_SANDBOX_VERIFIED !== 'true') issues.push('Complete Telleroo sandbox payment, duplicate and failure checks before live activation');
  if (String(env.AUTO_DEPUTY_PAYOUTS_ENABLED).toLowerCase() === 'true') issues.push('Disable the legacy Stripe deputy payout runner before enabling Telleroo');
  return { mode, token, accountId, fingerprintSecret, activationDate, configured: issues.length === 0,
    enabled: mode === 'live' && env.TELLEROO_PAYMENTS_ENABLED === 'true' && issues.length === 0,
    issues };
}

// Business API: Authorization token (without Bearer), form-encoded POSTs.
// The origin is fixed here; configuration cannot redirect bank credentials.
export function createTellerooClient({ mode, token, fetchImpl = fetch }) {
  if (!ROOTS[mode] || !token) throw new Error('Telleroo credentials are not configured.');
  const request = async (path, fields) => {
    let response, body;
    try {
      response = await fetchImpl(`${ROOTS[mode]}${path}`, {
        method: fields ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(15000),
        headers: { Authorization: token, Accept: 'application/json', ...(fields ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
        ...(fields ? { body: new URLSearchParams(fields) } : {}),
      });
      const raw = await response.text();
      if (raw.length > 1_000_000) throw new Error('oversized');
      body = JSON.parse(raw);
    } catch { throw new Error('Telleroo response was not confirmed. Check the payment record before retrying.'); }
    // Telleroo returns the original transaction with 409 for an idempotent replay.
    if (!response.ok && !(response.status === 409 && fields?.idempotent_key && body.transaction?.idempotent_key === fields.idempotent_key)) {
      throw new Error(`Telleroo request was not confirmed (HTTP ${response.status}).`);
    }
    return body;
  };
  const idPath = (type, id) => { if (!uuid(id)) throw new Error('Invalid Telleroo identifier.'); return `/${type}/${id}`; };
  return {
    accounts: async () => (await request('/accounts')).accounts || [],
    recipient: async id => (await request(idPath('recipients', id))).recipient,
    transaction: async id => (await request(idPath('transactions', id))).transaction,
    transactions: async fields => {
      if (!uuid(fields.account_id)) throw new Error('Invalid Telleroo account.');
      return (await request(`/transactions?${new URLSearchParams(fields)}`)).transactions || [];
    },
    sandboxStatus: async (id, status) => {
      if (mode !== 'sandbox' || !uuid(id) || !['sent', 'failed'].includes(status)) throw new Error('Sandbox status changes are only available in sandbox.');
      return (await request(status === 'sent' ? '/transaction_send' : '/transaction_fail', { id })).transaction;
    },
    cancelTransfer: async id => {
      let response;
      try { response = await fetchImpl(`${ROOTS[mode]}${idPath('bank_transfers', id)}`, { method: 'DELETE', redirect: 'error', signal: AbortSignal.timeout(15000), headers: { Authorization: token } }); }
      catch { throw new Error('Telleroo cancellation needs checking.'); }
      if (!response.ok) throw new Error('Telleroo cancellation needs checking.');
    },
    transfer: async fields => {
      if (!uuid(fields.account_id) || !uuid(fields.recipient_id) || !Number.isSafeInteger(fields.amount) || fields.amount <= 0 || fields.currency_code !== 'GBP' || !fields.idempotent_key) throw new Error('Invalid payment instruction.');
      return (await request('/bank_transfers', fields)).transaction;
    },
  };
}
