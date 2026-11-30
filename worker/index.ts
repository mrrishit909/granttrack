// HTTP surface: same-origin /api/* plus the app shell. Contract: docs/API.md.
// Every handler below the session gate reads c.var.s and scopes its SQL by s.ws.
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { d1, newId, readSession, sha256Hex, signSession, type Session } from "./lib";
import { RECORDED_LABEL, buildDecision, buildExport, exportCsv, exportIcs, feedView, getJob, getPursuit, listMembers, materialsView, opportunityView, planView, recordedFor, refreshSource,
  runJob, seedDemo, todayFor, wipeWorkspace, type DecisionSnapshot, type ExportSnapshot, type Sql } from "./domain";
import { fmtDate, isDateOnly, nextDeadline } from "./rules";

type Env = { ADMIN_TOKEN?: string; DB: D1Database; ASSETS: { fetch(req: Request | URL | string): Promise<Response> }; SESSION_SECRET?: string; ANTHROPIC_API_KEY?: string; CLAUDE_MODEL?: string };
type Who = Session & { name: string; time_zone: string; db: Sql };
type App = { Bindings: Env; Variables: { s: Who } };
type C = Context<App>;

const COOKIE = "gt_session";
const DEMO_TTL_MS = 24 * 3600 * 1000;
const MAX_DEMO_WORKSPACES = 400;   // refuse new demos beyond this until old ones expire
const MAX_BODY = 16 * 1024;
const APP_ROUTES = /^\/(|season|notices|checklist|records|checklist\/print\/[A-Za-z0-9_-]{1,64})$/;
const CSP = "default-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";
const HEADERS = { "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin", "X-Frame-Options": "DENY" };

const fail = (c: C, status: 400 | 401 | 403 | 404 | 409 | 413 | 422 | 500 | 503, code: string, message: string, extra: object = {}) =>
  c.json({ error: { code, message, ...extra } }, status);
const now = () => new Date().toISOString();
const canEdit = (s: Who) => s.role === "owner" || s.role === "reviewer";
const audit = (s: Who, action: string, subject: string, detail?: object) =>
  s.db.run("INSERT INTO audit_events (workspace_id, at, actor, action, subject, detail) VALUES (?,?,?,?,?,?)", s.ws, now(), s.member, action, subject, detail ? JSON.stringify(detail) : null);

async function body<S extends z.ZodType>(c: C, schema: S): Promise<{ ok: true; data: z.infer<S> } | { ok: false; res: Response }> {
  const parsed = schema.safeParse(await c.req.json().catch(() => undefined));
  if (parsed.success) return { ok: true, data: parsed.data };
  return { ok: false, res: fail(c, 400, "bad_request", "The request body is not valid.", { issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })) }) };
}
const Key = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);
const Version = z.number().int().min(1);
const Id = z.string().regex(/^[A-Za-z0-9._-]{1,64}$/);
// A deadline is a calendar date. Anything carrying a time, a zone or an impossible day is refused at the door.
const DateOnly = z.string().refine(isDateOnly, "Send a calendar date as YYYY-MM-DD, with no time.");

async function startSession(c: C, s: Session) {
  setCookie(c, COOKIE, await signSession(c.env.SESSION_SECRET!, s), {
    httpOnly: true, sameSite: "Lax", path: "/", maxAge: Math.floor((s.exp - Date.now()) / 1000), secure: new URL(c.req.url).protocol === "https:" });
}

const app = new Hono<App>();

app.onError((e, c) => { console.error(e instanceof Error ? e.message : "error"); return fail(c, 500, "server_error", "Something went wrong on the server. Nothing was changed."); });
app.use("/api/*", bodyLimit({ maxSize: MAX_BODY, onError: (c) => c.json({ error: { code: "too_large", message: "The request body is larger than 16 KB." } }, 413) }));
app.use("/api/*", async (c, next) => {
  if (!c.env.SESSION_SECRET) return fail(c, 500, "not_configured", "SESSION_SECRET is not set on the server.");
  if (c.req.method !== "GET") {
    // Cookie auth: refuse cross-site writes outright.
    const origin = c.req.header("Origin");
    if (origin && new URL(origin).host !== new URL(c.req.url).host) return fail(c, 403, "cross_origin", "Cross-site requests are not accepted.");
  }
  await next();
  c.header("Cache-Control", "no-store");
  for (const [k, v] of Object.entries(HEADERS)) c.header(k, v);
});

