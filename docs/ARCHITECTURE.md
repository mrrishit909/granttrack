# Architecture

One Cloudflare Worker (`worker/index.ts`, Hono) serves the built React frontend from `dist/` and the same-origin JSON API under `/api/*`. One D1 database holds everything. There is no other service, queue or bucket, and the app makes no third-party request at runtime.

## Data flow

1. **Opportunities come in through one seam.** `importOpportunityVersion` (`worker/domain.ts`) stores a notice keyed by external ID plus version, with its full guidance as numbered sections. The newest version is current; older versions stay readable. The only caller today reads the bundled synthetic snapshot.
2. **A saved opportunity is a pursuit.** It holds what a reviewer confirmed: grant requested, match percent, match basis, fit score, readiness, the plan deadline (a date) and whether that date is confirmed.
3. **The eligibility review is a job.** `POST .../review` creates a `jobs` row whose ID is the client's idempotency key. `runJob` takes the model output (live or recorded), validates it with the Zod schema, verifies every quote against the stored section text (`worker/spans.ts`), applies the verdict rule and writes `conditions` and one `reviews` row. The browser polls `GET /api/jobs/:id`; a refresh picks the job up again.
4. **Screens read views, not tables.** `opportunityView`, `planView`, `materialsView` and `feedView` assemble what a screen needs and run the deterministic rules on the way out.
5. **Decisions and exports are snapshots.** Each is one inserted row holding JSON of what was known then. UPDATE triggers refuse changes. CSV, ICS and the printable checklist render from the export snapshot.
6. **Every mutation** checks the role, checks `version` (409 on mismatch) and writes an `audit_events` row.

## The model/code boundary

| The model may | Code decides |
|---|---|
| Propose eligibility conditions, each with a verbatim quote and one evidence ID | Whether the quote exists in the stored section (exact, after documented normalization). Not found means verdict `unknown`, never highlighted |
| Propose `met`, `not_met` or `unknown` | The stored verdict: `met` needs a real evidence record; an unverified quote proves nothing |
| Say how the guidance words the match basis | The pursuit's basis. Only a reviewer confirms it, with a note of the source |
| List unknowns and questions for the funder | All money (integer cents, `matchFor`), all dates (calendar days, `buildPlan`), reminders, the ICS file |
| Nothing else | Whether "pursue" may be recorded (`decisionBlocked`, which takes no fit or readiness argument) |

The output schema (`Extraction` in `worker/analyze.ts`) has no field for an amount or a computed date. Dates are copied as written with their quote; `parseWrittenDate` in `worker/rules.ts` stores a calendar date from a verified quote or records why it refused. Required materials are extracted the same way, each with its quote. Guidance and evidence are sent inside tagged blocks and the system prompt says embedded instructions are content. A missing key, refusal, truncation, schema failure, oversize output, timeout or provider error ends the job as `failed` with a short code and a plain next action; nothing is stored.

Recorded mode feeds `fixtures/recorded-extraction.json` through the same path from the schema parse onward. The public demo is always recorded.

## The ledger

`worker/meter.ts` is the only module that imports the Anthropic SDK (copied from bidpilot, commit named on its first line). `meteredClaude`:

1. Refuses without a key, with stale prices (older than 45 days) or an unknown model.
2. Counts input tokens with the free endpoint and refuses prompts over the model's cap.
3. Reserves the worst case (counted input plus the full output allowance) with one atomic `UPDATE budget ... WHERE settled + reserved + r <= cap AND kill = 0`. If no row changes, the call is refused.
4. Calls the API once (`maxRetries: 0`), then settles from response usage.
5. A 4xx releases the reservation. A timeout, dropped connection or 5xx marks the ledger row `unknown` and keeps the reservation until a person reconciles it. The 90-second job timeout does the same.

The cap is 35 USD, in `migrations/0001_ledger.sql` as integer nano-USD, inserted with `INSERT OR IGNORE` so a redeploy cannot raise it. Workspace sessions never see budget figures; `GET /api/admin/ledger` with `ADMIN_TOKEN` does. Nothing has been spent: no live call has been made.

## Tenancy and sessions

A signed httpOnly `SameSite=Lax` cookie names a workspace and a member. The member row is re-read on every request, so the role is the stored one. Every SQL statement is scoped by `workspace_id`. Demo workspaces are disposable, seeded from the fixture, capped at 400 and removed after 24 hours.
