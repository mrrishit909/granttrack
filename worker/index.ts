// HTTP surface: same-origin /api/* plus the app shell. Contract: docs/API.md.
// Every handler below the session gate reads c.var.s and scopes its SQL by s.ws.
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { d1, newId, readSession, sha256Hex, signSession, type Session } from "./lib";
import { MAX_PILOT_NOTICES, RECORDED_LABEL, createPastedNotice, buildDecision, buildExport, exportCsv, exportIcs, feedView, getJob, getPursuit, listMembers, materialsView, opportunityView, planView, recordedFor, refreshSource,
  runJob, savePursuit, seedDemo, sweepStalled, todayFor, wipeWorkspace, type DecisionSnapshot, type ExportSnapshot, type Sql } from "./domain";
import { MAX_MATCH_BP, MAX_SECTIONS, fmtDate, isDateOnly, nextDeadline, splitGuidance } from "./rules";
import { pricesStale } from "./meter";
import { EvalBody, runEval } from "./eval";

type Env = { ADMIN_TOKEN?: string; DB: D1Database; ASSETS: { fetch(req: Request | URL | string): Promise<Response> }; SESSION_SECRET?: string; ANTHROPIC_API_KEY?: string; CLAUDE_MODEL?: string };
type Who = Session & { name: string; time_zone: string; db: Sql };
type App = { Bindings: Env; Variables: { s: Who } };
type C = Context<App>;

const COOKIE = "gt_session";
const DEMO_TTL_MS = 24 * 3600 * 1000;
const MAX_DEMO_WORKSPACES = 400;   // refuse new demos beyond this until old ones expire
const MAX_BODY = 16 * 1024;
const MAX_NOTICE_BODY = 96 * 1024;  // only for POST /api/opportunities, which carries pasted guidance text
const MAX_GUIDANCE_CHARS = 60_000;
const PILOT_TTL_MS = 7 * 24 * 3600 * 1000;
const APP_ROUTES = /^\/(|pricing|walkthrough|login|season|notices|checklist|records|organization|checklist\/print\/[A-Za-z0-9_-]{1,64})$/;
const INDEXABLE = /^\/(|pricing|walkthrough)$/;   // marketing routes only; everything else carries X-Robots-Tag: noindex
const CSP = "default-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";
const HEADERS = { "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin", "X-Frame-Options": "DENY" };

const fail = (c: C, status: 400 | 401 | 403 | 404 | 409 | 413 | 422 | 429 | 500 | 503, code: string, message: string, extra: object = {}) =>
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
const limit = (maxSize: number) => bodyLimit({ maxSize, onError: (c) => c.json({ error: { code: "too_large", message: `The request body is larger than ${maxSize / 1024} KB.` } }, 413) });
const small = limit(MAX_BODY), notice = limit(MAX_NOTICE_BODY);
app.use("/api/*", (c, next) => (c.req.method === "POST" && c.req.path === "/api/opportunities" ? notice : small)(c, next));