/* ---------- public demo, no sign-up ---------- */

app.post("/api/demo/start", async (c) => {
  const b = await body(c, z.object({ role: z.enum(["owner", "reviewer", "reader"]).default("owner") }).default({ role: "owner" }));
  if (!b.ok) return b.res;
  const db = d1(c.env.DB);
  // Sweep expired demo workspaces, then refuse if the table is still full.
  const stale = await db.all<{ id: string }>("SELECT id FROM workspaces WHERE kind = 'demo' AND expires_at < ? LIMIT 20", now());
  for (const w of stale) await wipeWorkspace(db, w.id, true);
  const live = await db.first<{ n: number }>("SELECT COUNT(*) AS n FROM workspaces WHERE kind = 'demo'");
  if ((live?.n ?? 0) >= MAX_DEMO_WORKSPACES) return fail(c, 503, "demo_full", "The sample is at capacity. Try again later.");
  const ws = newId("demo"), exp = Date.now() + DEMO_TTL_MS;
  await db.run("INSERT INTO workspaces (id, name, kind, created_at, expires_at) VALUES (?, 'Sample workspace', 'demo', ?, ?)", ws, now(), new Date(exp).toISOString());
  const counts = await seedDemo(db, ws);
  const m = (await db.first<{ id: string; display_name: string; role: Session["role"]; time_zone: string }>("SELECT id, display_name, role, time_zone FROM members WHERE workspace_id = ? AND role = ? ORDER BY id LIMIT 1", ws, b.data.role))!;
  const s: Session = { ws, member: m.id, role: m.role, kind: "demo", exp };
  await startSession(c, s);
  await audit({ ...s, name: m.display_name, time_zone: m.time_zone, db }, "demo.start", ws);
  return c.json({ workspace_id: ws, member: { id: m.id, display_name: m.display_name, role: m.role }, counts, expires_at: new Date(exp).toISOString() }, 201);
});

/* ---------- operator only: the product-wide spend ledger ---------- */

// Not part of any workspace and never linked from the app. Disabled (404) unless ADMIN_TOKEN is set as a secret.
app.get("/api/admin/ledger", async (c) => {
  if (!c.env.ADMIN_TOKEN) return fail(c, 404, "not_found", "No such endpoint.");
  // Compare digests so the comparison does not depend on where the strings differ.
  if (await sha256Hex(c.req.header("X-Admin-Token") ?? "") !== await sha256Hex(c.env.ADMIN_TOKEN)) return fail(c, 401, "bad_token", "A valid X-Admin-Token header is required.");
  const db = d1(c.env.DB);
  return c.json({
    budget: await db.first("SELECT cap_nano, settled_nano, reserved_nano, kill FROM budget WHERE id = 1"),
    by_status: await db.all("SELECT status, COUNT(*) AS runs, COALESCE(SUM(reserved_nano), 0) AS reserved_nano, COALESCE(SUM(settled_nano), 0) AS settled_nano FROM ledger GROUP BY status ORDER BY status"),
    recent: await db.all("SELECT run_id, created_at, purpose, model, prompt_version, status, reserved_nano, settled_nano, input_tokens, output_tokens, stop_reason FROM ledger ORDER BY created_at DESC LIMIT 50"),
    key_configured: !!c.env.ANTHROPIC_API_KEY,
  });
});

/* ---------- session gate ---------- */

app.use("/api/*", async (c, next) => {
  if (c.req.path === "/api/demo/start" || c.req.path.startsWith("/api/admin/")) return next();
  const s = await readSession(c.env.SESSION_SECRET!, getCookie(c, COOKIE));
  if (!s) return fail(c, 401, "no_session", "No session. Start the sample to continue.");
  const db = d1(c.env.DB);
  // Role and membership come from the database on every request, not from the cookie alone.
  const m = await db.first<{ display_name: string; role: Session["role"]; kind: Session["kind"]; time_zone: string }>(
    "SELECT m.display_name, m.role, m.time_zone, w.kind FROM members m JOIN workspaces w ON w.id = m.workspace_id WHERE m.workspace_id = ? AND m.id = ?", s.ws, s.member);
  if (!m) return fail(c, 401, "no_session", "This sample workspace has expired. Start a new one.");
  c.set("s", { ...s, role: m.role, kind: m.kind, name: m.display_name, time_zone: m.time_zone, db });
  await next();
});

