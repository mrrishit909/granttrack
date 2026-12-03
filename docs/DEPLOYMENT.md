# Deployment

Nothing is deployed. This is the procedure; `scripts/deploy.sh` automates the first four steps and has not been run.

## Secrets (names only)

| Name | Needed | Purpose |
|---|---|---|
| `SESSION_SECRET` | always | Signs the session cookie. The script generates one if absent and never prints it |
| `ANTHROPIC_API_KEY` | only to enable live review for pilot workspaces | Leave unset to stay in recorded mode |
| `CLAUDE_MODEL` | optional | Overrides the default model |
| `ADMIN_TOKEN` | optional | Enables `GET /api/admin/ledger` |

Set with `npx wrangler secret put <NAME>`. Never put a value in `wrangler.jsonc`, the shell history or a commit.

## First deploy

1. `npx wrangler login` (once, interactive).
2. `bash scripts/deploy.sh`. It refuses to run if `wrangler whoami` does not show a login. It creates the D1 database `granttrack` if missing and writes its ID into `wrangler.jsonc`, builds, applies migrations remotely, deploys, sets `SESSION_SECRET` if absent, then requests `/`, `/season`, an unknown path (expects 404) and `/api/session` (expects 401) and prints the status codes.
3. Commit the changed `database_id` in `wrangler.jsonc`.
4. By hand: open the URL on a phone, run the demo journey, download the CSV and ICS, check a 404, and confirm `GET /api/admin/ledger` shows zero spend if `ADMIN_TOKEN` is set.

## Redeploy

Run `bash scripts/deploy.sh` again. Every step is safe to repeat: the database is found, not recreated; applied migrations are skipped; an existing secret is left alone.

## Rollback

- **Code:** `npx wrangler deployments list`, then `npx wrangler rollback <version-id>`. The previous Worker version serves immediately.
- **Data:** migrations only add (new tables, new columns with defaults), so the previous code runs against the newer schema. Do not write a down-migration. Before applying a migration that rewrites data, export first: `npx wrangler d1 export granttrack --remote --output backup.sql`. D1 also has point-in-time restore (`npx wrangler d1 time-travel`). Its retention window and exact flags were not checked for this account: read `npx wrangler d1 time-travel --help` before relying on it.
- The spend cap row is inserted with `INSERT OR IGNORE`: neither a redeploy nor a rollback raises or resets it.

## Pilot workspaces

A pilot workspace is the only place a live (paid) eligibility review runs. It starts empty: no sample data.

**Create one.** Apply migrations first (`0005` adds sign-in rate limits), then:

```
node scripts/create-pilot.mjs "Organization name" "Owner name" --tz America/Chicago --remote
```

Without `--remote` it writes to the local database. It prints the workspace ID and the invite code once. Only the SHA-256 hash of the code is stored, so a lost code cannot be recovered: delete the workspace and create a new one. Send both values to the owner by a channel you trust.

**Sign in.** The owner opens `/login`, enters the workspace ID and the invite code, and stays signed in for 7 days on that browser. Five attempts per address and workspace in 15 minutes; after that sign-in is refused for the rest of the window, right code or not. There is no password, no reset and no second member.

**What the owner does.** Profile and evidence records at `/organization`; paste one funding notice at `/notices` (title, funder, amount, optional deadline date, guidance text up to 60,000 characters); "Run the live eligibility review"; read each condition, confirm any whose sentence limits or excludes; record the decision; plan and export at `/season`.

**One scripted journey.** `node scripts/live-pilot-journey.mjs <base URL> <screenshot dir>` creates a pilot workspace and drives the whole journey through the UI with invented content, stopping before the paid step and reporting what the page says about live review. Add `--go` to click the live control exactly once (one paid call, never retried), save screenshots and the exports, and sign out. The invite code stays in memory.

**When live review is off** the screen and the API say exactly why: no API key bound, kill switch on, cap reached, price table older than 45 days, or ledger unreadable. Nothing recorded is offered in its place.

**Delete a pilot workspace and all its data.** There is no button. For the workspace ID:

```
for t in dismissals audit_events exports decisions jobs conditions reviews match_lines materials tasks pursuits refresh_state guidance_sections opportunities funders evidence_items org_profile members; do
  npx wrangler d1 execute granttrack --remote --yes --command "DELETE FROM $t WHERE workspace_id = '<WORKSPACE_ID>'"
done
npx wrangler d1 execute granttrack --remote --yes --command "DELETE FROM workspaces WHERE id = '<WORKSPACE_ID>'"
npx wrangler d1 execute granttrack --remote --yes --command "DELETE FROM rate_limits WHERE key LIKE 'login:%:<WORKSPACE_ID>'"
```

The table list is `WS_TABLES` in `worker/domain.ts`; keep the two in step. Ledger rows for the workspace's runs (`run_id` starts with the workspace ID) stay: they hold token counts and amounts, no document text.

## Data deletion and retention for a pilot customer

- **Demo workspaces** delete themselves: each expires after 24 hours and is removed on the next demo start.
- **A pilot workspace** is deleted on request by removing its rows from every workspace table. The list of tables is `WS_TABLES` in `worker/domain.ts`; `wipeWorkspace(db, id, true)` does it in one call. There is no admin route for this yet, so today it is run with `wrangler d1 execute` statements of the form `DELETE FROM <table> WHERE workspace_id = '<id>'` for each table, then `DELETE FROM workspaces WHERE id = '<id>'`. Confirm with a `SELECT COUNT(*)` per table.
- **Ledger rows** carry the workspace ID as a prefix of `run_id` and hold only token counts and amounts, no document text. They are kept as the spend record.
- **Pilot interest** entries (`pilot_interest`: email, organization, note) are deleted on request with `DELETE FROM pilot_interest WHERE email = '<address>'`.
- **Retention:** nothing is purged on a schedule except demo workspaces. Decide a retention period with the pilot customer and record it before storing their data.
- Document text is never written to logs: job errors store a short code only.