// Fixed-window rate limit for public endpoints. One row per key; the window restarts when it has passed.
async function allow(db: Sql, key: string, max: number, windowSec: number): Promise<boolean> {
  const t = Math.floor(Date.now() / 1000);
  await db.run(`INSERT INTO rate_limits (key, window_start, count) VALUES (?1, ?2, 1) ON CONFLICT(key) DO UPDATE SET
    count = CASE WHEN window_start + ?3 <= ?2 THEN 1 ELSE count + 1 END, window_start = CASE WHEN window_start + ?3 <= ?2 THEN ?2 ELSE window_start END`, key, t, windowSec);
  return ((await db.first<{ count: number }>("SELECT count FROM rate_limits WHERE key = ?", key))?.count ?? 0) <= max;
}
const ip = (c: C) => c.req.header("CF-Connecting-IP") ?? "local";
const sameText = (a: string, b: string) => { let d = a.length ^ b.length; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ (b.charCodeAt(i) || 0); return d === 0; };
app.use("/api/*", async (c, next) => {
  if (!c.env.SESSION_SECRET) return fail(c, 500, "not_configured", "SESSION_SECRET is not set on the server.");
  if (c.req.method !== "GET") {
    // Cookie auth: refuse cross-site writes outright.
    const origin = c.req.header("Origin");
    if (origin && new URL(origin).host !== new URL(c.req.url).host) return fail(c, 403, "cross_origin", "Cross-site requests are not accepted.");
  }
  await next();
  c.header("Cache-Control", "no-store");
  c.header("X-Robots-Tag", "noindex, nofollow");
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

/* ---------- pilot sign-in ---------- */

// Invite codes are stored as SHA-256 hashes. Unknown workspace and wrong code get the same answer. The code is never logged or put in a URL.
app.post("/api/login", async (c) => {
  const b = await body(c, z.object({ workspace_id: z.string().trim().min(1).max(64), invite_code: z.string().trim().min(8).max(128) }));
  if (!b.ok) return b.res;
  const db = d1(c.env.DB);
  if (!(await allow(db, `login:${ip(c)}:${b.data.workspace_id}`, 5, 900))) return fail(c, 429, "rate_limited", "Too many sign-in attempts. Wait 15 minutes and try again.");
  const members = await db.all<{ id: string; display_name: string; role: Session["role"]; invite_hash: string; time_zone: string | null }>(
    `SELECT m.id, m.display_name, m.role, m.invite_hash, o.time_zone FROM members m JOIN workspaces w ON w.id = m.workspace_id LEFT JOIN org_profile o ON o.workspace_id = m.workspace_id
     WHERE m.workspace_id = ? AND w.kind = 'pilot' AND m.invite_hash IS NOT NULL`, b.data.workspace_id);
  const given = await sha256Hex(b.data.invite_code);
  let m: (typeof members)[number] | undefined;
  for (const x of members) if (sameText(x.invite_hash, given)) m = x;   // every row is compared: no early exit
  if (!m) return fail(c, 401, "bad_login", "That workspace and invite code do not match.");
  const s: Session = { ws: b.data.workspace_id, member: m.id, role: m.role, kind: "pilot", exp: Date.now() + PILOT_TTL_MS };
  await startSession(c, s);
  await audit({ ...s, name: m.display_name, time_zone: m.time_zone ?? "UTC", db }, "auth.login", m.id);
  return c.json({ workspace_id: s.ws, member: { id: m.id, display_name: m.display_name, role: m.role } });
});

app.post("/api/logout", (c) => { deleteCookie(c, COOKIE, { path: "/" }); return c.json({ ok: true }); });

/* ---------- pilot interest: public write, no read route anywhere ---------- */

const PILOT_DAILY_CAP = 200;       // across everyone, per rolling 24 hours
app.post("/api/pilot-interest", async (c) => {
  const b = await body(c, z.object({ email: z.string().trim().toLowerCase().max(200).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "Enter an email address."), organisation: z.string().trim().min(2).max(200),
    note: z.string().trim().max(500).optional(), consent: z.literal(true, "Consent is required to store your details.") }));
  if (!b.ok) return b.res;
  const db = d1(c.env.DB), since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  // The same address within a day is acknowledged without a second row, so repeating the form cannot fill the table.
  if (await db.first("SELECT 1 AS x FROM pilot_interest WHERE email = ? AND at > ?", b.data.email, since)) return c.json({ received: true });
  const n = await db.first<{ n: number }>("SELECT COUNT(*) AS n FROM pilot_interest WHERE at > ?", since);
  if ((n?.n ?? 0) >= PILOT_DAILY_CAP) return c.json({ error: { code: "try_later", message: "The pilot list is not taking new entries right now. Please try again tomorrow." } }, 429);
  await db.run("INSERT INTO pilot_interest (at, email, organisation, note, consent) VALUES (?,?,?,?,1)", now(), b.data.email, b.data.organisation, b.data.note || null);
  return c.json({ received: true }, 201);
});

/* ---------- operator only: the product-wide spend ledger ---------- */

// Not part of any workspace and never linked from the app. Disabled (404) unless ADMIN_TOKEN is set as a secret.
async function notOperator(c: C): Promise<Response | null> {
  if (!c.env.ADMIN_TOKEN) return fail(c, 404, "not_found", "No such endpoint.");
  // Compare digests so the comparison does not depend on where the strings differ.
  if (await sha256Hex(c.req.header("X-Admin-Token") ?? "") !== await sha256Hex(c.env.ADMIN_TOKEN)) return fail(c, 401, "bad_token", "A valid X-Admin-Token header is required.");
  return null;
}

app.get("/api/admin/ledger", async (c) => {
  const no = await notOperator(c);
  if (no) return no;
  const db = d1(c.env.DB);
  return c.json({
    budget: await db.first("SELECT cap_nano, settled_nano, reserved_nano, kill FROM budget WHERE id = 1"),
    by_status: await db.all("SELECT status, COUNT(*) AS runs, COALESCE(SUM(reserved_nano), 0) AS reserved_nano, COALESCE(SUM(settled_nano), 0) AS settled_nano FROM ledger GROUP BY status ORDER BY status"),
    recent: await db.all("SELECT run_id, created_at, purpose, model, prompt_version, status, reserved_nano, settled_nano, input_tokens, output_tokens, stop_reason FROM ledger ORDER BY created_at DESC LIMIT 50"),
    key_configured: !!c.env.ANTHROPIC_API_KEY,
  });
});

// Runs one labeled evaluation case through the same metered call and validation as the live review job, and stores
// nothing but the ledger row. Never linked from the app. A paid call: the ledger cap and kill switch apply as everywhere.
app.post("/api/admin/eval", async (c) => {
  const no = await notOperator(c);
  if (no) return no;
  const b = await body(c, EvalBody);
  if (!b.ok) return b.res;
  const r = await runEval(c.env, d1(c.env.DB), b.data);
  return c.json(r.body, r.status);
});

/* ---------- session gate ---------- */

app.use("/api/*", async (c, next) => {
  if (/^\/api\/(demo\/start|login|logout|pilot-interest|admin\/)/.test(c.req.path)) return next();
  const s = await readSession(c.env.SESSION_SECRET!, getCookie(c, COOKIE));
  if (!s) return fail(c, 401, "no_session", "No session. Start the sample to continue.");
  const db = d1(c.env.DB);
  // Role and membership come from the database on every request, not from the cookie alone.
  const m = await db.first<{ display_name: string; role: Session["role"]; kind: Session["kind"]; time_zone: string }>(
    `SELECT m.display_name, m.role, w.kind, COALESCE(o.time_zone, 'UTC') AS time_zone FROM members m JOIN workspaces w ON w.id = m.workspace_id
     LEFT JOIN org_profile o ON o.workspace_id = m.workspace_id WHERE m.workspace_id = ? AND m.id = ?`, s.ws, s.member);
  if (!m) return fail(c, 401, "no_session", "This sample workspace has expired. Start a new one.");
  c.set("s", { ...s, role: m.role, kind: m.kind, name: m.display_name, time_zone: m.time_zone, db });
  await next();
});

// A pilot workspace always reviews live; the public sample is always recorded, whatever is bound to the deployment.
const mode = (c: C) => (c.var.s.kind === "pilot" ? "live" : "recorded");
const LIVE_OFF: Record<string, string> = {
  demo: "The sample replays a recorded example. It never makes a paid call.",
  no_key: "Live review is off: no Claude API key is bound to this deployment.",
  kill_switch: "Live review is off: the operator has switched off paid calls.",
  cap_reached: "Live review is off: the product's spending cap has been reached.",
  stale_prices: "Live review is off: the pinned price table is too old and must be rechecked before any paid call.",
  ledger_unavailable: "Live review is off: the spend ledger could not be read.",
};
// Whether a paid review could be sent right now, and if not, the exact reason. Read before every live run and shown on screen.
async function liveState(c: C): Promise<{ available: boolean; reason: string | null; message: string | null; model: string | null }> {
  const off = (reason: string) => ({ available: false, reason, message: LIVE_OFF[reason]!, model: null });
  if (c.var.s.kind !== "pilot") return off("demo");
  if (!c.env.ANTHROPIC_API_KEY) return off("no_key");
  if (pricesStale()) return off("stale_prices");
  const b = await c.var.s.db.first<{ cap_nano: number; settled_nano: number; reserved_nano: number; kill: number }>("SELECT cap_nano, settled_nano, reserved_nano, kill FROM budget WHERE id = 1").catch(() => null);
  if (!b) return off("ledger_unavailable");
  if (b.kill) return off("kill_switch");
  if (b.settled_nano + b.reserved_nano >= b.cap_nano) return off("cap_reached");
  return { available: true, reason: null, message: null, model: c.env.CLAUDE_MODEL ?? "claude-haiku-5-5" };
}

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
  return c.json({ workspace: { id: s.ws, kind: s.kind, name: w?.name, expires_at: w?.expires_at, today: await todayFor(s.db, s.ws, s.time_zone), today_is_sample: w?.today_date != null, time_zone: s.time_zone },
    member: { id: s.member, display_name: s.name, role: s.role }, members, analysis_mode: mode(c), live: await liveState(c), recorded_label: RECORDED_LABEL });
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
  return c.json({ profile: await s.db.first("SELECT legal_name, entity_type, principal_office, service_area, ages_served, staff, summary, time_zone, version FROM org_profile WHERE workspace_id = ?", s.ws),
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
  return c.json({ analysis_mode: mode(c), live_available: (await liveState(c)).available, jobs, calls });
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
    match_percent_bp: z.number().int().min(0).max(MAX_MATCH_BP).optional(),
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
  if (next.match_basis === "total_project_cost" && next.match_percent_bp >= 10_000)
    return fail(c, 422, "impossible_basis", "A match measured on total project cost must be under 100 percent. 100 percent or more only makes sense as a percent of the grant amount.");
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

/* ---------- editing: tasks, checklist items, match lines, organization profile ---------- */

const Tri = z.boolean().nullable();
const Text = (max: number) => z.string().trim().min(2).max(max);
const changes = (cur: object, set: object) => Object.fromEntries(Object.keys(set).map((k) => [k, { from: (cur as Record<string, unknown>)[k], to: (set as Record<string, unknown>)[k] }]));
const defined = <T extends object>(o: T) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

// A task is an offset from the deadline or a fixed date, never both. Changing which one it is goes through "schedule".
app.patch("/api/tasks/:id", async (c) => {
  const s = c.var.s, id = c.req.param("id");
  if (!canEdit(s)) return denied(c);
  const b = await body(c, z.object({ version: Version, title: Text(200).optional(), hours: z.number().int().min(1).max(80).optional(), owner_id: Id.nullable().optional(),
    schedule: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("offset"), offset_days: z.number().int().min(-60).max(365) }),
      z.object({ kind: z.literal("fixed"), fixed_date: DateOnly, fixed_status: z.enum(["confirmed", "tentative"]) })]).optional(),
  }).refine((v) => Object.keys(v).length > 1, "Send at least one field to change."));
  if (!b.ok) return b.res;
  type T = { external_id: string; title: string; hours: number; owner_id: string | null; offset_days: number | null; fixed_date: string | null; fixed_status: string | null; version: number };
  const cur = await s.db.first<T>("SELECT external_id, title, hours, owner_id, offset_days, fixed_date, fixed_status, version FROM tasks WHERE workspace_id = ? AND id = ?", s.ws, id);
  if (!cur) return fail(c, 404, "not_found", "No such task in this workspace.");
  const { version, schedule, ...rest } = b.data;
  if (rest.owner_id && !(await s.db.first("SELECT 1 AS x FROM members WHERE workspace_id = ? AND id = ? AND weekly_hours IS NOT NULL", s.ws, rest.owner_id)))
    return fail(c, 422, "unknown_member", "That person does not take planned work in this workspace.");
  const set = { ...defined(rest), ...(schedule?.kind === "offset" ? { offset_days: schedule.offset_days, fixed_date: null, fixed_status: null }
    : schedule ? { offset_days: null, fixed_date: schedule.fixed_date, fixed_status: schedule.fixed_status } : {}) };
  const next = { ...cur, ...set } as T;
  const changed = await s.db.run("UPDATE tasks SET title = ?, hours = ?, owner_id = ?, offset_days = ?, fixed_date = ?, fixed_status = ?, version = version + 1 WHERE workspace_id = ? AND id = ? AND version = ?",
    next.title, next.hours, next.owner_id, next.offset_days, next.fixed_date, next.fixed_status, s.ws, id, version);
  if (changed !== 1) return conflict(c, cur.version);
  await audit(s, "task.update", id, changes(cur, set));
  return c.json({ plan: await planView(s.db, s.ws, cur.external_id, s) });
});

