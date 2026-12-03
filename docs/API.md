# GrantTrack API

Same-origin JSON under `/api/*`, served by `worker/index.ts`. The UI uses nothing else.

## Rules that hold for every endpoint

- **Auth.** A signed, httpOnly, `SameSite=Lax` cookie `gt_session` (HMAC-SHA-256, `worker/lib.ts`). Only `POST /api/demo/start` works without it. A missing, expired or tampered cookie gets `401 no_session`.
- **Workspace authorization.** The cookie names a workspace and a member. The member row is read again on every request, so the role is the stored one, and every SQL statement is scoped by that `workspace_id`. A resource in another workspace is `404`, never `403`.
- **Roles.** `owner` and `reviewer` may change things. `reader` gets `403 forbidden` on every mutation. No workspace role sees product-wide budget figures.
- **Limits.** Bodies over 16 KB get `413 too_large`. Bodies are validated with Zod; a bad body gets `400 bad_request` with `issues`. Lists are capped at 50 or 100 rows. A non-GET request whose `Origin` host differs from the request host gets `403 cross_origin`. At most 400 demo workspaces exist at once (`503 demo_full`); each expires after 24 hours and is swept on the next demo start.
- **Error shape.** `{ "error": { "code", "message", ...extra } }`. Messages are safe to show. Provider error text is never returned or stored.
- **Optimistic concurrency.** A mutation sends the `version` it last read. If the row moved on: `409 version_conflict` with `current_version`, and nothing changes. A pursuit has one version shared by its reviewer inputs, its plan deadline and its decision.
- **Idempotency.** Review jobs, decisions and exports take a client `idempotency_key` (8 to 64 characters of `A-Z a-z 0-9 _ -`), which becomes the row ID. Repeating the request returns the existing row with `reused: true`.
- **Dates.** A deadline or task date is a calendar day, `YYYY-MM-DD`. A value with a time, a zone or an impossible day is `400`. Columns ending `_date` are CHECKed in the database. Values ending `_at` are UTC instants of things that happened here (a sync, an export), never a deadline.
- **Money.** Integer cents. Percentages are integer basis points (2000 is 20%).
- **Audit.** Every mutation writes one `audit_events` row.
- **Untrusted content.** Guidance text, evidence text, reviewer text and model output are data: stored and returned as strings, rendered by React as text, never executed or followed.
- **Responses** carry `Cache-Control: no-store`.

## Demo (public, no sign-up)

| Method and path | Body | Success | Errors | Audit |
|---|---|---|---|---|
| `POST /api/demo/start` | `{ role?: "owner" \| "reviewer" \| "reader" }` | `201 { workspace_id, member, counts, expires_at }` and the cookie. A new disposable workspace seeded from `fixtures/synthetic-case.json`. | `503 demo_full` | `demo.start` |
| `POST /api/demo/reset` | none | `200 { workspace_id, counts }`. Restores the fixture. The one write a reader may make. | `403 not_demo` | `demo.reset` |
| `POST /api/demo/actor` | `{ member_id }` | `200 { member }` and a new cookie for that demo actor. | `404`, `403 not_demo` | `demo.actor` |

`seedDemo` deletes the workspace's rows and reloads them, so running it twice gives the same result. It throws for any workspace whose `kind` is not `demo`.

## Reads (any role)

