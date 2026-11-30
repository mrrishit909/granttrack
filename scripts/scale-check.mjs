// Local scale check. Builds an in-memory SQLite database from migrations/, fills it with synthetic workspaces copied from
// the fixture, and times the three queries every screen load runs. Touches no network and no deployed database.
// Run: node scripts/scale-check.mjs [workspaces=300]
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";

const N = Number(process.argv[2] ?? 300);
const f = JSON.parse(readFileSync(new URL("../fixtures/synthetic-case.json", import.meta.url), "utf8"));
const db = new DatabaseSync(":memory:");
for (const m of readdirSync(new URL("../migrations", import.meta.url)).sort()) db.exec(readFileSync(new URL(`../migrations/${m}`, import.meta.url), "utf8"));
const ins = (table, cols) => { const st = db.prepare(`INSERT INTO ${table} (workspace_id, ${cols.join(", ")}) VALUES (?, ${cols.map(() => "?").join(", ")})`); return (ws, row) => st.run(ws, ...cols.map((c) => { const v = row[c]; return v !== null && typeof v === "object" ? JSON.stringify(v) : v ?? null; })); };
const t = {
  members: ins("members", ["id", "display_name", "title", "role", "time_zone", "weekly_hours", "hours_exceptions"]),
  funders: ins("funders", ["id", "name", "kind", "region"]),
  opps: ins("opportunities", ["external_id", "version", "funder_id", "source", "fetched_at", "posted_date", "title", "deadline_date", "deadline_status", "match_percent_bp", "match_basis", "is_current"]),
  sections: ins("guidance_sections", ["external_id", "version", "section_no", "heading", "text"]),
  pursuits: ins("pursuits", ["external_id", "owner_id", "grant_requested_cents", "match_percent_bp", "match_basis", "plan_deadline_date", "plan_deadline_confirmed", "plan_baseline_date", "plan_source_version"]),
  tasks: ins("tasks", ["id", "external_id", "title", "offset_days", "fixed_date", "fixed_status", "must_precede_deadline", "hours", "owner_id"]),
  materials: ins("materials", ["id", "external_id", "task_id", "kind", "title", "status", "evidence_id"]),
  audit: db.prepare("INSERT INTO audit_events (workspace_id, at, actor, action, subject) VALUES (?,?,?,?,?)"),
};
const AUDIT_PER_WS = 60;
const t0 = performance.now();
db.exec("BEGIN");
for (let i = 0; i < N; i++) {
  const ws = `ws_${String(i).padStart(5, "0")}`;
  db.prepare("INSERT INTO workspaces (id, name, kind, created_at, today_date) VALUES (?, 'Scale', 'demo', '2026-11-30', '2026-12-09')").run(ws);
  for (const m of f.members) t.members(ws, m);
  for (const x of f.funders) t.funders(ws, x);
  const current = new Map(); for (const o of [...f.opportunities, ...f.snapshot_updates.opportunities]) current.set(o.external_id, Math.max(current.get(o.external_id) ?? 0, o.version));
  for (const o of [...f.opportunities, ...f.snapshot_updates.opportunities]) t.opps(ws, { ...o, is_current: current.get(o.external_id) === o.version ? 1 : 0 });
  for (const s of [...f.sections, ...f.snapshot_updates.sections]) t.sections(ws, s);
  for (const p of f.pursuits) t.pursuits(ws, p);
  for (const x of f.tasks) t.tasks(ws, x);
  for (const x of f.materials) t.materials(ws, x);
  for (let k = 0; k < AUDIT_PER_WS; k++) t.audit.run(ws, `2026-11-30T10:${String(k % 60).padStart(2, "0")}:00Z`, "N", "deadline.move", f.ids.riverbend);
}
db.exec("COMMIT");
const seedMs = performance.now() - t0;
const count = (tbl) => db.prepare(`SELECT COUNT(*) AS n FROM ${tbl}`).get().n;
const tables = ["workspaces", "members", "opportunities", "guidance_sections", "pursuits", "tasks", "materials", "audit_events"];
const rows = Object.fromEntries(tables.map((x) => [x, count(x)]));
console.log(`workspaces ${N}; rows ${JSON.stringify(rows)}; total ${Object.values(rows).reduce((a, b) => a + b, 0)}; seeded in ${seedMs.toFixed(0)} ms`);