app.patch("/api/materials/:id", async (c) => {
  const s = c.var.s, id = c.req.param("id");
  if (!canEdit(s)) return denied(c);
  const b = await body(c, z.object({ version: Version, title: Text(200).optional(), kind: Text(40).optional(), status: z.enum(["missing", "requested", "drafting", "in_hand"]).optional() })
    .refine((v) => Object.keys(v).length > 1, "Send at least one field to change."));
  if (!b.ok) return b.res;
  const cur = await s.db.first<{ external_id: string; title: string; kind: string; status: string; version: number }>("SELECT external_id, title, kind, status, version FROM materials WHERE workspace_id = ? AND id = ?", s.ws, id);
  if (!cur) return fail(c, 404, "not_found", "No such checklist item in this workspace.");
  const { version, ...rest } = b.data, set = defined(rest), next = { ...cur, ...set };
  const changed = await s.db.run("UPDATE materials SET title = ?, kind = ?, status = ?, version = version + 1 WHERE workspace_id = ? AND id = ? AND version = ?", next.title, next.kind, next.status, s.ws, id, version);
  if (changed !== 1) return conflict(c, cur.version);
  await audit(s, "material.update", id, changes(cur, set));
  return c.json({ materials: await materialsView(s.db, s.ws, cur.external_id, s) });
});