const mode = (c: C) => (c.var.s.kind === "pilot" && c.env.ANTHROPIC_API_KEY ? "live" : "recorded");

app.post("/api/demo/reset", async (c) => {
  const s = c.var.s;
  if (s.kind !== "demo") return fail(c, 403, "not_demo", "Only a sample workspace can be reset.");
  const counts = await seedDemo(s.db, s.ws);
  await audit(s, "demo.reset", s.ws);
  return c.json({ workspace_id: s.ws, counts });
});

// Lets a visitor try each role. Demo only: a pilot member's role is set by the owner, not chosen.
app.post("/api/demo/actor", async (c) => {
  const s = c.var.s;
  if (s.kind !== "demo") return fail(c, 403, "not_demo", "Only a sample workspace can switch actor.");
  const b = await body(c, z.object({ member_id: Id }));
  if (!b.ok) return b.res;
  const m = await s.db.first<{ id: string; display_name: string; role: Session["role"] }>("SELECT id, display_name, role FROM members WHERE workspace_id = ? AND id = ?", s.ws, b.data.member_id);
  if (!m) return fail(c, 404, "not_found", "No such member in this workspace.");
  await startSession(c, { ws: s.ws, member: m.id, role: m.role, kind: "demo", exp: s.exp });
  await audit(s, "demo.actor", m.id);
  return c.json({ member: m });
});

/* ---------- reads ---------- */

app.get("/api/session", async (c) => {
  const s = c.var.s;
  const members = (await listMembers(s.db, s.ws)).map((m) => ({ id: m.id, display_name: m.display_name, title: m.title, role: m.role, plans_work: m.weekly_hours != null }));
  const w = await s.db.first<{ name: string; expires_at: string | null; today_date: string | null }>("SELECT name, expires_at, today_date FROM workspaces WHERE id = ?", s.ws);
  return c.json({ workspace: { id: s.ws, kind: s.kind, name: w?.name, expires_at: w?.expires_at, today: await todayFor(s.db, s.ws, s.time_zone), today_is_sample: w?.today_date != null },
    member: { id: s.member, display_name: s.name, role: s.role, time_zone: s.time_zone }, members, analysis_mode: mode(c), recorded_label: RECORDED_LABEL });
});

app.get("/api/opportunities", async (c) => {
  const s = c.var.s;
  return c.json(await feedView(s.db, s.ws, await todayFor(s.db, s.ws, s.time_zone)));
});

app.get("/api/opportunities/:id", async (c) => {
  const s = c.var.s, v = c.req.query("guidance_version");
  const view = await opportunityView(s.db, s.ws, c.req.param("id"), v ? Number(v) : undefined);
  return view ? c.json({ ...view, analysis_mode: mode(c) }) : fail(c, 404, "not_found", "No such opportunity in this workspace.");
});

app.get("/api/pursuits/:id/plan", async (c) => {
  const s = c.var.s, view = await planView(s.db, s.ws, c.req.param("id"), s);
  return view ? c.json(view) : fail(c, 404, "not_found", "No saved opportunity with that ID in this workspace.");
});

app.get("/api/pursuits/:id/materials", async (c) => {
  const s = c.var.s, view = await materialsView(s.db, s.ws, c.req.param("id"), s);
  return view ? c.json(view) : fail(c, 404, "not_found", "No saved opportunity with that ID in this workspace.");
});

app.get("/api/org", async (c) => {
  const s = c.var.s;
  return c.json({ profile: await s.db.first("SELECT legal_name, entity_type, principal_office, service_area, ages_served, staff, summary, version FROM org_profile WHERE workspace_id = ?", s.ws),
    evidence: await s.db.all("SELECT id, kind, title, body FROM evidence_items WHERE workspace_id = ? ORDER BY id LIMIT 100", s.ws) });
});

app.get("/api/audit", async (c) => {
  const s = c.var.s;
  return c.json({ events: await s.db.all(
    `SELECT a.id, a.at, a.action, a.subject, a.detail, COALESCE(m.display_name, a.actor) AS actor_name FROM audit_events a
     LEFT JOIN members m ON m.workspace_id = a.workspace_id AND m.id = a.actor WHERE a.workspace_id = ? ORDER BY a.id DESC LIMIT 50`, s.ws) });
});