const WS = `ws_${String(Math.floor(N / 2)).padStart(5, "0")}`, A = f.ids.riverbend;
const queries = {
  "plan tasks (GET /api/pursuits/:id/plan)": ["SELECT id, title, offset_days, fixed_date, fixed_status, must_precede_deadline, hours, owner_id, version FROM tasks WHERE workspace_id = ? AND external_id = ? ORDER BY id", [WS, A]],
  "feed (GET /api/opportunities)": [`SELECT o.*, f.name AS funder_name, p.decision,
     (SELECT COUNT(*) FROM opportunities v WHERE v.workspace_id = o.workspace_id AND v.external_id = o.external_id) AS version_count,
     (SELECT MAX(r.opp_version) FROM reviews r WHERE r.workspace_id = o.workspace_id AND r.external_id = o.external_id) AS reviewed_version
     FROM opportunities o JOIN funders f ON f.workspace_id = o.workspace_id AND f.id = o.funder_id
     LEFT JOIN pursuits p ON p.workspace_id = o.workspace_id AND p.external_id = o.external_id
     WHERE o.workspace_id = ? AND o.is_current = 1 ORDER BY o.deadline_date IS NULL, o.deadline_date LIMIT 100`, [WS]],
  "activity log (GET /api/audit)": ["SELECT a.id, a.at, a.action, a.subject, COALESCE(m.display_name, a.actor) AS actor_name FROM audit_events a LEFT JOIN members m ON m.workspace_id = a.workspace_id AND m.id = a.actor WHERE a.workspace_id = ? ORDER BY a.id DESC LIMIT 50", [WS]],
  "session gate (every API request)": ["SELECT m.display_name, m.role, w.kind FROM members m JOIN workspaces w ON w.id = m.workspace_id WHERE m.workspace_id = ? AND m.id = ?", [WS, "N"]],
};
const RUNS = 2000;
for (const [name, [sql, params]] of Object.entries(queries)) {
  const st = db.prepare(sql), plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params).map((r) => r.detail).join(" | ");
  const times = [];
  for (let i = 0; i < RUNS; i++) { const s = performance.now(); st.all(...params); times.push(performance.now() - s); }
  times.sort((a, b) => a - b);
  console.log(`\n${name}\n  rows ${st.all(...params).length}; median ${(times[RUNS / 2] * 1000).toFixed(0)} us; p95 ${(times[Math.floor(RUNS * 0.95)] * 1000).toFixed(0)} us over ${RUNS} runs\n  plan: ${plan}`);
}

// What one demo start writes, counted from the fixture (the review adds 4 conditions and 1 review row; the start adds 1 workspace and 1 audit row).
const perStart = f.members.length + f.evidence.length + f.funders.length + f.opportunities.length + f.sections.length + f.refresh_state.length + f.pursuits.length + f.tasks.length + f.materials.length + f.match_lines.length + 1 + 4 + 1 + 1 + 1;
console.log(`\nrows written by one demo start: ${perStart}`);

// Model cost per eligibility review, from the pinned prices in worker/meter.ts (nano-USD per token) and the real prompt for Riverbend v3.
const meter = readFileSync(new URL("../worker/meter.ts", import.meta.url), "utf8");
const [, pin, pout] = meter.match(/"claude-haiku-5-5": \{ in: (\d+), out: (\d+)/);
const analyze = readFileSync(new URL("../worker/analyze.ts", import.meta.url), "utf8");
const system = analyze.match(/REVIEW_SYSTEM = `([\s\S]*?)`;/)[1];
const promptChars = system.length + f.snapshot_updates.sections.reduce((n, s) => n + s.text.length + s.heading.length + 60, 0) + JSON.stringify(f.profile).length + f.evidence.reduce((n, e) => n + e.title.length + e.body.length + 40, 0);
console.log(`haiku price nano-USD per token: in ${pin}, out ${pout}; review prompt ${promptChars} characters`);