// The three 2 CFR 200.306(b) checks are reviewer statements: true, false, or null for "not confirmed yet". Code counts the line from them.
app.patch("/api/match-lines/:id", async (c) => {
  const s = c.var.s, id = c.req.param("id");
  if (!canEdit(s)) return denied(c);
  const b = await body(c, z.object({ version: Version, label: Text(200).optional(), amount_cents: z.number().int().min(0).max(100_000_000_000).optional(), note: z.string().trim().max(300).nullable().optional(),
    verifiable: Tri.optional(), not_other_federal: Tri.optional(), non_federal_source: Tri.optional() }).refine((v) => Object.keys(v).length > 1, "Send at least one field to change."));
  if (!b.ok) return b.res;
  type L = { external_id: string; label: string; amount_cents: number; note: string | null; verifiable: number | null; not_other_federal: number | null; non_federal_source: number | null; version: number };
  const cur = await s.db.first<L>("SELECT external_id, label, amount_cents, note, verifiable, not_other_federal, non_federal_source, version FROM match_lines WHERE workspace_id = ? AND id = ?", s.ws, id);
  if (!cur) return fail(c, 404, "not_found", "No such match line in this workspace.");
  const { version, ...rest } = b.data;
  const set = Object.fromEntries(Object.entries(defined(rest)).map(([k, v]) => [k, typeof v === "boolean" ? Number(v) : v])), next = { ...cur, ...set } as L;
  const changed = await s.db.run("UPDATE match_lines SET label = ?, amount_cents = ?, note = ?, verifiable = ?, not_other_federal = ?, non_federal_source = ?, version = version + 1 WHERE workspace_id = ? AND id = ? AND version = ?",
    next.label, next.amount_cents, next.note, next.verifiable, next.not_other_federal, next.non_federal_source, s.ws, id, version);
  if (changed !== 1) return conflict(c, cur.version);
  await audit(s, "match_line.update", id, changes(cur, set));
  return c.json({ opportunity: await opportunityView(s.db, s.ws, cur.external_id) });
});

/* ---------- add and delete: tasks, checklist items, match lines ---------- */

const MAX_ROWS = 200;   // per saved opportunity, per table
const Schedule = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("offset"), offset_days: z.number().int().min(-60).max(365) }),
  z.object({ kind: z.literal("fixed"), fixed_date: DateOnly, fixed_status: z.enum(["confirmed", "tentative"]) })]);
