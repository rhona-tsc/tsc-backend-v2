import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTellerooClient, validTellerooId } from '../services/tellerooClient.js';
import { verifiedTransaction } from '../services/tellerooPaymentPolicy.js';

// This script cannot target production or load real musicians from MongoDB.
// Supply Telleroo's sandbox account and synthetic test recipient via environment.
if (process.env.TELLEROO_MODE !== 'sandbox') throw new Error('Set TELLEROO_MODE=sandbox. Production is forbidden for this check.');
const accountId = process.env.TELLEROO_SANDBOX_ACCOUNT_ID;
const recipientId = process.env.TELLEROO_SANDBOX_TEST_RECIPIENT_ID;
if (!validTellerooId(accountId) || !validTellerooId(recipientId)) throw new Error('Sandbox account and synthetic recipient IDs are required.');
const client = createTellerooClient({ mode: 'sandbox', token: process.env.TELLEROO_SANDBOX_API_TOKEN });
const account = (await client.accounts()).find(a => a.id === accountId && a.currency_code === 'GBP' && a.status === 'active');
assert.ok(account, 'Configured sandbox GBP account must be active');
const instruction = { account_id: accountId, recipient_id: recipientId, amount: 100, currency_code: 'GBP', reference: 'TSC SANDBOX TEST', tag: 'sandbox-check', reconciliation: 'synthetic-sandbox-check', idempotent_key: `tsc-sandbox-${randomUUID()}` };
const first = await client.transfer(instruction);
assert.ok(verifiedTransaction(first, instruction), 'Created transaction must match the instruction');
const replay = await client.transfer(instruction);
assert.equal(replay.id, first.id, 'Replay must return the same transaction');
await client.sandboxStatus(first.id, 'sent');
assert.equal((await client.transaction(first.id)).status, 'Payment Sent');
await client.sandboxStatus(first.id, 'failed');
assert.equal((await client.transaction(first.id)).status, 'Failed');
console.log(JSON.stringify({ mode: 'sandbox', checkedAt: new Date().toISOString(), transactionId: first.id, duplicateProtection: 'passed', paymentSentStatus: 'passed', lateFailureStatus: 'passed', realPayments: 0 }));
