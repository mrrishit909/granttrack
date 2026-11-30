// Produces the committed example export by running the demo script against a LOCAL server (npm run preview).
// Usage: node scripts/make-example.mjs [http://localhost:8791]. Refuses anything that is not localhost.
import { writeFileSync } from "node:fs";
const base = process.argv[2] ?? "http://localhost:8791";
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(base)) { console.error("refuses anything but a local server"); process.exit(1); }
const A = "RCF-YCF-2027";
let cookie = "";
const call = async (method, path, body) => {
  const r = await fetch(base + path, { method, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body ? { "Content-Type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
  if (r.headers.get("set-cookie")) cookie = r.headers.get("set-cookie").split(";")[0];
  return (r.headers.get("content-type") ?? "").includes("json") ? r.json() : r.text();
};
await call("POST", "/api/demo/start", {});
await call("PUT", "/api/tasks/T-06/owner", { version: 1, member_id: "M" });                       // assign the missing letter
await call("POST", "/api/sources/synthetic/refresh");                                             // Amendment 2 arrives
let plan = await call("GET", `/api/pursuits/${A}/plan`);
plan = (await call("PUT", `/api/pursuits/${A}/deadline`, { version: plan.pursuit_version, date: plan.amendment.deadline_date })).plan;   // take the amended date
await call("POST", `/api/opportunities/${A}/versions/3/review`, { idempotency_key: "example-review-v3" });
let opp = await call("GET", `/api/opportunities/${A}`);
opp = (await call("PATCH", `/api/pursuits/${A}`, { version: opp.pursuit.version, match_basis: "total_project_cost", match_basis_note: "Guidance v3, section 3" })).opportunity;
await call("POST", `/api/pursuits/${A}/decision`, { idempotency_key: "example-decision", version: opp.pursuit.version, decision: "pursue" });
await call("POST", "/api/exports", { idempotency_key: "example-export", external_id: A });
const out = (name, text) => { writeFileSync(new URL(`../examples/${name}`, import.meta.url), text); console.log(`examples/${name} ${Buffer.byteLength(text)} bytes`); };
// Timestamps of the run itself are replaced so the committed files do not change on every regeneration.
const STAMP = "2026-11-30T00:00:00.000Z";
out("riverbend-checklist.csv", await call("GET", "/api/exports/example-export/csv"));
out("riverbend-calendar.ics", (await call("GET", "/api/exports/example-export/ics")).replace(/^DTSTAMP:.*$/gm, "DTSTAMP:20261130T000000Z"));
const snap = (await call("GET", "/api/exports/example-export")).snapshot; snap.created_at = STAMP;
out("riverbend-export-snapshot.json", JSON.stringify(snap, null, 1) + "\n");
const dec = (await call("GET", "/api/decisions")).decisions[0].snapshot; dec.decided_at = STAMP; if (dec.review) dec.review.run_id = "recorded:example-review-v3";
out("riverbend-decision-record.json", JSON.stringify(dec, null, 1) + "\n");
console.log(plan.sentence);