| Path | Returns |
|---|---|
| `GET /api/session` | `{ workspace: { id, kind, name, expires_at, today, today_is_sample }, member: { id, display_name, role, time_zone }, members[], analysis_mode, recorded_label }` |
| `GET /api/opportunities` | `{ today, opportunities[], sources[] }`. Current notice versions with `version_count`, `reviewed_version`, `decision`. Each source has `last_ok_at`, `last_attempt_at`, `last_error`, plus `state` (`fresh`, `stale` after 7 days, `failed`, `never`) and `age_days`. |
| `GET /api/opportunities/:id?guidance_version=n` | One opportunity: `current`, `versions[]`, `sections[]` of the requested guidance version, `review`, `conditions[]`, `eligibility`, `fit`, `readiness`, `pursuit`, `match`, `pursue_blocked`, `recorded_available`, `jobs[]`, `decisions[]`. See below. |
| `GET /api/pursuits/:id/plan` | The planner: `published`, `amendment`, `range`, `lanes[]`, `week_notes`, `plan` (items, load, counts), `sentence`, `task_versions`, `reminders[]`, `time_zone`. |
| `GET /api/pursuits/:id/materials` | Checklist rows. Owner and due date come from the workback task that produces each material. |
| `GET /api/org` | `{ profile, evidence[] }` |
| `GET /api/decisions` | `{ decisions[] }`, each with its immutable `snapshot`, plus `current_version` and `stale` (the notice has a newer version than the one decided on), worked out at read time. |
| `GET /api/exports`, `GET /api/exports/:id` | Export list; one export with its `snapshot`. |
| `GET /api/exports/:id/csv`, `/ics` | The checklist as CSV and the calendar as ICS, rendered from the snapshot. |
| `GET /api/jobs/:id` | `{ job }` with `status` (`queued`, `running`, `reviewable`, `failed`, `cancelled`), `mode`, `error`, `result`. |
| `GET /api/audit` | `{ events[] }`, newest first, 50 at most. |
| `GET /api/usage` | `{ analysis_mode, live_available, jobs[], calls }`. No budget figures. |

### Opportunity view

