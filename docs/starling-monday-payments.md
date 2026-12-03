# Monday musician payment batches

Provider decision: Starling, 3 December 2026. Telleroo execution is retired.
TSC-managed deputy jobs must not also release Stripe payouts; unrelated
standalone marketplace jobs retain their existing pipeline.

## Rules

- Prepare the weekly file at 06:00 Europe/London on Monday.
- Include confirmed completed gigs from the previous Monday–Sunday and unpaid
  carry-over gigs once their performance funds have reached TSC.
- Cancelled gigs are excluded from normal fee runs. Cancellation claims remain
  governed separately by the existing musician cancellation agreement.
- Ewan McIntosh is PAYE: no contractor transfer; monthly gross fees and travel
  remain in the payroll tally. Contractor timing proposals exclude him. Client
  payment extensions still require every confirmed band member's approval.
- Encore's client deposits, paid invoice flags and a zero extras balance do not
  establish that TSC received its artist earnings. Record the actual receipt in
  Finance → Musician payments → Record performance funds received by TSC.
- The initial cutover is 30 November 2026, covering the week before the first
  Monday run on 7 December. Earlier gigs require an explicit historical-payment
  review before moving the cutover date backwards.

## Starling setup

The owner enables Bulk Payments in the existing Starling business account.
Download the bank's blank CSV template and save it on the musician payments page.
The server validates its columns and preserves the original header text/order.
Supported name layouts are split individual/business names or a combined payee
name. Sample rows from the template are discarded. No guessed bank template is
used. Actual Starling acceptance still needs checking with that bank template.

Verify each account holder's name and private/business type against the current
musician bank details. Bank-detail changes invalidate verification. Name matching
here does not replace Starling's Confirmation of Payee checks at approval.

`STARLING_BATCH_SECRET` is recommended for stable encrypted batch storage. The
existing JWT secret is a compatibility fallback; rotating it requires old files
to be reconciled and payee verification to be refreshed. Never put this secret or
bank data in frontend environment variables or logs.

## Weekly operation

When setup is ready, the server prepares eligible Monday files automatically.
The owner can also select eligible payments and create a file from 06:00 Monday.
Each file has at most 250 rows. Starling also limits total bulk-payment entries
per calendar month; other bank uploads count towards its limit.

Files are encrypted at rest. The finance API exposes no sort codes, account
numbers or encrypted bank payloads; the authenticated CSV download is the only
bank-file output. Each musician/gig gets a durable reservation before a file is
made available. Concurrent requests cannot reserve the same fee twice. Every
download rechecks allocation, cancellation, bank fingerprint, fee and cash receipt.

Downloading does not send money or mark fees paid. Upload the file to Starling,
review its errors and payee checks, and approve using the banking app. After the
bank confirms success, record the individual payment or confirm that all remaining
payments succeeded using the Starling batch reference. Pending/failed payments
must not be marked paid. Payment records use a stable internal transaction ID and
are idempotent across repeat confirmations.

A file or individual reserved instruction can only be voided after the owner
confirms no payment was sent and any uploaded/scheduled bank instruction is
cancelled. This permits a checked rebuild without silently duplicating payments.
Legacy deputy jobs need a recorded reconciliation reference. A missing, pending
or transferred legacy payout cannot be cleared into a new Starling instruction.

## Terms and musician event sheets

The Payment section is computed from the booking board. It shows the expected
agency receipt date where recorded, cash receipt status, provisional Monday run,
agreement status and any recorded band-approved client payment extension.
It includes no other musician's fee or bank details.

Existing TSC deputy emails described Stripe payments 5–7 days after the gig.
The repository does not establish that every existing musician contract permits
a cash-receipt condition. Existing different agreements are not silently amended.
The new wording is a proposed variation until the affected contractors expressly
agree. Preparing a proposal sends nothing; the staff member reviews recipients
and chooses Email band decision links. Votes are tied to each musician's own
login and preserve the exact proposal and time. Silence is not acceptance, a
refusal blocks adoption, and roster changes require fresh agreement.

Client extensions and musician timing terms are separate proposal types. A client
extension can only be recorded after fresh unanimous agreement from the full band
and staff confirmation that the client accepted the date. This updates the invoice
due date and event-sheet payment section. Preparing a client reply does not send it.

The existing balance-notice switch controls pre-gig agency-arrangement notices,
overdue weekly updates (daily in the final seven pre-gig days), post-gig overdue
updates and receipt confirmations. These notices preserve existing agreed terms.

## Validation

Unit tests cover Monday boundaries/DST, cash receipt versus Encore deposits,
name columns, leading zeros, CSV header preservation, encrypted files, duplicate
reservations and changed/cancelled instructions. An optional real-Mongo workflow
test uses only synthetic data in a new `tsc_stg_test_…` database, asserts that
prefix before cleanup, and never calls a bank or sends email. Run it only with
`STARLING_TEST_MONGO_URI`; it skips otherwise. It checks consent separation,
idempotent payment recording and void/rebuild flows against actual Mongo semantics.

References: <https://www.starlingbank.com/features/bulk-payments/> and
<https://help.starlingbank.com/business/topics/making-a-bulk-payment/what-details-do-i-need-to-provide-in-the-payments-file-to-make-a-bulk-payment/>.