app.get("/api/usage", async (c) => {
  const s = c.var.s;
  const jobs = await s.db.all("SELECT id, kind, status, mode, input, error, created_at, updated_at FROM jobs WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 50", s.ws);
  // Ledger rows carry the workspace as a run ID prefix; recorded runs never reach the ledger.
  const calls = await s.db.first("SELECT COUNT(*) AS runs, COALESCE(SUM(settled_nano), 0) AS settled_nano, COALESCE(SUM(input_tokens), 0) AS input_tokens, COALESCE(SUM(output_tokens), 0) AS output_tokens FROM ledger WHERE run_id LIKE ? || ':%'", s.ws);
  // A workspace sees its own runs and whether live review is available to it. Product-wide budget figures are operator only.
  return c.json({ analysis_mode: mode(c), live_available: mode(c) === "live", jobs, calls });
});

/* ---------- mutations: role check, optimistic concurrency, audit ---------- */

const denied = (c: C) => fail(c, 403, "forbidden", `${c.var.s.name} has the ${c.var.s.role} role, which can read but not change this workspace.`);
const conflict = (c: C, current: number | null) => fail(c, 409, "version_conflict", "Someone else changed this first. Reload it and try again.", { current_version: current });

// "Check for updates": runs the importer seam against a source. Only the bundled synthetic snapshot is connected.
app.post("/api/sources/:source/refresh", async (c) => {
  const s = c.var.s, source = c.req.param("source");
  if (!canEdit(s)) return denied(c);
  if (source !== "synthetic" && source !== "grants.gov") return fail(c, 404, "not_found", "No such source.");
  const r = await refreshSource(s.db, s.ws, source);
  await audit(s, r.ok ? "source.refresh" : "source.refresh_failed", source, { imported: r.imported });
  // The failed attempt is stored, so the feed shows the failed-refresh state after this response.
  if (!r.ok) return fail(c, 503, "refresh_unavailable", "Grants.gov is not connected in this build. The attempt was recorded; the sample snapshot is unaffected.");
  return c.json({ source, imported: r.imported });
});

app.patch("/api/pursuits/:id", async (c) => {
  const s = c.var.s, id = c.req.param("id");
  if (!canEdit(s)) return denied(c);
  const b = await body(c, z.object({
    version: Version,
    grant_requested_cents: z.number().int().min(0).max(100_000_000_000).optional(),
    match_percent_bp: z.number().int().min(0).max(9999).optional(),
    match_basis: z.enum(["unconfirmed", "none", "total_project_cost", "grant_amount"]).optional(),
    match_basis_note: z.string().trim().min(3).max(200).optional(),
    fit_score: z.number().int().min(0).max(100).nullable().optional(), fit_note: z.string().trim().max(300).nullable().optional(),
    readiness: z.enum(["ready", "stretched", "not_ready"]).nullable().optional(), readiness_note: z.string().trim().max(300).nullable().optional(),
  }).refine((v) => Object.keys(v).length > 1, "Send at least one field to change.")
    // Confirming a basis is a reviewer's statement, so it must say where the answer came from.
    .refine((v) => !(v.match_basis === "total_project_cost" || v.match_basis === "grant_amount") || !!v.match_basis_note, { path: ["match_basis_note"], message: "Say where the funder's answer on the basis came from." }));
  if (!b.ok) return b.res;
  const cur = await getPursuit(s.db, s.ws, id);
  if (!cur) return fail(c, 404, "not_found", "No saved opportunity with that ID in this workspace.");
  const { version, ...patch } = b.data;
  const set = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
  const next = { ...cur, ...set } as typeof cur;
  if (next.match_basis === "unconfirmed" || next.match_basis === "none") next.match_basis_note = null;   // a note belongs to a confirmed basis only
  const changed = await s.db.run(
    `UPDATE pursuits SET grant_requested_cents = ?, match_percent_bp = ?, match_basis = ?, match_basis_note = ?, fit_score = ?, fit_note = ?, readiness = ?, readiness_note = ?, version = version + 1
     WHERE workspace_id = ? AND external_id = ? AND version = ?`,
    next.grant_requested_cents, next.match_percent_bp, next.match_basis, next.match_basis_note, next.fit_score, next.fit_note, next.readiness, next.readiness_note, s.ws, id, version);
  if (changed !== 1) return conflict(c, cur.version);
  await audit(s, "pursuit.update", id, Object.fromEntries(Object.keys(set).map((k) => [k, { from: (cur as Record<string, unknown>)[k], to: (next as Record<string, unknown>)[k] }])));
  return c.json({ opportunity: await opportunityView(s.db, s.ws, id) });
});