- `review`: the newest review at or before the current version. `stale` is true when it was made on an earlier version. Carries `run_id`, `model`, `prompt_version`, `mode`, `recorded`, `unknowns[]`, `questions[]` and `match_read` (what the review read about the match basis: `basis`, `claimed`, `verified`, `note`). An unverified reading has `basis: "not_stated"`, including a claim of "none". `match_read` is a proposal and never sets the pursuit's basis.
- `conditions[]`: `kind`, `requirement`, `section_no`, `quote`, `span` (offsets into that guidance section, or null), `span_status` (`verified`, `not_found`, `ambiguous`, `empty`), `span_note` (why not, for example "appears 2 times in section 5"), `evidence`, `profile_field`, `question`, `rationale`, `assessment` (what the model proposed), `verdict` (what code allowed), `downgraded`. An unverified quote always has verdict `unknown`. `met` needs an evidence record that exists. `not_met` needs an evidence record or a named organization profile field that has a value; a silent profile is `unknown`. Every `unknown` carries a `question` for the funder (the model's, or one written by code).
- A quote is verified when exactly one occurrence can be pinned down: one in the named section, or one in the whole guidance when no section is named. A sentence repeated elsewhere is fine if the named section holds it once.
- `review.deadlines[]`: dates the review found: `label`, `quote`, `date_as_written`, `time_as_written`, `kind` (`date_only`, `date_time_zone`, `anticipated`), `role` (`application_deadline` or `other`), `superseded`, `verified`, `date` (parsed by code from the verified quote, or null), `refused` (why no date was stored), `candidates` (both readings of a numeric date that could be read two ways; none is stored), `status`. `status` is `confirmed`, `tentative` (anticipated), `superseded` (a later statement replaces it; accepted only when another date of the same role is still current) or `conflicting` (two current application deadlines on different days). A numeric date such as `06/30/2027` is stored when only one reading is possible; `03/04/2027` is not, unless the notice states its format in words (`MM/DD/YYYY`). A time is kept only as the funder's words, on stated and anticipated dates alike. These are findings; they never change the notice's deadline or the plan.
- `review.deadline_check`: `{ state, date, status, agrees }`. The one application deadline the guidance supports (`state: "one"`), or why there is not one (`none`, `conflicting`, `unreadable`), and whether it agrees with the notice's listed deadline. A superseded date is never used and nothing is chosen by label text.
- `review.required_materials[]`: `item`, `quote`, `section_no`, `verified`, `note`, `evidence_id`, `evidence_title`, `on_file`. `on_file` is true only when the requirement's quote verified and the model named a supplied evidence record as that document.
- A full calendar date in the model's own words (requirement, rationale, question, unknowns, questions, labels) that is not a date in what the model was shown is replaced with `[a date that is not in the source was removed]`. The model copies dates; it does not work them out.
- A verified quote shows that the sentence is in the guidance. It does not show that the sentence supports the verdict or the match reading beside it; that judgment is the reviewer's.
- `eligibility`: `{ state: "not_reviewed" | "conflict" | "unresolved" | "clear", conflicts, unknown }`.
- `fit`: `{ score, note, applied }`. `readiness`: `{ level, note }`. Stored separately; neither feeds `eligibility` or `pursue_blocked`.
- `match`: `{ status, readings[], difference_cents, counted_cents, pending_cents, excluded_cents, lines[] }`. `status` is `pending_clarification` while the pursuit's basis is `unconfirmed` (two readings, or one when the percentage is 100 or more and cannot be a share of total cost) or while "no match" is recorded but a review found no sentence saying so (`none_unsupported`), `determined` (one reading) once a reviewer confirmed it, or `no_match_required`. Each line carries the three 2 CFR 200.306(b) checks and a `state` of `counted`, `pending` or `excluded` with reasons.
- `pursue_blocked`: null, or `{ code, message }` with code `not_reviewed`, `eligibility_conflict` or `review_stale`.

### Plan view

- `plan.items[]`: `id`, `title`, `hours`, `owner_id`, `fixed`, `offset_days`, `date`, `was` (its date under the baseline deadline, or null), `week`, `was_week`, `status` (`confirmed` or `tentative`), `over`, `flags[]`.
- `plan.counts`: `{ total, moved, fixed, past, over, after, unowned }`.
- `amendment`: set when the current notice version is newer than the one the plan took its date from and the dates differ.
- `reminders[]`: empty unless the plan deadline is confirmed. 7 days and 1 day before, 09:00 in the workspace time zone (`org_profile.time_zone`), with `at_utc`. The ICS export carries the same two reminders as `VALARM` on a confirmed deadline event only.

## Mutations (owner or reviewer)

| Method and path | Body | Success | Errors | Audit |
|---|---|---|---|---|
| `POST /api/sources/:source/refresh` | none | `200 { source, imported[] }`. `synthetic` runs the importer over the bundled snapshot. | `503 refresh_unavailable` for `grants.gov` (the failed attempt is stored), `404` | `source.refresh`, `source.refresh_failed` |
| `PATCH /api/pursuits/:id` | `{ version, grant_requested_cents?, match_percent_bp?, match_basis?, match_basis_note?, fit_score?, fit_note?, readiness?, readiness_note? }`. Confirming a basis requires `match_basis_note`. | `200 { opportunity }` | `400`, `404`, `409` | `pursuit.update` |
| `PUT /api/pursuits/:id/deadline` | `{ version, date, confirmed? }` | `200 { plan }`, fully recomputed. Without `confirmed`, a new date is tentative unless it is the funder's published confirmed date. | `400`, `404`, `409`, `422 out_of_range` | `deadline.move` with the counts |
| `PUT /api/tasks/:id/owner` | `{ version, member_id \| null }` | `200 { plan }` | `404`, `409`, `422 unknown_member` | `task.assign` |
| `POST /api/pursuits/:id/decision` | `{ idempotency_key, version, decision: "pursue" \| "pass" \| "undecided", reason? }` | `201 { id, decided_at, reused, opportunity }`. Writes an immutable record. | `422 eligibility_conflict`, `422 not_reviewed`, `422 review_stale` (pursue only), `404`, `409` | `decision.record` |
| `POST /api/opportunities/:id/versions/:v/review` | `{ idempotency_key }` | `202 { job, reused: false }`, or `200 { job, reused: true }` for the same key or a run already in flight for that version. The opportunity must be saved. | `404`, `422 not_saved`, `422 no_recording` | `job.create` |
| `POST /api/jobs/:id/cancel` | `{}` | `200 { job }` | `404`, `409 already_finished` | `job.cancel` |
| `POST /api/exports` | `{ idempotency_key, external_id }` | `201 { id, created_at, reused }` | `404` | `export.create` |
| `PATCH /api/tasks/:id` | `{ version, title?, hours?, owner_id?, schedule? }` where `schedule` is `{ kind: "offset", offset_days }` or `{ kind: "fixed", fixed_date, fixed_status }` | `200 { plan }` | `400`, `404`, `409`, `422 unknown_member` | `task.update` |
| `PATCH /api/materials/:id` | `{ version, title?, kind?, status? }` | `200 { materials }` | `400`, `404`, `409` | `material.update` |
| `PATCH /api/match-lines/:id` | `{ version, label?, amount_cents?, note?, verifiable?, not_other_federal?, non_federal_source? }` (each check `true`, `false` or `null`) | `200 { opportunity }` | `400`, `404`, `409` | `match_line.update` |
| `PATCH /api/org` | `{ version, legal_name?, entity_type?, principal_office?, service_area?, ages_served?, staff?, summary?, time_zone? }`. `time_zone` must be an IANA zone; reminders are derived in it. | `200 { profile }` | `400`, `404`, `409` | `org.update` |
| `POST /api/opportunities/:id/save` | none | `200` feed. Creates the pursuit from the notice's figures. Saving twice is harmless. | `404` | `opportunity.save` |
| `POST /api/opportunities/:id/dismiss`, `/restore` | none | `200` feed | `404`, `409 already_saved` | `opportunity.dismiss`, `opportunity.restore` |

## The review job

`worker/analyze.ts` holds the versioned system prompt (`eligibility-v1`), the Zod output schema and `applyReview`. In live mode (`kind = pilot` and `ANTHROPIC_API_KEY` set) the job calls `meteredClaude` in `worker/meter.ts`, the only module that imports the SDK. In recorded mode it reads `fixtures/recorded-extraction.json`. Both paths then go through the same `Extraction.parse`, size check, span verification (`worker/spans.ts`) and verdict rule. A missing key, a refused or truncated response, output that fails the schema, a timeout or a provider error ends the job as `failed` with a short code and stores nothing. A failed job carries `next_action`, a plain sentence saying what the person can do. When the job gives up after 90 seconds, the ledger row for that run is marked `unknown` and its reservation stays held until an operator reconciles it. The output schema has no money and no date fields.

## Sources and the importer seam

`importOpportunityVersion` in `worker/domain.ts` is the only way an opportunity enters a workspace. It is keyed by `(external_id, version)`: importing the same key again changes nothing, the newest version becomes current, and earlier versions with their guidance and reviews stay readable. Today its only caller reads the bundled synthetic snapshot. No request to Grants.gov or Simpler Grants is made anywhere in this build; `grants.gov` exists as a source row so the failed-refresh state can be seen.

## Pilot workspaces

| Method and path | Who | Body | Success | Errors | Audit |
|---|---|---|---|---|---|
| `POST /api/login` | public | `{ workspace_id, invite_code }` | `200 { workspace_id, member }` and a 7-day pilot session cookie | `401 bad_login` (same answer for an unknown workspace and a wrong code), `429 rate_limited` after 5 attempts per address and workspace in 15 minutes | `auth.login` |
| `POST /api/logout` | public | none | `200 { ok: true }`, cookie cleared | | |
| `POST /api/evidence` | pilot, owner or reviewer | `{ kind: "legal" \| "program" \| "finance" \| "other", title, body }` (body up to 4,000 characters; 100 records per workspace) | `201 { id }` | `403 pilot_only`, `422 limit_reached` | `evidence.create` |
| `DELETE /api/evidence/:id` | pilot, owner or reviewer | none | `200 { ok: true }` | `403 pilot_only`, `404` | `evidence.delete` |
| `POST /api/opportunities` | pilot, owner or reviewer | `{ title, funder, award_text?, grant_requested_cents, deadline_date?, deadline_confirmed?, guidance }`. `guidance` is 200 to 60,000 characters. This one route accepts a 96 KB body. | `201 { id, sections }`. Stored through the importer seam as source `manual`, saved, with ten starter tasks. Nothing is sent to a model. | `403 pilot_only`, `413`, `422 bad_guidance` (more than 60 sections), `422 limit_reached` (25 notices) | `opportunity.paste` |
| `POST /api/conditions/:id/confirm` | owner or reviewer | `{ verdict: "met" \| "not_met" \| null }` | `200 { opportunity }` | `422 not_confirmable` (the condition's sentence was not flagged as limiting, or its quote is unverified), `422 no_support` (confirming "met" with no evidence record cited) | `condition.confirm` |

- `GET /api/session` adds `live: { available, reason, message, model }`. `reason` is `demo`, `no_key`, `kill_switch`, `cap_reached`, `stale_prices` or `ledger_unavailable`. A pilot's `analysis_mode` is always `live`; the sample's is always `recorded`, whatever is bound to the deployment.
- The review route answers `422 live_unavailable` with that `reason` for a pilot when a paid call could not be sent, and queues nothing. A live review is awaited inside the request, so the response carries a finished job. A job that fails carries `next_action` (for example `prompt_too_large`, `timeout`). A job still `queued` or `running` 150 seconds after its last update is closed as `failed` with error `stalled` when it is next read, and a ledger reservation it left is marked `unknown`.
- A condition now carries `restricts` (the limiting words found in its verified quote), `needs_confirmation` and `confirmed`. A restrictive sentence the review read as met has verdict `unknown` until confirmed.

## Pilot interest (public)

`POST /api/pilot-interest` with `{ email, organisation, note?, consent: true }`. `201 { received: true }`, or `200` when the same address was already stored in the last 24 hours (no second row). `400` without consent or with a bad email, `429 try_later` after 200 entries in 24 hours. Stored in `pilot_interest`. No route reads that table.

## Indexing

Only `/` and `/pricing` may be indexed. Every other app route, the 404 shell and every `/api/*` response carry `X-Robots-Tag: noindex, nofollow`; `robots.txt` says the same.

## Operator

`GET /api/admin/ledger` with header `X-Admin-Token`. Returns `404` unless `ADMIN_TOKEN` is set. Shows the budget row (cap 35 USD in nano-USD), ledger totals by status and the 50 most recent runs.

`POST /api/admin/eval` with header `X-Admin-Token` and body `{ run_id, model, input }` runs one labeled evaluation case. Same auth as the ledger route (`404` unless `ADMIN_TOKEN` is set, `401` on a wrong token), no session, never linked from the app. `input` is `{ notice: { title, funder, award_text }, sections[], profile, evidence[] }`, the four parts the live job reads from the database. It builds the request with `reviewRequest` (the live job's system prompt, user-message builder, schema and 6,000-token allowance), calls `meteredClaude` with purpose `eval`, and runs `validateReview`, the same checks `applyReview` stores. It writes no workspace data; the ledger row is the only trace.

- `200 { ok: true, output, raw, model, prompt_version, cost_nano, latency_ms }`. `raw` is the model's parsed output. `output` is after validation, in the model's own schema so the evaluation scorer can read it: `assessment` is the verdict the product would show (`model_assessment` keeps the proposal), an evidence ID that was not supplied is null, an unverified match reading has `basis: "ambiguous"` with `basis_shown: "not_stated"`, plus `deadlines`, `required_materials`, `counts`, `application_deadline` (`{ state, date }`, the same pick the product's `deadline_check` uses) and `x_deadline` (that pick with `time` and `tz` formatted for the scorer only; those two exist nowhere else in the product; `date` is null and `state` says why when the review supports no single deadline).
- `200 { ok: false, reason, detail, cost_nano }` for a refusal, truncation or malformed output. The response was paid for and is settled on the ledger. For `malformed`, `detail` names schema paths and rule codes (`schema: conditions.0.kind invalid_value`), `not_json`, `no_text_block` or the size rule; it never contains model text.
- `402 { error: { code } }` when the paid call is refused: `no_key`, `stale_prices`, `unknown_model`, `prompt_too_large`, `cap_reached`, `kill_switch`, `ledger_unavailable`, `duplicate_run`. A `run_id` can be used once.
- `502 { error: { code: "provider_error" } }` when the provider call fails; the ledger row is released or left `unknown` with its reservation held.
- Body limit 16 KB, as for every JSON route.