const full = async (s: Who, table: string, id: string) => ((await s.db.first<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table} WHERE workspace_id = ? AND external_id = ?`, s.ws, id))?.n ?? 0) >= MAX_ROWS;
const tooMany = (c: C) => fail(c, 422, "limit_reached", `A saved opportunity holds at most ${MAX_ROWS} of these. Delete one first.`);
const noPursuit = (c: C) => fail(c, 404, "not_found", "No saved opportunity with that ID in this workspace.");
const isLane = (s: Who, member: string) => s.db.first("SELECT 1 AS x FROM members WHERE workspace_id = ? AND id = ? AND weekly_hours IS NOT NULL", s.ws, member);
// A delete names the version it saw, like any other change. The removed row goes into the audit log, so nothing vanishes without a trace.
async function remove(c: C, table: "tasks" | "materials" | "match_lines", action: string) {
  const s = c.var.s, id = c.req.param("id")!, version = Number(c.req.query("version"));
  if (!Number.isInteger(version) || version < 1) return { res: fail(c, 400, "bad_request", "Send the version you last read as ?version=.") };
  const cur = await s.db.first<Record<string, unknown> & { external_id: string; version: number }>(`SELECT * FROM ${table} WHERE workspace_id = ? AND id = ?`, s.ws, id);
  if (!cur) return { res: fail(c, 404, "not_found", "Nothing with that ID in this workspace.") };
  if (table === "tasks" && await s.db.first("SELECT 1 AS x FROM materials WHERE workspace_id = ? AND task_id = ?", s.ws, id))
    return { res: fail(c, 409, "in_use", "A checklist item is produced by this task. Delete that item, or keep the task.") };
  if (await s.db.run(`DELETE FROM ${table} WHERE workspace_id = ? AND id = ? AND version = ?`, s.ws, id, version) !== 1) return { res: conflict(c, cur.version) };
  const { workspace_id: _ws, ...row } = cur;
  await audit(s, action, id, { deleted: row });
  return { external_id: cur.external_id };
}

app.post("/api/pursuits/:id/tasks", async (c) => {
  const s = c.var.s, id = c.req.param("id");
  if (!canEdit(s)) return denied(c);
  const b = await body(c, z.object({ title: Text(200), hours: z.number().int().min(1).max(80), owner_id: Id.nullable().default(null), schedule: Schedule }));
  if (!b.ok) return b.res;
  if (!(await getPursuit(s.db, s.ws, id))) return noPursuit(c);
  if (b.data.owner_id && !(await isLane(s, b.data.owner_id))) return fail(c, 422, "unknown_member", "That person does not take planned work in this workspace.");
  if (await full(s, "tasks", id)) return tooMany(c);
  const sc = b.data.schedule, tid = newId("T");
  await s.db.run("INSERT INTO tasks (workspace_id, id, external_id, title, offset_days, fixed_date, fixed_status, hours, owner_id) VALUES (?,?,?,?,?,?,?,?,?)",
    s.ws, tid, id, b.data.title, sc.kind === "offset" ? sc.offset_days : null, sc.kind === "fixed" ? sc.fixed_date : null, sc.kind === "fixed" ? sc.fixed_status : null, b.data.hours, b.data.owner_id);
  await audit(s, "task.create", tid, b.data);
  return c.json({ id: tid, plan: await planView(s.db, s.ws, id, s) }, 201);
});
app.delete("/api/tasks/:id", async (c) => {
  if (!canEdit(c.var.s)) return denied(c);
  const r = await remove(c, "tasks", "task.delete");
  return "res" in r ? r.res : c.json({ plan: await planView(c.var.s.db, c.var.s.ws, r.external_id, c.var.s) });
});

app.post("/api/pursuits/:id/materials", async (c) => {
  const s = c.var.s, id = c.req.param("id");
  if (!canEdit(s)) return denied(c);
  const b = await body(c, z.object({ title: Text(200), kind: Text(40), status: z.enum(["missing", "requested", "drafting", "in_hand"]).default("missing"), task_id: Id }));
  if (!b.ok) return b.res;
  if (!(await getPursuit(s.db, s.ws, id))) return noPursuit(c);
  // Owner and due date come from a workback task, so a checklist item must name one of this opportunity's tasks.
  if (!(await s.db.first("SELECT 1 AS x FROM tasks WHERE workspace_id = ? AND id = ? AND external_id = ?", s.ws, b.data.task_id, id))) return fail(c, 422, "unknown_task", "Choose the workback task that produces this item.");
  if (await full(s, "materials", id)) return tooMany(c);
  const mid = newId("M");
  await s.db.run("INSERT INTO materials (workspace_id, id, external_id, task_id, kind, title, status) VALUES (?,?,?,?,?,?,?)", s.ws, mid, id, b.data.task_id, b.data.kind, b.data.title, b.data.status);
  await audit(s, "material.create", mid, b.data);
  return c.json({ id: mid, materials: await materialsView(s.db, s.ws, id, s) }, 201);
});
// The review's verified required materials become checklist rows, once each. They hang off the starter task that gathers
// attachments (its owner and date become theirs); a plan without that task gets a 422 and the person adds items by hand.
// Unverified items are never copied: their sentence was not found in the guidance.
app.post("/api/pursuits/:id/materials/from-review", async (c) => {
  const s = c.var.s, id = c.req.param("id");
  if (!canEdit(s)) return denied(c);
  if (!(await getPursuit(s.db, s.ws, id))) return noPursuit(c);
  const rv = await s.db.first<{ materials: string }>("SELECT materials FROM reviews WHERE workspace_id = ? AND external_id = ? ORDER BY opp_version DESC LIMIT 1", s.ws, id);
  if (!rv) return fail(c, 409, "not_reviewed", "Run the eligibility review first. It lists the materials the guidance asks for.");
  const task = await s.db.first<{ id: string }>("SELECT id FROM tasks WHERE workspace_id = ? AND external_id = ? AND title = 'Gather required attachments'", s.ws, id);
  if (!task) return fail(c, 422, "no_task", "This plan has no \"Gather required attachments\" task. Add the items by hand and choose the task that produces each.");
  const have = new Set((await s.db.all<{ title: string }>("SELECT title FROM materials WHERE workspace_id = ? AND external_id = ?", s.ws, id)).map((m) => m.title.toLowerCase()));
  const found = (JSON.parse(rv.materials) as { item: string; verified?: boolean; on_file?: boolean; evidence_id?: string | null }[]).filter((m) => m.verified && !have.has(m.item.trim().slice(0, 200).toLowerCase()));
  let added = 0;
  for (const m of found) {
    if (await full(s, "materials", id)) break;
    const mid = newId("M"), title = m.item.trim().slice(0, 200);
    await s.db.run("INSERT INTO materials (workspace_id, id, external_id, task_id, kind, title, status, evidence_id) VALUES (?,?,?,?,?,?,?,?)", s.ws, mid, id, task.id, "attachment", title, m.on_file ? "in_hand" : "missing", m.on_file ? m.evidence_id ?? null : null);
    have.add(title.toLowerCase());
    added++;
  }
  await audit(s, "material.from_review", id, { added });
  return c.json({ added, materials: await materialsView(s.db, s.ws, id, s) }, added ? 201 : 200);
});
app.delete("/api/materials/:id", async (c) => {
  if (!canEdit(c.var.s)) return denied(c);
  const r = await remove(c, "materials", "material.delete");
  return "res" in r ? r.res : c.json({ materials: await materialsView(c.var.s.db, c.var.s.ws, r.external_id, c.var.s) });
});

// A new match source starts with all three checks unconfirmed, so it is never counted until a reviewer says so.
app.post("/api/pursuits/:id/match-lines", async (c) => {
  const s = c.var.s, id = c.req.param("id");
  if (!canEdit(s)) return denied(c);
  const b = await body(c, z.object({ label: Text(200), amount_cents: z.number().int().min(0).max(100_000_000_000), source_kind: z.enum(["cash", "in_kind"]), note: z.string().trim().max(300).nullable().default(null) }));
  if (!b.ok) return b.res;
  if (!(await getPursuit(s.db, s.ws, id))) return noPursuit(c);
  if (await full(s, "match_lines", id)) return tooMany(c);
  const lid = newId("ML");
  await s.db.run("INSERT INTO match_lines (workspace_id, id, external_id, label, amount_cents, source_kind, note) VALUES (?,?,?,?,?,?,?)", s.ws, lid, id, b.data.label, b.data.amount_cents, b.data.source_kind, b.data.note);
  await audit(s, "match_line.create", lid, b.data);
  return c.json({ id: lid, opportunity: await opportunityView(s.db, s.ws, id) }, 201);
});
app.delete("/api/match-lines/:id", async (c) => {
  if (!canEdit(c.var.s)) return denied(c);
  const r = await remove(c, "match_lines", "match_line.delete");
  return "res" in r ? r.res : c.json({ opportunity: await opportunityView(c.var.s.db, c.var.s.ws, r.external_id) });
});

const validZone = (tz: string) => { try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; } };
app.patch("/api/org", async (c) => {
  const s = c.var.s;
  if (!canEdit(s)) return denied(c);
  const opt = (max: number) => z.string().trim().max(max).nullable().optional();
  const b = await body(c, z.object({ version: Version, legal_name: Text(200).optional(), entity_type: opt(120), principal_office: opt(200), service_area: opt(200), ages_served: opt(60), staff: opt(200), summary: opt(500),
    time_zone: z.string().max(64).refine(validZone, "Use an IANA time zone name such as America/Chicago.").optional() }).refine((v) => Object.keys(v).length > 1, "Send at least one field to change."));
  if (!b.ok) return b.res;
  type P = { legal_name: string; entity_type: string | null; principal_office: string | null; service_area: string | null; ages_served: string | null; staff: string | null; summary: string | null; time_zone: string; version: number };
  const cur = await s.db.first<P>("SELECT legal_name, entity_type, principal_office, service_area, ages_served, staff, summary, time_zone, version FROM org_profile WHERE workspace_id = ?", s.ws);
  if (!cur) return fail(c, 404, "not_found", "This workspace has no organization profile.");
  const { version, ...rest } = b.data, set = defined(rest), next = { ...cur, ...set } as P;
  const changed = await s.db.run("UPDATE org_profile SET legal_name = ?, entity_type = ?, principal_office = ?, service_area = ?, ages_served = ?, staff = ?, summary = ?, time_zone = ?, version = version + 1 WHERE workspace_id = ? AND version = ?",
    next.legal_name, next.entity_type, next.principal_office, next.service_area, next.ages_served, next.staff, next.summary, next.time_zone, s.ws, version);
  if (changed !== 1) return conflict(c, cur.version);
  await audit(s, "org.update", s.ws, changes(cur, set));
  return c.json({ profile: { ...next, version: cur.version + 1 } });
});

/* ---------- a pilot's own input: evidence records, one pasted notice at a time, and confirming a restrictive condition ---------- */

// The public sample stays exactly as seeded: bringing your own evidence and notices is for pilot workspaces.
const pilotOnly = (c: C) => (c.var.s.kind === "pilot" ? null : fail(c, 403, "pilot_only", "The sample cannot take your own documents. This is available in a pilot workspace."));
const MAX_EVIDENCE = 100;

app.post("/api/evidence", async (c) => {
  const s = c.var.s;
  if (!canEdit(s)) return denied(c);
  const no = pilotOnly(c); if (no) return no;
  const b = await body(c, z.object({ kind: z.enum(["legal", "program", "finance", "other"]), title: Text(200), body: z.string().trim().min(2).max(4000) }));
  if (!b.ok) return b.res;
  if (((await s.db.first<{ n: number }>("SELECT COUNT(*) AS n FROM evidence_items WHERE workspace_id = ?", s.ws))?.n ?? 0) >= MAX_EVIDENCE) return fail(c, 422, "limit_reached", `A workspace holds at most ${MAX_EVIDENCE} evidence records. Delete one first.`);
  const id = newId("EV");
  await s.db.run("INSERT INTO evidence_items (workspace_id, id, kind, title, body) VALUES (?,?,?,?,?)", s.ws, id, b.data.kind, b.data.title, b.data.body);
  await audit(s, "evidence.create", id, { kind: b.data.kind, title: b.data.title });
  return c.json({ id }, 201);
});
app.delete("/api/evidence/:id", async (c) => {
  const s = c.var.s, id = c.req.param("id");
  if (!canEdit(s)) return denied(c);
  const no = pilotOnly(c); if (no) return no;
  const cur = await s.db.first<{ title: string; kind: string }>("SELECT title, kind FROM evidence_items WHERE workspace_id = ? AND id = ?", s.ws, id);
  if (!cur) return fail(c, 404, "not_found", "No such evidence record in this workspace.");
  await s.db.run("DELETE FROM evidence_items WHERE workspace_id = ? AND id = ?", s.ws, id);
  // Reviews already made keep the ID they cited; the record's title is gone from them, and the next review will not see it.
  await audit(s, "evidence.delete", id, { deleted: cur });
  return c.json({ ok: true });
});

// One funding notice, pasted as text. Cut into numbered sections so quotes can be checked, stored through the importer seam, saved with a starter plan.
app.post("/api/opportunities", async (c) => {
  const s = c.var.s;
  if (!canEdit(s)) return denied(c);
  const no = pilotOnly(c); if (no) return no;
  const b = await body(c, z.object({ title: Text(200), funder: Text(200), award_text: z.string().trim().max(200).nullable().default(null),
    grant_requested_cents: z.number().int().min(0).max(100_000_000_000), deadline_date: DateOnly.nullable().default(null), deadline_confirmed: z.boolean().default(false),
    guidance: z.string().min(200, "Paste the guidance text: at least a few sentences.").max(MAX_GUIDANCE_CHARS, `The guidance is longer than ${MAX_GUIDANCE_CHARS} characters. Paste the eligibility, match, dates and submission sections.`) }));
  if (!b.ok) return b.res;
  if (((await s.db.first<{ n: number }>("SELECT COUNT(DISTINCT external_id) AS n FROM opportunities WHERE workspace_id = ?", s.ws))?.n ?? 0) >= MAX_PILOT_NOTICES) return fail(c, 422, "limit_reached", `A pilot workspace holds at most ${MAX_PILOT_NOTICES} notices.`);
  const sections = splitGuidance(b.data.guidance);
  if (!sections.length || sections.length > MAX_SECTIONS) return fail(c, 422, "bad_guidance", sections.length ? `The text splits into ${sections.length} parts; the limit is ${MAX_SECTIONS}. Remove blank lines inside lists, or paste fewer sections.` : "No readable text was found in what you pasted.");
  const { guidance: _g, ...rest } = b.data;
  const id = await createPastedNotice(s.db, s.ws, { ...rest, sections }, s.member, await todayFor(s.db, s.ws, s.time_zone));
  await audit(s, "opportunity.paste", id, { title: b.data.title, sections: sections.length, characters: b.data.guidance.length });
  return c.json({ id, sections: sections.length }, 201);
});

// A person's reading of a condition whose sentence limits or excludes. Until this is recorded such a condition is never shown as met.
app.post("/api/conditions/:id/confirm", async (c) => {
  const s = c.var.s, id = c.req.param("id");
  if (!canEdit(s)) return denied(c);
  const b = await body(c, z.object({ verdict: z.enum(["met", "not_met"]).nullable() }));
  if (!b.ok) return b.res;
  const cur = await s.db.first<{ external_id: string; restricts: string | null; span_status: string; evidence_id: string | null; confirmed_verdict: string | null }>(
    "SELECT external_id, restricts, span_status, evidence_id, confirmed_verdict FROM conditions WHERE workspace_id = ? AND id = ?", s.ws, id);
  if (!cur) return fail(c, 404, "not_found", "No such condition in this workspace.");
  // Confirmation is for sentences code flagged, and it cannot manufacture support: "met" still needs a verified quote and an evidence record.
  if (!cur.restricts || cur.span_status !== "verified") return fail(c, 422, "not_confirmable", "Only a verified condition whose sentence limits or excludes needs a person's confirmation.");
  if (b.data.verdict === "met" && !cur.evidence_id) return fail(c, 422, "no_support", "This condition cites no evidence record, so it cannot be confirmed as met.");
  await s.db.run("UPDATE conditions SET confirmed_verdict = ?, confirmed_by = ?, confirmed_at = ? WHERE workspace_id = ? AND id = ?", b.data.verdict, b.data.verdict ? s.member : null, b.data.verdict ? now() : null, s.ws, id);
  await audit(s, "condition.confirm", id, { from: cur.confirmed_verdict, to: b.data.verdict });
  return c.json({ opportunity: await opportunityView(s.db, s.ws, cur.external_id) });
});

/* ---------- saved opportunities: save, dismiss or restore a feed item ---------- */

app.post("/api/opportunities/:id/:act{save|dismiss|restore}", async (c) => {
  const s = c.var.s, id = c.req.param("id"), act = c.req.param("act");
  if (!canEdit(s)) return denied(c);
  if (!(await s.db.first("SELECT 1 AS x FROM opportunities WHERE workspace_id = ? AND external_id = ?", s.ws, id))) return fail(c, 404, "not_found", "No such opportunity in this workspace.");
  const saved = !!(await getPursuit(s.db, s.ws, id));
  if (act === "save") { if (!saved) await savePursuit(s.db, s.ws, id, s.member, await todayFor(s.db, s.ws, s.time_zone)); }
  // A saved opportunity carries reviews, a plan and decision records, so it cannot be dismissed out from under them.
  else if (saved) return fail(c, 409, "already_saved", "This opportunity is saved. Record a pass decision instead of dismissing it.");
  else if (act === "dismiss") await s.db.run("INSERT OR IGNORE INTO dismissals (workspace_id, external_id, dismissed_by, dismissed_at) VALUES (?,?,?,?)", s.ws, id, s.member, now());
  else await s.db.run("DELETE FROM dismissals WHERE workspace_id = ? AND external_id = ?", s.ws, id);
  await audit(s, `opportunity.${act}`, id);
  return c.json(await feedView(s.db, s.ws, await todayFor(s.db, s.ws, s.time_zone)));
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
    `SELECT d.id, d.external_id, d.opp_version, d.decision, d.decided_at, d.snapshot,
       (SELECT MAX(o.version) FROM opportunities o WHERE o.workspace_id = d.workspace_id AND o.external_id = d.external_id) AS current_version
     FROM decisions d WHERE d.workspace_id = ? ORDER BY d.decided_at DESC, d.rowid DESC LIMIT 50`, s.ws);
  // A record never changes. Whether the notice has moved on since is worked out when it is read.
  return c.json({ decisions: rows.map(({ snapshot, ...r }) => ({ ...r, stale: (r as unknown as { current_version: number }).current_version > r.opp_version, snapshot: JSON.parse(snapshot) as DecisionSnapshot })) });
});

/* ---------- eligibility review job ---------- */

app.post("/api/opportunities/:id/versions/:v/review", async (c) => {
  const s = c.var.s, id = c.req.param("id"), v = Number(c.req.param("v"));
  if (!canEdit(s)) return denied(c);
  const b = await body(c, z.object({ idempotency_key: Key }));
  if (!b.ok) return b.res;
  const input = JSON.stringify({ external_id: id, version: v });
  await sweepStalled(s.db, s.ws);   // a run that died is closed first, so it cannot block a new one as "in flight"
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
  if (!(await getPursuit(s.db, s.ws, id))) return fail(c, 422, "not_saved", "Save this opportunity before reviewing it.");
  if (m === "live") {
    // Nothing is queued when a paid call could not be sent: the person gets the reason instead of a job that fails.
    const live = await liveState(c);
    if (!live.available) return fail(c, 422, "live_unavailable", live.message!, { reason: live.reason });
  }
  if (m === "recorded" && !recordedFor(id, v)) return fail(c, 422, "no_recording", "No recorded example exists for this version, and live review is not available in this workspace.");
  const t = now();
  await s.db.run("INSERT OR IGNORE INTO jobs (workspace_id, id, kind, status, input, mode, created_at, updated_at) VALUES (?, ?, 'eligibility', 'queued', ?, ?, ?, ?)", s.ws, b.data.idempotency_key, input, m, t, t);
  await audit(s, "job.create", b.data.idempotency_key, { external_id: id, version: v, mode: m });
  const work = runJob(s.db, c.env, s.ws, b.data.idempotency_key);
  let background = true;
  try { c.executionCtx.waitUntil(work); } catch { background = false; }   // no execution context outside the Workers runtime
  // A live review is awaited here, inside the request: background work can be stopped about 30 seconds after a response,
  // which is shorter than the call's own timeout. The response therefore always carries a finished job (reviewable or
  // failed with a next action). A recorded replay is instant and may finish in the background.
  if (!background || m === "live") await work;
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
  const path = new URL(c.req.url).pathname, known = APP_ROUTES.test(path);
  return new Response(shell.body, { status: known ? 200 : 404, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache", "Content-Security-Policy": CSP, ...HEADERS,
    ...(INDEXABLE.test(path) ? {} : { "X-Robots-Tag": "noindex, nofollow" }) } });
});

export default app;