// Moving the deadline recomputes every task that is stored as an offset. The response is the whole recomputed plan.
app.put("/api/pursuits/:id/deadline", async (c) => {
  const s = c.var.s, id = c.req.param("id");
  if (!canEdit(s)) return denied(c);
  const b = await body(c, z.object({ version: Version, date: DateOnly, confirmed: z.boolean().optional() }));
  if (!b.ok) return b.res;
  const view = await planView(s.db, s.ws, id, s);
  if (!view) return fail(c, 404, "not_found", "No saved opportunity with that ID in this workspace.");
  if (b.data.date < view.range.min || b.data.date > view.range.max)
    return fail(c, 422, "out_of_range", `The planner covers ${fmtDate(view.range.min, true)} to ${fmtDate(view.range.max, true)}. Choose a date inside it.`, { range: view.range });
  const cur = { date: view.plan.deadline, confirmed: view.plan.confirmed };
  const next = nextDeadline(cur, view.published, b.data);
  // Landing on the funder's published date means the plan has taken that notice version's date.
  const changed = await s.db.run(
    `UPDATE pursuits SET plan_deadline_date = ?1, plan_deadline_confirmed = ?2, plan_source_version = CASE WHEN ?1 = ?3 THEN ?4 ELSE plan_source_version END, version = version + 1
     WHERE workspace_id = ?5 AND external_id = ?6 AND version = ?7`,
    next.date, next.confirmed ? 1 : 0, view.published.date, view.published.version, s.ws, id, b.data.version);
  if (changed !== 1) return conflict(c, view.pursuit_version);
  const after = (await planView(s.db, s.ws, id, s))!;
  await audit(s, "deadline.move", id, { from: cur, to: next, counts: after.plan.counts });
  return c.json({ plan: after });
});

app.put("/api/tasks/:id/owner", async (c) => {
  const s = c.var.s, id = c.req.param("id");
  if (!canEdit(s)) return denied(c);
  const b = await body(c, z.object({ version: Version, member_id: Id.nullable() }));
  if (!b.ok) return b.res;
  const t = await s.db.first<{ external_id: string; owner_id: string | null; version: number; title: string }>("SELECT external_id, owner_id, version, title FROM tasks WHERE workspace_id = ? AND id = ?", s.ws, id);
  if (!t) return fail(c, 404, "not_found", "No such task in this workspace.");
  if (b.data.member_id && !(await s.db.first("SELECT 1 AS x FROM members WHERE workspace_id = ? AND id = ? AND weekly_hours IS NOT NULL", s.ws, b.data.member_id)))
    return fail(c, 422, "unknown_member", "That person does not take planned work in this workspace.");
  const changed = await s.db.run("UPDATE tasks SET owner_id = ?, version = version + 1 WHERE workspace_id = ? AND id = ? AND version = ?", b.data.member_id, s.ws, id, b.data.version);
  if (changed !== 1) return conflict(c, t.version);
  await audit(s, "task.assign", id, { title: t.title, from: t.owner_id, to: b.data.member_id });
  return c.json({ plan: await planView(s.db, s.ws, t.external_id, s) });
});

// A decision is a new immutable record every time. Pursue is refused on an eligibility conflict; the fit score is not consulted.
app.post("/api/pursuits/:id/decision", async (c) => {
  const s = c.var.s, id = c.req.param("id");
  if (!canEdit(s)) return denied(c);
  const b = await body(c, z.object({ idempotency_key: Key, version: Version, decision: z.enum(["pursue", "pass", "undecided"]), reason: z.string().trim().max(500).nullable().optional() }));
  if (!b.ok) return b.res;
  const had = await s.db.first<{ id: string; decided_at: string }>("SELECT id, decided_at FROM decisions WHERE workspace_id = ? AND id = ?", s.ws, b.data.idempotency_key);
  if (had) return c.json({ id: had.id, decided_at: had.decided_at, reused: true, opportunity: await opportunityView(s.db, s.ws, id) });
  const view = await opportunityView(s.db, s.ws, id);
  if (!view?.pursuit) return fail(c, 404, "not_found", "No saved opportunity with that ID in this workspace.");
  if (b.data.decision === "pursue" && view.pursue_blocked) return fail(c, 422, view.pursue_blocked.code, view.pursue_blocked.message);
  const changed = await s.db.run("UPDATE pursuits SET decision = ?, version = version + 1 WHERE workspace_id = ? AND external_id = ? AND version = ?", b.data.decision, s.ws, id, b.data.version);
  if (changed !== 1) return conflict(c, view.pursuit.version);
  const t = now();
  const snap = await buildDecision(s.db, s.ws, id, s, b.data.decision, b.data.reason ?? null, s.member, t);
  await s.db.run("INSERT INTO decisions (workspace_id, id, external_id, opp_version, decision, decided_by, decided_at, snapshot) VALUES (?,?,?,?,?,?,?,?)",
    s.ws, b.data.idempotency_key, id, view.current.version, b.data.decision, s.member, t, JSON.stringify(snap));
  await audit(s, "decision.record", id, { decision: b.data.decision, record: b.data.idempotency_key, eligibility: view.eligibility.state, match: view.match?.status });
  return c.json({ id: b.data.idempotency_key, decided_at: t, reused: false, opportunity: await opportunityView(s.db, s.ws, id) }, 201);
});

