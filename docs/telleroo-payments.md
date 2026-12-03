# Telleroo musician payments

**Retired on 3 December 2026.** TSC selected Starling Monday batches instead.
Telleroo transfer execution now remains disabled regardless of its old environment
flags. See `starling-monday-payments.md`. The notes below describe the superseded
integration and are retained for historical reconciliation only.

The Business API integration pays confirmed contractor allocations five London
calendar days after the event, from 06:00. Client non-payment does not delay it.
Cancelled gigs and Ewan McIntosh's PAYE earnings are excluded. Ewan's monthly
gross-fee and travel tally remains on Finance → Musician payments.

## Account setup

The business owner must complete Telleroo's business-account onboarding, terms,
identity checks and API-access request. Ask for **Business API sandbox access**
for the company's own outgoing payments, rather than Partner API/OAuth.
Official references: <https://www.telleroo.com/api>, <https://docs.telleroo.com/>.

Credentials belong only in the backend's secure environment. Do not commit them,
paste them in chat, or put them in frontend/VITE variables.

| Variable | Purpose |
| --- | --- |
| `TELLEROO_MODE=sandbox` | Default; production submissions are impossible in this mode. |
| `TELLEROO_SANDBOX_API_TOKEN` | Sandbox Business API token. |
| `TELLEROO_SANDBOX_ACCOUNT_ID` | Active sandbox GBP account UUID. |
| `TELLEROO_SANDBOX_TEST_RECIPIENT_ID` | Synthetic sandbox recipient, for the check script only. |
| `MUSICIAN_PAYMENTS_ACTIVATION_DATE` | YYYY-MM-DD; earlier gigs cannot enter automatic payments. |
| `TELLEROO_BANK_FINGERPRINT_SECRET` | Stable random secret for bank-detail fingerprints. JWT_SECRET is a compatibility fallback. Rotating it requires recipient re-verification. |
| `TELLEROO_LIVE_API_TOKEN` | Separate production token, with **Transactions Approved** for unattended payments. |
| `TELLEROO_LIVE_ACCOUNT_ID` | Production GBP account UUID. |
| `TELLEROO_SANDBOX_VERIFIED=true` | Set only after actual sandbox checks pass. |
| `AUTO_DEPUTY_PAYOUTS_ENABLED=false` | Prevents overlapping automatic Stripe payouts. |
| `TELLEROO_PAYMENTS_ENABLED=false` | Leave false during onboarding and tests. |

## Sandbox verification

With sandbox-only values supplied in the shell environment, run:

```
node scripts/checkTellerooSandbox.js
```

This sends £1 of fake sandbox money to a synthetic recipient, replays the same
idempotent instruction, marks it sent and simulates a late failure. It never
connects to MongoDB or reads musician bank data. It refuses production mode.
Keep the successful result as deployment evidence. Unit tests use mocked HTTP;
they do not replace this provider sandbox check.

## Verified recipients and cutover

1. Complete bank details in the musician's profile. In Telleroo, create the
   recipient and resolve the Confirmation of Payee check to a full match.
2. In Finance → Musician payments → Telleroo bank connection, enter that recipient
   UUID and confirm the checks. The server requires an exact bank-name, sort-code
   and account-number match. Masked provider details cannot be auto-verified.
3. Recipient verification is separate for sandbox and production. Bank changes
   invalidate the link. PAYE, test, deleted and merged-away profiles cannot link.
4. Reconcile historical/manual payments and all linked legacy deputy jobs. These
   are held; this release never silently migrates their payment obligations.
5. Fund the Telleroo account from the business Starling account. Funding, account
   opening and live activation are owner actions; no funds are moved by setup.
6. After sandbox verification, production recipient checks and reconciliation,
   set production credentials, `TELLEROO_MODE=live` and explicitly enable payments.
   There is deliberately no live-payment activation button in the browser.

## Execution and reconciliation

The cron runs every 15 minutes. Each new due musician/gig pair gets one durable
`telleroopayments` claim **before** HTTP submission. Its key does not change when
fees are edited. Allocation, cancellation, fee, bank fingerprint and existing
payment evidence are checked again immediately before submission. Insufficient
funds stop new submissions until funding is available.

An accepted request may still be preparing, waiting for funds or approval, held,
or failed. Only an authenticated provider response for the exact account,
recipient, amount, currency and idempotent key can mark it paid. Confirmed payments
are recorded individually on the booking board. Sent transactions are rechecked
for 90 days for late failures; unfinished ones remain under reconciliation.

A timeout or interrupted submission keeps its permanent claim. Reconciliation
searches Telleroo's transaction history for the exact instruction. No second
transfer is submitted automatically if the outcome remains unknown. Changed fees,
failed payments and refunds require reconciliation rather than a new key.
Pending transfers for cancelled or missing bookings are requested to cancel and
then checked against Telleroo; an already sent transfer cannot be recalled by
this integration.

The finance page shows status and transaction IDs without exposing API credentials
or bank numbers. Provider errors never echo bank payloads. Credentials, connection
checks, recipient links and payment activity are restricted to staff.

## Delivery status

The code can be deployed with no Telleroo credentials: connection status then
shows setup requirements and transfers stay off. No real provider sandbox or live
payment should be claimed until the corresponding credentials and checks exist.
