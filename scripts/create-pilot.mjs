// Creates an EMPTY pilot workspace with one owner and prints the invite code ONCE. Only its SHA-256 hash is stored.
// Usage: node scripts/create-pilot.mjs "Organization name" "Owner name" [--tz America/Chicago] [--remote]
// Local D1 by default. --remote writes to the deployed database and needs wrangler to be signed in.
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";

const args = process.argv.slice(2), remote = args.includes("--remote");
const tzAt = args.indexOf("--tz"), tz = tzAt >= 0 ? args[tzAt + 1] : "UTC";
const [name, owner] = args.filter((a, i) => !a.startsWith("--") && i !== tzAt + 1);
if (!name || !owner) { console.error('usage: node scripts/create-pilot.mjs "Organization name" "Owner name" [--tz America/Chicago] [--remote]'); process.exit(1); }
try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); } catch { console.error(`not an IANA time zone: ${tz}`); process.exit(1); }
const q = (s) => `'${String(s).slice(0, 200).replace(/'/g, "''")}'`;   // SQL string literal
const ws = `pilot_${randomBytes(6).toString("hex")}`, member = `m_${randomBytes(6).toString("hex")}`;
const code = randomBytes(18).toString("base64url");                    // 144 bits
const hash = createHash("sha256").update(code).digest("hex");
const now = new Date().toISOString();
// today_date stays NULL: a pilot works on the real calendar, in its own time zone. The owner plans work at 10 hours a week until they change a task.
const sql = `INSERT INTO workspaces (id, name, kind, created_at, expires_at) VALUES (${q(ws)}, ${q(name)}, 'pilot', ${q(now)}, NULL);
INSERT INTO members (workspace_id, id, display_name, title, role, time_zone, weekly_hours, invite_hash) VALUES (${q(ws)}, ${q(member)}, ${q(owner)}, 'Owner', 'owner', ${q(tz)}, 10, ${q(hash)});
INSERT INTO org_profile (workspace_id, legal_name, time_zone) VALUES (${q(ws)}, ${q(name)}, ${q(tz)});`;
try {
  // GRANTTRACK_PERSIST points a local run at a specific wrangler state directory.
  const where = remote ? ["--remote"] : ["--local", ...(process.env.GRANTTRACK_PERSIST ? ["--persist-to", process.env.GRANTTRACK_PERSIST] : [])];
  execFileSync("npx", ["wrangler", "d1", "execute", "granttrack", ...where, "--yes", "--command", sql], { stdio: ["ignore", "pipe", "pipe"] });
} catch (e) { console.error("wrangler d1 execute failed:\n" + (e.stderr?.toString() || e.message)); process.exit(1); }
console.log(`Pilot workspace created in the ${remote ? "REMOTE" : "local"} database. It is empty: no sample data.
  Workspace ID: ${ws}
  Owner:        ${owner}
  Time zone:    ${tz}
  Invite code:  ${code}
The invite code is shown only now. Send both values to the owner; they sign in at /login.`);
