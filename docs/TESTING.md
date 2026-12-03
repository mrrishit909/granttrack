# Testing

All suites run on fixtures. No test has an API key, calls the provider or touches deployed infrastructure.

| Command | What runs |
|---|---|
| `npm run typecheck` | `tsc --noEmit` over worker, frontend and tests |
| `npm test` | Vitest, 5 files. `node:sqlite` stands in for D1 with the real migrations |
| `npm run e2e` | Playwright on Chromium and WebKit against the production build served by `wrangler dev` with local D1 on port 8791. Stop `npm run preview` first. Also rewrites `evidence/*.png` (Chromium) |
| `node scripts/seed.mjs` | Against a running local server: start a demo, reset it, compare counts |
| `node scripts/scale-check.mjs` | Local in-memory timing of the common queries (`evidence/scale.md`) |

## Unit and API files

- `worker/core.test.ts` (copied from bidpilot): the ledger admits only what fits under the cap with ten concurrent reservations, never reserves a run ID twice, holds unknown outcomes; span verification across line wraps, curly quotes and dashes.
- `worker/rules.test.ts`: match arithmetic, workback, dates, reminders, ICS, the pursue gate, source freshness.
- `worker/analyze.test.ts`: with `meteredClaude` replaced, a refusal, truncation, unparseable output, schema failure, oversize output, missing key, reached cap and provider error each end the job as failed with nothing stored; the output schema has no money or date keys.
- `worker/review.test.ts`: a repeated sentence verifies only when one occurrence is pinned down; dates are stored only from a verified quote that code can parse, never with a time; the profile rule for "not met" versus "unknown"; "no match required" without a verified sentence stays unresolved; the prompt states the 800-character quote limit.
- `worker/review.test.ts` also covers the rules added after the first live evaluation: a superseded deadline is never the current one, two current application deadlines conflict, a numeric date is stored only with one possible reading, a date the model wrote that is not in the source is removed, a document is on file only with a real evidence record. `worker/eval.test.ts` covers the operator evaluation route with the SDK replaced.
- `worker/pilot.test.ts`: sign-in (wrong code, right code, rate limit), the whole pilot journey with the SDK replaced (pasted notice, live review, restrictive condition held and confirmed, decision, plan, CSV, ICS), each reason live review is off, tenant boundaries between two pilots and between a pilot and the sample, input limits.
- `worker/timeout.test.ts`: with the SDK replaced by a client that never answers, the job fails at 90 seconds with a next action and the ledger row is `unknown` with its reservation held.
- `worker/api.test.ts`: the HTTP surface through the real Hono app: sessions, tenancy, roles, limits, review job, decisions, importer, deadline moves, editing, add and delete, exports, pilot interest, indexing headers.

## The acceptance cases

Each exists as a unit or API test and as a browser test with the same name.

| Test name | What it proves |
|---|---|
| `acceptance: a fit score cannot erase an eligibility conflict` | With the geography rule not met, setting fit to 100 and readiness to ready changes nothing: the page offers no Pursue control, the API answers `422 eligibility_conflict`, no decision row is written, and the recorded pass shows fit as "not applied". `decisionBlocked` has no parameter a score could enter through. |
| `acceptance: ambiguous guidance remains unresolved` | "A 20% match is required" yields two readings ($20,000 on $100,000; $16,000 on $96,000) and status pending clarification. Changing inputs, recording a decision, importing the amendment and re-running the review all leave it pending. Only a reviewer's confirmation with a source note produces one figure. |
| `acceptance: date-only deadlines never acquire an invented time` | A deadline with a time or zone is `400` at the API and violates a CHECK in the database. Every date the plan returns is ten characters. No clock time appears in the deadline control, calendar, agenda or opportunity columns. The exported ICS, parsed back, has only `VALUE=DATE` starts and ends and no time outside `DTSTAMP`. |

## Other named browser tests

- `demo journey: ...`: the commission's demo script end to end, including reopening the CSV and ICS downloads.
- `phone: ...`: agenda by default at 390, at least three agenda items above the deadline bar in the first viewport, one-line sample bar, bottom sheet with focus return, no horizontal overflow at 390 and 360 on every route.
- `reader role: ...`, `notices: ...`, `editing: ...`, `add and delete: ...`, `feed and records: ...`, `organization profile: ...`, `pricing: ...`.
- `layout: ...`: Notices is two panes at 1440 and 1024 and one column at 768 and 390; status words stay on one line in week columns at 1440, 1024 and 768.
- `walkthrough: ...`: `/walkthrough` makes no API call beyond the session probe, and `walkthrough/standalone.html` opened from disk gives the same sentence and sums with zero network requests.
- `axe finds no WCAG A or AA violations on the main screens`: axe-core on 15 states (landing, start gate, season calendar after a move, agenda, task sheet, notices, checklist, records with and without decisions, profile, printable checklist, pricing, walkthrough, phone season with the sample menu open, phone task sheet).

## Not covered

Screen readers, real devices, a deployed environment, a live model call, model output quality (no evaluation corpus has been run), print pagination beyond hiding the chrome.
