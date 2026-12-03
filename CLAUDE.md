# GrantTrack: working notes for Claude Code

Commission and plan: `~/Projects/five-builds-studio/FIVE-BUILDS.md` (section 4) and `PLAN.md`. Design: `design/granttrack/brief.md`, `prototype.html`, `design/REVIEW.md` items 1 and 4. API contract: `docs/API.md`.

## Domain invariants (tests enforce these; do not weaken them)

- An eligibility conflict blocks "pursue" whatever the fit score. `decisionBlocked` in `worker/rules.ts` takes no fit or readiness argument. Eligibility, strategic fit and staff readiness are stored and shown as three separate things.
- Only code verifies a quote (`verifyQuote` in `worker/spans.ts`, against stored guidance sections; exactly one occurrence must be pinned down). An unverified quote gets verdict `unknown` and is never highlighted. "Met" needs an evidence record that exists. "Not met" needs an evidence record or a profile field with a value; a silent profile is `unknown` with a question for the funder.
- The model copies dates as written with their quote; `parseWrittenDate` turns a verified one into a calendar date or refuses. A time is kept only as the funder's words. A numeric date is stored only when one reading is possible or the notice states its format. A superseded date is never the current deadline (`applicationDeadline` in `worker/analyze.ts` is the one place that picks it). A date in the model's own words that is not in the source is removed. "No match required" needs a verified quote like any other claim.
- The model never computes money or dates. The output schema has no such fields. Match arithmetic is integer cents in `matchFor`: percent of total project cost is `grant * p / (1 - p)` and must be under 100 percent, percent of grant is `grant * p` up to 500 percent (1:1 is 100), fractions of a cent round up.
- An unconfirmed match basis shows both readings and stays `pending_clarification`. Only a reviewer confirms a basis, and must say where the answer came from. A review reading the basis in the guidance is a proposal.
- A deadline is a calendar date, `YYYY-MM-DD`, in code, API and database (CHECK constraints). It never gains a time. Confirmed versus tentative is a stored field. Reminders derive only from a confirmed deadline, in the workspace time zone (organization profile), and appear in the ICS as VALARM on a confirmed deadline only.
- Workback tasks are offsets from the deadline. Moving the deadline recomputes every non-fixed task and reports moved, fixed, past and over-capacity counts. Fixed dates never move.
- ICS: all-day `VALUE=DATE` events, tentative ones `STATUS:TENTATIVE`, alarms only on confirmed events. Tests parse the file back.
- Decision records and exports are immutable snapshots (insert only, UPDATE triggers refuse). CSV, the printable checklist and the ICS file render from the snapshot.
- Opportunities enter only through `importOpportunityVersion`, keyed by external ID and version. Earlier versions stay readable; a review made on an earlier version is shown as stale and blocks "pursue".
- Every query is scoped by the session's `workspace_id`. Reader role cannot mutate. Every mutation checks `version` (409 on mismatch) and writes an audit event.
- Guidance, evidence, reviewer text and model output are untrusted. Zod on every body, 16 KB cap, React text rendering only. Never use `dangerouslySetInnerHTML`. No inline style attributes or scripts (CSP).
- Status is never colour alone: Confirmed is a solid border plus the word, Tentative a dashed border plus the word.
- Recorded output is labeled "Recorded example, not a live analysis". A missing key, timeout, refusal, truncation or malformed response ends a job as `failed`, never as a result.
- A live job that times out after 90 s is `failed` with a next action, and its ledger row is marked `unknown` with the reservation held.
- `pilot_interest` is write-only from the app: no route reads it. Only `/` and `/pricing` are indexable.
- A condition whose verified sentence limits or excludes (`restrictiveWords` in `worker/rules.ts`) is never shown as met on the model's word: it is unknown until a named person confirms it, and "met" still needs a cited evidence record.
- A pilot workspace always reviews live and gets the exact reason when it cannot; the public sample is always recorded and takes no pilot input, whatever is bound. Invite codes are stored as hashes and never logged.
- Budget figures are never returned to a workspace session. Only `GET /api/admin/ledger` with `ADMIN_TOKEN` shows them.

## Run

`npm run preview` (build, local D1, Worker on 8791, inspector 9241), `npm test`, `npm run e2e`, `npm run typecheck`. Stop the preview before `npm run e2e`: Playwright starts its own server on 8791. Ports 8787 to 8790 and 8799 belong to sibling products.

## Source policy

- Migrations: add a new numbered file. Never edit an applied one.
- `worker/meter.ts` is the only module that may import the Anthropic SDK. `meter.ts`, `lib.ts`, `spans.ts`, `core.test.ts` and `migrations/0001_ledger.sql` are copies from bidpilot@2ff7bc9 (first line names the commit); do not edit them here except to re-copy. One noted exception: `spans.ts` has a local addition at its end (`occurrences`, `verifyQuote`), marked under the copied-from line; keep it when re-copying.
- No ORM, state library, UI kit or CSS framework. Plain CSS with the brief's tokens; the paper is cream.
- Fixtures are generated: edit `scripts/build-fixture.mjs`, run `npm run fixture`, commit the script and both outputs.
- The characters U+2014 and U+2015 must not appear anywhere (files, copy, commits).
- No invented customers, logos, testimonials or performance numbers. All sample data stays visibly fictional.
- No request to Grants.gov or any third party at runtime.

- `walkthrough/standalone.html` is generated: edit `scripts/build-walkthrough.mjs` and rerun it. `examples/riverbend-*` come from `scripts/make-example.mjs`.
- Do not push. The orchestrator pushes after review. Commit with the repository's configured no-reply identity only.

## Budget boundary

- Hard cap for this product: 35 USD, in `migrations/0001_ledger.sql`. Smoke stage 2 USD. Nothing has been spent.
- Never export an API key into the shell or the Claude Code process. The key lives only in the Worker environment (`.dev.vars` locally, `wrangler secret` when deployed).
- The public demo never makes a paid call, with or without a key. Tests are fixtures only.
- Do not deploy, push or create a remote without the owner asking.

## Release checklist

1. `npm run typecheck`, `npm test`, `npm run e2e` all green on Chromium and WebKit.
2. Open the screenshots in `evidence/` and read them: landing and season at 1440, 1024, 768 and 390.
3. Replace the placeholder `database_id` in `wrangler.jsonc`; apply migrations to a disposable D1 first.
4. Set `SESSION_SECRET` (and the API key only when live mode is being enabled) as secrets.
5. After deploy: check `/`, a refresh on `/season`, the demo journey, CSV, ICS, the printable checklist, a 404, and that no paid call happened.
6. Record the commit, migration state, URL and spend in `five-builds-studio/STATE.json`.
