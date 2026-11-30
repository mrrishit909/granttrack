# Local scale note

Measured on a laptop with `node scripts/scale-check.mjs 300` on 2026-11-30: an in-memory SQLite database built from `migrations/`, filled with 300 copies of the fixture workspace plus 60 audit events each. **No public infrastructure was touched.** SQLite in Node is not D1: these numbers show that the queries use their indexes, not what D1 latency will be.

## Data

42,000 rows: 300 workspaces, 900 members, 1,500 opportunity versions, 7,800 guidance sections, 600 pursuits, 9,900 tasks, 3,000 checklist items, 18,000 audit events. Seeded in 113 ms.

## The common queries

| Query | Rows | Median | p95 | Index used (from `EXPLAIN QUERY PLAN`) |
|---|---:|---:|---:|---|
| Plan tasks for one pursuit (`GET /api/pursuits/:id/plan`) | 33 | 21 us | 28 us | primary key on `tasks (workspace_id, id)` |
| Feed of current notices (`GET /api/opportunities`) | 3 | 11 us | 39 us | `opportunities_current (workspace_id, is_current, deadline_date)`; primary keys on `funders`, `pursuits`, `opportunities`, `reviews` for the join and the two correlated counts; a temp B-tree for the sort |
| Activity log, newest 50 (`GET /api/audit`) | 50 | 34 us | 108 us | `audit_ws (workspace_id, id)` |
| Session gate (every API request) | 1 | 1 us | 1 us | primary keys on `members` and `workspaces` |

2,000 runs each. Every query is a search on an index whose first column is `workspace_id`; none scans a table. `tasks_pursuit (workspace_id, external_id)` exists but the planner chose the primary key, because a workspace has few tasks.

## First bottleneck

Not query time. It is **row writes on the free D1 plan**. One demo start writes 95 rows (counted from the fixture by the script). The coordinator's platform notes give the free limit as 100,000 row writes a day; that figure was read from Cloudflare's documentation on 2026-11-29 and not re-checked here. At 95 rows that is roughly 1,050 demo starts a day before writes are refused, fewer if index maintenance counts as extra writes (assumption: it was not measured). The 400-workspace cap in `worker/index.ts` bounds storage, not the daily write count. If the demo is ever busy, the first change is to seed shared read-only notice and guidance rows once instead of per workspace (19 of the 95 rows are guidance sections).

Second, by reasoning rather than measurement: the Workers free plan's 10 ms CPU per request. The heaviest handler builds a plan of 33 tasks and serializes it; this was not profiled under workerd.

## Contribution per paying workspace

Prices are the pinned ones in `worker/meter.ts`: Claude Haiku 5.5 at 100 nano-USD per input token and 500 per output token ($0.10 and $0.50 per million). Everything else below is an **assumption**, labeled as such. No live call has been made, so no token count has been observed.

- Assumption: the review prompt for Riverbend v3 (system prompt, seven guidance sections, profile, seven evidence records) is 4,336 characters as counted by the script. At an assumed 4 characters per token that is about 1,100 input tokens. Real guidance documents will be longer; assume 10,000 input tokens for a 40,000-character notice.
- Assumption: a typical review returns 1,200 output tokens. The hard ceiling is the 6,000-token allowance the job reserves.
- Assumption: price is the untested hypothesis on `/pricing`, $49 a month per team.

| | Light use | Heavy use |
|---|---:|---:|
| Reviews a month (assumption) | 4 | 40 (the plan's stated ceiling) |
| Input tokens per review (assumption) | 1,100 | 10,000 |
| Output tokens per review (assumption) | 1,200 | 6,000 (ceiling) |
| Model cost per review | $0.00071 | $0.0040 |
| Model cost a month | $0.003 | $0.16 |
| Share of a $49 price | under 0.01% | 0.33% |
| Contribution before hosting and support | $49.00 | $48.84 |

Arithmetic: light, 1,100 x $0.0000001 + 1,200 x $0.0000005 = $0.00071; heavy, 10,000 x $0.0000001 + 6,000 x $0.0000005 = $0.0040.

Not included because nothing was measured: hosting beyond the free tier, payment fees, and support time, which for a two-person nonprofit customer is likely to be the real cost. Model cost is not what decides whether this product is viable; whether a team opens it more than a few times a year is.