app.get("/api/decisions", async (c) => {
  const s = c.var.s;
  const rows = await s.db.all<{ id: string; external_id: string; opp_version: number; decision: string; decided_at: string; snapshot: string }>(
    "SELECT id, external_id, opp_version, decision, decided_at, snapshot FROM decisions WHERE workspace_id = ? ORDER BY decided_at DESC, rowid DESC LIMIT 50", s.ws);
  return c.json({ decisions: rows.map(({ snapshot, ...r }) => ({ ...r, snapshot: JSON.parse(snapshot) as DecisionSnapshot })) });
});

/* ---------- eligibility review job ---------- */

app.post("/api/opportunities/:id/versions/:v/review", async (c) => {
  const s = c.var.s, id = c.req.param("id"), v = Number(c.req.param("v"));
  if (!canEdit(s)) return denied(c);
  const b = await body(c, z.object({ idempotency_key: Key }));
  if (!b.ok) return b.res;
  const input = JSON.stringify({ external_id: id, version: v });
  // The same key, or any run still in flight for this version, returns the existing job.
  const existing = await getJob(s.db, s.ws, b.data.idempotency_key)
    ?? await s.db.first<{ id: string }>("SELECT id, kind, status, mode, input, error, result, created_at, updated_at FROM jobs WHERE workspace_id = ? AND status IN ('queued','running') AND input = ?", s.ws, input);
  if (existing) {
    // A queued job whose first request died is picked up here; runJob ignores anything not queued.
    try { c.executionCtx.waitUntil(runJob(s.db, c.env, s.ws, existing.id)); } catch { /* tests: jobs run inline */ }
    return c.json({ job: existing, reused: true });
  }
  if (!Number.isInteger(v) || !(await s.db.first("SELECT 1 AS x FROM opportunities WHERE workspace_id = ? AND external_id = ? AND version = ?", s.ws, id, v)))
    return fail(c, 404, "not_found", "No such opportunity version in this workspace.");
  const m = mode(c);
  if (m === "recorded" && !recordedFor(id, v)) return fail(c, 422, "no_recording", "No recorded example exists for this version, and live review is not available in this workspace.");
  const t = now();
  await s.db.run("INSERT OR IGNORE INTO jobs (workspace_id, id, kind, status, input, mode, created_at, updated_at) VALUES (?, ?, 'eligibility', 'queued', ?, ?, ?, ?)", s.ws, b.data.idempotency_key, input, m, t, t);
  await audit(s, "job.create", b.data.idempotency_key, { external_id: id, version: v, mode: m });
  const work = runJob(s.db, c.env, s.ws, b.data.idempotency_key);
  let background = true;
  try { c.executionCtx.waitUntil(work); } catch { background = false; }   // no execution context outside the Workers runtime
  if (!background) await work;
  return c.json({ job: await getJob(s.db, s.ws, b.data.idempotency_key), reused: false }, 202);
});

app.get("/api/jobs/:id", async (c) => {
  const job = await getJob(c.var.s.db, c.var.s.ws, c.req.param("id"));
  return job ? c.json({ job }) : fail(c, 404, "not_found", "No such job in this workspace.");
});

