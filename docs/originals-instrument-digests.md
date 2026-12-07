# Weekly instrument recruitment digests

The existing Tuesday 10:00 Europe/London Codex automation invokes `scripts/queueOriginalInstrumentDigests.mjs --week=YYYY-MM-DD` for a preview, then adds `--queue` at the scheduled time. The date must be that Tuesday. There is no new or duplicate cron schedule. Running without --queue never writes emails.

One OriginalProjectEmail kind role_digest is stored per canonical instrument, recipient email hash and Tuesday. `digestProjects` keeps every project/round the recipient is eligible for. The required projectId is a compatibility anchor only. Delivery revalidates each project independently, so a filled or removed anchor does not suppress the other available projects. If none remain the email is cancelled. Sent/queued keys are not reinserted on reruns.

The worker builds fresh branded text and HTML with each project's current title, brief, role, project CTA and production-signed guide player/fallback link. It honours on-books status, exact instrument matching, opt-outs, private/test/deleted profiles, closed applications, capacity, existing participation and role exclusions. Guitar aliases group together but bass does not become guitar. No tokens are created in the local queue script; only the production sender signs listening links.

This replaces per-project sends for the weekly recruitment campaign. Explicit project-owner invitation buttons remain project-specific actions. No immediate recruitment send was requested or performed during this implementation.