app.post("/api/jobs/:id/cancel", async (c) => {
  const s = c.var.s, id = c.req.param("id");
  if (!canEdit(s)) return denied(c);
  const job = await getJob(s.db, s.ws, id);
  if (!job) return fail(c, 404, "not_found", "No such job in this workspace.");
  const changed = await s.db.run("UPDATE jobs SET status = 'cancelled', updated_at = ? WHERE workspace_id = ? AND id = ? AND status IN ('queued','running')", now(), s.ws, id);
  if (changed !== 1) return fail(c, 409, "already_finished", `This job is already ${job.status}.`);
  await audit(s, "job.cancel", id);
  return c.json({ job: await getJob(s.db, s.ws, id) });
});

/* ---------- export: immutable snapshots of the checklist and the calendar ---------- */

const exportRow = (s: Who, id: string) => s.db.first<{ id: string; external_id: string; opp_version: number; created_at: string; snapshot: string }>(
  "SELECT id, external_id, opp_version, created_at, snapshot FROM exports WHERE workspace_id = ? AND id = ?", s.ws, id);

app.post("/api/exports", async (c) => {
  const s = c.var.s;
  if (!canEdit(s)) return denied(c);
  const b = await body(c, z.object({ idempotency_key: Key, external_id: Id }));
  if (!b.ok) return b.res;
  const had = await exportRow(s, b.data.idempotency_key);
  if (had) return c.json({ id: had.id, created_at: had.created_at, reused: true });
  const t = now();
  const snap = await buildExport(s.db, s.ws, b.data.external_id, s, s.member, t, s.kind === "demo");
  if (!snap) return fail(c, 404, "not_found", "No saved opportunity with that ID in this workspace.");
  await s.db.run("INSERT OR IGNORE INTO exports (workspace_id, id, external_id, opp_version, created_by, created_at, snapshot) VALUES (?,?,?,?,?,?,?)",
    s.ws, b.data.idempotency_key, b.data.external_id, snap.opportunity.version, s.member, t, JSON.stringify(snap));
  await audit(s, "export.create", b.data.idempotency_key, { ...snap.summary, deadline: snap.deadline });
  return c.json({ id: b.data.idempotency_key, created_at: t, reused: false }, 201);
});

app.get("/api/exports", async (c) => {
  const s = c.var.s;
  const rows = await s.db.all<{ id: string; external_id: string; opp_version: number; created_at: string; snapshot: string }>(
    "SELECT id, external_id, opp_version, created_at, snapshot FROM exports WHERE workspace_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 50", s.ws);
  return c.json({ exports: rows.map(({ snapshot, ...r }) => { const p = JSON.parse(snapshot) as ExportSnapshot; return { ...r, created_by: p.created_by, deadline: p.deadline, summary: p.summary, title: p.opportunity.title }; }) });
});

app.get("/api/exports/:id", async (c) => {
  const e = await exportRow(c.var.s, c.req.param("id"));
  return e ? c.json({ id: e.id, created_at: e.created_at, snapshot: JSON.parse(e.snapshot) }) : fail(c, 404, "not_found", "No such export in this workspace.");
});

const fileName = (e: { external_id: string; opp_version: number; id: string }, ext: string) => `granttrack-${e.external_id}-v${e.opp_version}-${e.id.slice(0, 8)}.${ext}`;

app.get("/api/exports/:id/csv", async (c) => {
  const e = await exportRow(c.var.s, c.req.param("id"));
  if (!e) return fail(c, 404, "not_found", "No such export in this workspace.");
  return c.body(exportCsv(JSON.parse(e.snapshot)), 200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${fileName(e, "csv")}"` });
});

app.get("/api/exports/:id/ics", async (c) => {
  const e = await exportRow(c.var.s, c.req.param("id"));
  if (!e) return fail(c, 404, "not_found", "No such export in this workspace.");
  return c.body(exportIcs(JSON.parse(e.snapshot)), 200, { "Content-Type": "text/calendar; charset=utf-8", "Content-Disposition": `attachment; filename="${fileName(e, "ics")}"` });
});

app.all("/api/*", (c) => fail(c, 404, "not_found", "No such endpoint."));

// App shell: known routes get it with 200, everything else gets the same shell with a real 404 status.
app.get("*", async (c) => {
  const shell = await c.env.ASSETS.fetch(new URL("/", c.req.url));
  const known = APP_ROUTES.test(new URL(c.req.url).pathname);
  return new Response(shell.body, { status: known ? 200 : 404, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache", "Content-Security-Policy": CSP, ...HEADERS } });
});

export default app;
