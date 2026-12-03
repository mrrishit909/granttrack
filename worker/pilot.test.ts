// The pilot path through the routes the UI calls: sign in, bring a profile, evidence and one pasted notice, run the LIVE
// review, confirm a restrictive condition, decide, export, sign out. The Anthropic SDK is replaced: no key, no network.
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({ sent: [] as { model: string; messages: { content: string }[] }[], tokens: 2000, reply: null as unknown }));
vi.mock("@anthropic-ai/sdk", () => {
  class APIError extends Error { status?: number; }
  class Anthropic {
    static APIError = APIError;
    messages = {
      countTokens: async () => ({ input_tokens: sdk.tokens }),
      create: async (req: never) => { sdk.sent.push(req); return sdk.reply; },
    };
  }
  return { default: Anthropic };
});
vi.mock("@anthropic-ai/sdk/helpers/zod", () => ({ zodOutputFormat: (schema: unknown) => ({ schema }) }));
const { default: app } = await import("./index");
const { parseIcs, restrictiveWords, splitGuidance, MAX_SECTION_CHARS } = await import("./rules");

const GUIDANCE = `Harbor Arts Fund: Neighborhood Program Grants

Who may apply
Applicants must be 501(c)(3) public charities. Only organizations with a principal office in Marrow County may apply. Applicants may not have an open grant from the Fund.

Match
A 25% match is required.

What to submit
Applicants must submit their most recent Form 990.

Dates
Applications are due Friday, March 5, 2027. Decisions are expected in May 2027.`;
const cond = (o: object) => ({ kind: "other", section_no: 1, quote: "Applicants must be 501(c)(3) public charities.", requirement: "R", evidence_id: null, profile_field: null, assessment: "unknown", rationale: "why", question: null, ...o });
const answer = (ev: string) => ({
  conditions: [
    cond({ kind: "entity_type", evidence_id: ev, assessment: "met", requirement: "The applicant is a 501(c)(3) public charity." }),
    cond({ kind: "geography", quote: "Only organizations with a principal office in Marrow County may apply.", evidence_id: ev, assessment: "met", requirement: "The principal office is in Marrow County." }),
    cond({ quote: "Applicants may not have an open grant from the Fund.", assessment: "unknown", requirement: "No open grant from the Fund." }),
  ],
  match: { percent_as_written: "25%", basis: "ambiguous", section_no: 2, quote: "A 25% match is required." },
  deadlines: [{ label: "Application deadline", section_no: 4, quote: "Applications are due Friday, March 5, 2027.", date_as_written: "Friday, March 5, 2027", time_as_written: null, kind: "date_only", role: "application_deadline", superseded: false }],
  required_materials: [{ item: "Most recent Form 990", section_no: 3, quote: "Applicants must submit their most recent Form 990.", evidence_id: null }],
  unknowns: [{ topic: "Match basis", why: "Not stated." }], questions_for_funder: ["Is the 25% on total project cost?"],
});
const reply = (output: unknown) => ({ content: [{ type: "text", text: JSON.stringify(output) }], stop_reason: "end_turn", usage: { input_tokens: 1900, output_tokens: 800 }, _request_id: "req_test" });

function world(env: Record<string, string> = { ANTHROPIC_API_KEY: "not-a-real-key", CLAUDE_MODEL: "claude-sonnet-5-5" }) {
  const raw = new DatabaseSync(":memory:");
  for (const f of readdirSync(new URL("../migrations", import.meta.url)).sort()) raw.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), "utf8"));
  const DB = { prepare: (sql: string) => ({ bind: (...p: never[]) => ({
    run: async () => ({ meta: { changes: Number(raw.prepare(sql).run(...p).changes) } }),
    first: async () => raw.prepare(sql).get(...p) ?? null,
    all: async () => ({ results: raw.prepare(sql).all(...p) }),
  }) }) } as unknown as D1Database;
  const full = { DB, SESSION_SECRET: "test-secret", ASSETS: { fetch: async () => new Response("shell") }, ...env };
  const call = async (method: string, path: string, cookie?: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await app.request(path, { method, body: body === undefined ? undefined : JSON.stringify(body), headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers } }, full);
    const text = await res.text();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.status, res, text, json: (res.headers.get("content-type") ?? "").includes("json") ? JSON.parse(text) : null as any };
  };
  // What scripts/create-pilot.mjs writes: an empty pilot workspace, one owner, the hash of the invite code.
  const pilot = (ws: string, code: string, owner = "Dana Whitlock") => raw.exec(`INSERT INTO workspaces (id, name, kind, created_at) VALUES ('${ws}', 'Org ${ws}', 'pilot', '2026-12-01');
    INSERT INTO members (workspace_id, id, display_name, title, role, time_zone, weekly_hours, invite_hash) VALUES ('${ws}', 'm_${ws}', '${owner}', 'Owner', 'owner', 'America/Chicago', 10, '${createHash("sha256").update(code).digest("hex")}');
    INSERT INTO org_profile (workspace_id, legal_name, time_zone) VALUES ('${ws}', 'Org ${ws}', 'America/Chicago');`);
  const login = async (ws: string, code: string, ipAddr = "203.0.113.5") => {
    const r = await call("POST", "/api/login", undefined, { workspace_id: ws, invite_code: code }, { "CF-Connecting-IP": ipAddr });
    return { r, cookie: r.res.headers.get("set-cookie")?.split(";")[0] ?? "" };
  };
  // The same request with an execution context, as the Workers runtime provides one.
  const callWithCtx = async (method: string, path: string, cookie: string, body: unknown, ctx: object) => {
    const res = await app.request(path, { method, body: JSON.stringify(body), headers: { Cookie: cookie, "Content-Type": "application/json" } }, full, ctx as never);
    return { status: res.status, json: await res.json() as any };
  };
  return { raw, call, callWithCtx, pilot, login };
}
const notice = { title: "Neighborhood Program Grants", funder: "Harbor Arts Fund", award_text: "Up to $40,000", grant_requested_cents: 4_000_000, deadline_date: "2027-03-05", deadline_confirmed: true, guidance: GUIDANCE };
beforeEach(() => { sdk.sent.length = 0; sdk.tokens = 2000; sdk.reply = null; });
afterEach(() => vi.useRealTimers());

describe("pilot sign-in", () => {
  it("wrong code and unknown workspace get the same answer; the right code starts a pilot session; sign out ends it", async () => {
    const w = world(); w.pilot("pilot_a", "correct-horse-battery-1");
    const wrong = await w.login("pilot_a", "definitely-not-the-code"), unknown = await w.login("pilot_zzz", "correct-horse-battery-1");
    expect([wrong.r.status, wrong.r.json.error]).toEqual([401, { code: "bad_login", message: "That workspace and invite code do not match." }]);
    expect([unknown.r.status, unknown.r.json.error]).toEqual([401, wrong.r.json.error]);
    expect(wrong.cookie).toBe("");
    // A sample workspace has no invite code and cannot be signed in to.
    const demo = await w.call("POST", "/api/demo/start", undefined, {});
    expect((await w.login(demo.json.workspace_id, "correct-horse-battery-1")).r.status).toBe(401);
    const ok = await w.login("pilot_a", "correct-horse-battery-1");
    expect(ok.r.status).toBe(200);
    expect(ok.r.res.headers.get("set-cookie")).toMatch(/HttpOnly/i);
    expect(ok.r.res.headers.get("set-cookie")).toMatch(/SameSite=Lax/i);
    expect(JSON.stringify(ok.r.json)).not.toContain("correct-horse");
    const s = (await w.call("GET", "/api/session", ok.cookie)).json;
    expect(s).toMatchObject({ workspace: { id: "pilot_a", kind: "pilot", today_is_sample: false, time_zone: "America/Chicago" }, member: { display_name: "Dana Whitlock", role: "owner" }, analysis_mode: "live",
      live: { available: true, reason: null, model: "claude-sonnet-5-5" } });
    // The workspace starts empty: no sample data of any kind.
    expect((await w.call("GET", "/api/opportunities", ok.cookie)).json).toMatchObject({ opportunities: [], sources: [] });
    expect((await w.call("GET", "/api/org", ok.cookie)).json.evidence).toEqual([]);
    // Demo-only actions are refused.
    expect((await w.call("POST", "/api/demo/reset", ok.cookie)).status).toBe(403);
    expect((await w.call("POST", "/api/demo/actor", ok.cookie, { member_id: "m_pilot_a" })).status).toBe(403);
    // The invite code is stored only as a hash, and the audit row carries no code.
    expect(JSON.stringify(w.raw.prepare("SELECT * FROM members").all()) + JSON.stringify(w.raw.prepare("SELECT * FROM audit_events").all())).not.toContain("correct-horse");
    const out = await w.call("POST", "/api/logout", ok.cookie);
    expect(out.res.headers.get("set-cookie")).toMatch(/gt_session=;/);
    expect((await w.call("GET", "/api/session")).status).toBe(401);
  });

  it("is rate limited per address and workspace: five tries in fifteen minutes, then 429 even with the right code", async () => {
    const w = world(); w.pilot("pilot_a", "correct-horse-battery-1");
    for (let i = 0; i < 5; i++) expect((await w.login("pilot_a", "wrong-code-number-" + i)).r.status).toBe(401);
    const blocked = await w.login("pilot_a", "correct-horse-battery-1");
    expect([blocked.r.status, blocked.r.json.error.code]).toEqual([429, "rate_limited"]);
    expect(blocked.cookie).toBe("");
    // Another address is not affected, and the window passes.
    expect((await w.login("pilot_a", "correct-horse-battery-1", "198.51.100.7")).r.status).toBe(200);
    vi.useFakeTimers({ now: Date.now() + 16 * 60 * 1000, toFake: ["Date"] });
    expect((await w.login("pilot_a", "correct-horse-battery-1")).r.status).toBe(200);
  });
});

describe("pilot journey with a live review (SDK replaced)", () => {
  it("profile, evidence, pasted notice, live review, confirmation, decision by a named person, plan, CSV and ICS", async () => {
    const w = world(); w.pilot("pilot_a", "correct-horse-battery-1");
    const { cookie } = await w.login("pilot_a", "correct-horse-battery-1");
    // 1. Profile and one evidence record.
    expect((await w.call("PATCH", "/api/org", cookie, { version: 1, entity_type: "501(c)(3) public charity", principal_office: "12 Quay Street, Marrow County" })).status).toBe(200);
    const ev = await w.call("POST", "/api/evidence", cookie, { kind: "legal", title: "IRS determination letter, 2016", body: "501(c)(3) public charity. Registered office 12 Quay Street, Marrow County." });
    expect(ev.status).toBe(201);
    // 2. Paste one notice: stored in sections, saved, with a starter plan. Nothing has been sent to a model.
    const made = await w.call("POST", "/api/opportunities", cookie, notice);
    expect([made.status, made.json.sections]).toEqual([201, 4]);
    const id = made.json.id as string;
    expect(sdk.sent).toHaveLength(0);
    let v = (await w.call("GET", `/api/opportunities/${id}`, cookie)).json;
    expect(v).toMatchObject({ current: { source: "manual", version: 1, deadline_date: "2027-03-05", deadline_status: "confirmed", funder_name: "Harbor Arts Fund" }, review: null, analysis_mode: "live", recorded_available: false,
      pursuit: { decision: "undecided", grant_requested_cents: 4_000_000 }, match: { status: "pending_clarification", none_unsupported: true }, pursue_blocked: { code: "not_reviewed" } });
    expect(v.sections.map((s: any) => s.heading)).toEqual(["Who may apply", "Match", "What to submit", "Dates"]);
    // 3. The live review: the prompt carries the pasted guidance, the profile and the evidence; the configured model is used.
    sdk.reply = reply(answer(ev.json.id));
    const run = await w.call("POST", `/api/opportunities/${id}/versions/1/review`, cookie, { idempotency_key: "pilot-live-run-1" });
    expect([run.status, run.json.job.status, run.json.job.mode]).toEqual([202, "reviewable", "live"]);
    expect(sdk.sent).toHaveLength(1);
    expect(sdk.sent[0]!.model).toBe("claude-sonnet-5-5");
    for (const part of ["Only organizations with a principal office in Marrow County may apply.", "12 Quay Street, Marrow County", `<evidence id="${ev.json.id}" title="IRS determination letter, 2016">`]) expect(sdk.sent[0]!.messages[0]!.content).toContain(part);
    v = (await w.call("GET", `/api/opportunities/${id}`, cookie)).json;
    // Labeled as live, with model and prompt version; never as a recorded example.
    expect(v.review).toMatchObject({ mode: "live", recorded: false, model: "claude-sonnet-5-5", prompt_version: "eligibility-v3", stale: false, deadline_check: { state: "one", date: "2027-03-05", agrees: true } });
    expect(JSON.stringify(v)).not.toContain("Recorded example");
    // A restrictive sentence the model read as met is held as unknown until a person confirms; a plain one is met.
    expect(v.conditions.map((c: any) => [c.kind, c.assessment, c.verdict, c.restricts, c.needs_confirmation])).toEqual([
      ["entity_type", "met", "met", [], false], ["geography", "met", "unknown", ["only"], true], ["other", "unknown", "unknown", ["may not"], false]]);
    expect(v.eligibility).toEqual({ state: "unresolved", conflicts: 0, unknown: 2 });
    expect(v.match.readings.map((r: any) => r.match_cents)).toEqual([]);   // percent not yet confirmed by the reviewer
    expect(w.raw.prepare("SELECT purpose, model, status FROM ledger").all()).toEqual([{ purpose: "eligibility", model: "claude-sonnet-5-5", status: "settled" }]);
    // 4. A named person confirms the restrictive condition, then records the decision.
    const geo = v.conditions[1];
    const conf = await w.call("POST", `/api/conditions/${geo.id}/confirm`, cookie, { verdict: "met" });
    if (!conf.json.opportunity) throw new Error(conf.status + " " + conf.text);
    expect(conf.json.opportunity.conditions[1]).toMatchObject({ verdict: "met", needs_confirmation: false, confirmed: { verdict: "met", by: "Dana Whitlock" } });
    v = conf.json.opportunity;
    const dec = await w.call("POST", `/api/pursuits/${id}/decision`, cookie, { idempotency_key: "pilot-decision-1", version: v.pursuit.version, decision: "pursue" });
    expect(dec.status).toBe(201);
    expect((await w.call("GET", "/api/decisions", cookie)).json.decisions[0].snapshot).toMatchObject({ decided_by: "Dana Whitlock", decision: "pursue", review: { mode: "live", model: "claude-sonnet-5-5", label: null } });
    // 5. Deadline and workback plan: ten starter tasks placed from the deadline, on the real calendar.
    const plan = (await w.call("GET", `/api/pursuits/${id}/plan`, cookie)).json;
    expect(plan.plan).toMatchObject({ deadline: "2027-03-05", confirmed: true });
    expect(plan.plan.items).toHaveLength(10);
    expect(plan.plan.items.find((i: any) => i.title === "Submit one day early")).toMatchObject({ date: "2027-03-04", owner_id: "m_pilot_a" });
    expect(plan.lanes.map((l: any) => l.name)).toEqual(["Dana Whitlock"]);
    // 6. Export: CSV and ICS from one snapshot.
    // The review's verified material goes onto the checklist under "Gather required attachments", once.
    const copied = await w.call("POST", `/api/pursuits/${id}/materials/from-review`, cookie);
    expect([copied.status, copied.json.added]).toEqual([201, 1]);
    expect((await w.call("POST", `/api/pursuits/${id}/materials/from-review`, cookie)).json.added).toBe(0);
    expect((await w.call("POST", "/api/exports", cookie, { idempotency_key: "pilot-export-01", external_id: id })).status).toBe(201);
    const csv = (await w.call("GET", "/api/exports/pilot-export-01/csv", cookie)).text.split("\r\n");
    expect(csv[1]).toBe("Most recent Form 990,attachment,Missing,Dana Whitlock,2027-02-19,Confirmed,,");
    const events = parseIcs((await w.call("GET", "/api/exports/pilot-export-01/ics", cookie)).text);
    expect(events).toHaveLength(11);
    expect(events[0]).toMatchObject({ start: "20270305", start_params: "VALUE=DATE", status: "CONFIRMED" });
    expect((await w.call("GET", "/api/exports/pilot-export-01", cookie)).json.snapshot.label).toBeNull();   // not labeled synthetic
  });

  it("states exactly why live review is off, queues nothing, and offers nothing recorded in its place", async () => {
    const reasons: [string, (w: ReturnType<typeof world>) => void, Record<string, string> | undefined, string][] = [
      ["no_key", () => {}, {}, "Live review is off: no Claude API key is bound to this deployment."],
      ["kill_switch", (w) => w.raw.exec("UPDATE budget SET kill = 1"), undefined, "Live review is off: the operator has switched off paid calls."],
      ["cap_reached", (w) => w.raw.exec("UPDATE budget SET settled_nano = cap_nano"), undefined, "Live review is off: the product's spending cap has been reached."],
      ["ledger_unavailable", (w) => w.raw.exec("DELETE FROM budget"), undefined, "Live review is off: the spend ledger could not be read."],
      ["stale_prices", () => vi.useFakeTimers({ now: new Date("2027-06-01T00:00:00Z"), toFake: ["Date"] }), undefined, "Live review is off: the pinned price table is too old and must be rechecked before any paid call."],
    ];
    for (const [reason, arrange, env, message] of reasons) {
      vi.useRealTimers();
      const w = world(env); w.pilot("pilot_a", "correct-horse-battery-1");
      const { cookie } = await w.login("pilot_a", "correct-horse-battery-1");
      const id = (await w.call("POST", "/api/opportunities", cookie, notice)).json.id;
      arrange(w);
      const { cookie: fresh } = await w.login("pilot_a", "correct-horse-battery-1", "198.51.100.9");   // a session that is valid at the arranged time
      expect([reason, (await w.call("GET", "/api/session", fresh)).json.live]).toEqual([reason, { available: false, reason, message, model: null }]);
      const r = await w.call("POST", `/api/opportunities/${id}/versions/1/review`, fresh, { idempotency_key: `pilot-off-${reason}`.slice(0, 40) });
      expect([reason, r.status, r.json.error]).toEqual([reason, 422, { code: "live_unavailable", message, reason }]);
      expect(w.raw.prepare("SELECT COUNT(*) AS n FROM jobs").get()).toEqual({ n: 0 });
      expect(sdk.sent).toHaveLength(0);
    }
  });

  it("a prompt too large for the model fails the job with a next action and spends nothing; the cap can also be hit at reservation", async () => {
    const w = world({ ANTHROPIC_API_KEY: "not-a-real-key" }); w.pilot("pilot_a", "correct-horse-battery-1");   // default model, Haiku: 100K-token prompt cap
    const { cookie } = await w.login("pilot_a", "correct-horse-battery-1");
    const id = (await w.call("POST", "/api/opportunities", cookie, notice)).json.id;
    sdk.tokens = 150_000; sdk.reply = reply(answer("EV-none"));
    const big = await w.call("POST", `/api/opportunities/${id}/versions/1/review`, cookie, { idempotency_key: "pilot-too-large-1" });
    expect(big.json.job).toMatchObject({ status: "failed", error: "prompt_too_large", mode: "live" });
    expect(big.json.job.next_action).toContain("too long for one review. Nothing was sent and nothing was spent.");
    // Room for less than this one call: refused at reservation, after the state check passed.
    sdk.tokens = 2000;
    w.raw.exec("UPDATE budget SET settled_nano = cap_nano - 1000000");
    const cap = await w.call("POST", `/api/opportunities/${id}/versions/1/review`, cookie, { idempotency_key: "pilot-cap-at-reserve" });
    expect(cap.json.job).toMatchObject({ status: "failed", error: "cap_reached" });
    expect(cap.json.job.next_action).toContain("spending limit");
    expect(sdk.sent).toHaveLength(0);
    expect((await w.call("GET", `/api/opportunities/${id}`, cookie)).json.review).toBeNull();
  });

  it("the public sample stays recorded and unchanged whatever is bound, and cannot take pilot input", async () => {
    const w = world();   // key and model bound
    const demo = await w.call("POST", "/api/demo/start", undefined, {});
    const cookie = demo.res.headers.get("set-cookie")!.split(";")[0]!;
    expect((await w.call("GET", "/api/session", cookie)).json).toMatchObject({ analysis_mode: "recorded", live: { available: false, reason: "demo" } });
    for (const [m, p, b] of [["POST", "/api/opportunities", notice], ["POST", "/api/evidence", { kind: "legal", title: "A letter", body: "It says so." }], ["DELETE", "/api/evidence/EV-01", undefined]] as const)
      expect([p, (await w.call(m, p, cookie, b)).json.error.code]).toEqual([p, "pilot_only"]);
    const r = await w.call("POST", "/api/opportunities/TCAT-NSG-2027/versions/1/review", cookie, { idempotency_key: "demo-with-key-1" });
    expect(r.json.job).toMatchObject({ status: "reviewable", mode: "recorded" });
    expect(sdk.sent).toHaveLength(0);
    expect(w.raw.prepare("SELECT COUNT(*) AS n FROM ledger").get()).toEqual({ n: 0 });
  });
});

describe("tenant boundary", () => {
  it("two pilot workspaces, and a pilot and the sample, cannot read or change each other's rows", async () => {
    const w = world(); w.pilot("pilot_a", "correct-horse-battery-1"); w.pilot("pilot_b", "another-invite-code-22", "Rafael Ortiz-Lund");
    const a = (await w.login("pilot_a", "correct-horse-battery-1")).cookie, b = (await w.login("pilot_b", "another-invite-code-22")).cookie;
    expect((await w.login("pilot_b", "correct-horse-battery-1", "198.51.100.3")).r.status).toBe(401);   // A's code does not open B
    const id = (await w.call("POST", "/api/opportunities", a, notice)).json.id;
    const ev = (await w.call("POST", "/api/evidence", a, { kind: "legal", title: "A's letter", body: "Private to A." })).json.id;
    sdk.reply = reply(answer(ev));
    await w.call("POST", `/api/opportunities/${id}/versions/1/review`, a, { idempotency_key: "tenant-live-run-1" });
    const cid = (await w.call("GET", `/api/opportunities/${id}`, a)).json.conditions[1].id;
    await w.call("POST", "/api/exports", a, { idempotency_key: "tenant-export-1", external_id: id });
    const demo = (await w.call("POST", "/api/demo/start", undefined, {})).res.headers.get("set-cookie")!.split(";")[0]!;
    for (const other of [b, demo]) {
      for (const p of [`/api/opportunities/${id}`, `/api/pursuits/${id}/plan`, `/api/pursuits/${id}/materials`, "/api/exports/tenant-export-1", "/api/exports/tenant-export-1/ics", "/api/jobs/tenant-live-run-1"])
        expect([p, (await w.call("GET", p, other)).status]).toEqual([p, 404]);
      expect((await w.call("POST", `/api/conditions/${cid}/confirm`, other, { verdict: "met" })).status).toBe(404);
      expect((await w.call("POST", `/api/opportunities/${id}/versions/1/review`, other, { idempotency_key: "tenant-cross-run" })).status).toBe(404);
      expect((await w.call("PUT", `/api/pursuits/${id}/deadline`, other, { version: 1, date: "2027-03-01" })).status).toBe(404);
      expect(JSON.stringify((await w.call("GET", "/api/org", other)).json)).not.toContain("Private to A");
      expect(JSON.stringify((await w.call("GET", "/api/opportunities", other)).json)).not.toContain("Harbor Arts Fund");
      expect(JSON.stringify((await w.call("GET", "/api/audit", other)).json)).not.toContain(id);
    }
    expect((await w.call("DELETE", `/api/evidence/${ev}`, b)).status).toBe(404);
    // And the pilot cannot see the sample's rows.
    expect((await w.call("GET", "/api/opportunities/RCF-YCF-2027", a)).status).toBe(404);
    expect(sdk.sent).toHaveLength(1);
  });
});

describe("pasted input: limits and validation", () => {
  it("validates a pasted notice, caps its size, and keeps every character quotable", async () => {
    const w = world(); w.pilot("pilot_a", "correct-horse-battery-1");
    const { cookie } = await w.login("pilot_a", "correct-horse-battery-1");
    for (const bad of [{ ...notice, guidance: "too short" }, { ...notice, title: "" }, { ...notice, deadline_date: "2027-03-05T17:00" }, { ...notice, grant_requested_cents: 12.5 }, { ...notice, guidance: "x".repeat(60_001) }])
      expect((await w.call("POST", "/api/opportunities", cookie, bad)).status).toBe(400);
    expect((await w.call("POST", "/api/opportunities", cookie, { ...notice, guidance: "x".repeat(99_000) })).status).toBe(413);
    // 60,000 characters fits the raised body limit of this one route; other routes keep 16 KB.
    const long = Array.from({ length: 50 }, (_, i) => `Part ${i + 1} heading\n${"A sentence of guidance text. ".repeat(40)}`).join("\n\n");
    expect(long.length).toBeGreaterThan(55_000);
    const ok = await w.call("POST", "/api/opportunities", cookie, { ...notice, guidance: long });
    expect([ok.status, ok.json.sections]).toEqual([201, 50]);
    expect((await w.call("POST", "/api/evidence", cookie, { kind: "legal", title: "Big", body: "x".repeat(17_000) })).status).toBe(413);
    expect((await w.call("POST", "/api/evidence", cookie, { kind: "legal", title: "Big", body: "x".repeat(4001) })).status).toBe(400);
    expect((await w.call("POST", "/api/evidence", cookie, { kind: "rumour", title: "Bad kind", body: "text" })).status).toBe(400);
    // A reader cannot paste or add.
    w.raw.exec("UPDATE members SET role = 'reader' WHERE workspace_id = 'pilot_a'");
    expect((await w.call("POST", "/api/opportunities", cookie, notice)).json.error.code).toBe("forbidden");
    expect((await w.call("POST", "/api/evidence", cookie, { kind: "legal", title: "A letter", body: "It says so." })).json.error.code).toBe("forbidden");
  });

  it("splits pasted text into sections without losing or rewriting a character of the body", () => {
    const s = splitGuidance(GUIDANCE);
    expect(s.map((x) => [x.section_no, x.heading])).toEqual([[1, "Who may apply"], [2, "Match"], [3, "What to submit"], [4, "Dates"]]);
    expect(s[0]!.text).toBe("Applicants must be 501(c)(3) public charities. Only organizations with a principal office in Marrow County may apply. Applicants may not have an open grant from the Fund.");
    // No headings at all: paragraphs are grouped into numbered parts. Windows line ends are handled.
    expect(splitGuidance("First paragraph, a full sentence.\r\n\r\nSecond paragraph, also a sentence.").map((x) => [x.heading, x.text])).toEqual([["Part 1", "First paragraph, a full sentence.\n\nSecond paragraph, also a sentence."]]);
    // A very long section is cut at line ends and every piece stays under the cap.
    const long = splitGuidance(`Rules\n${Array.from({ length: 300 }, (_, i) => `Line ${i} of the rules, a sentence.`).join("\n")}`);
    expect(long.length).toBeGreaterThan(1);
    expect(long.every((x) => x.text.length <= MAX_SECTION_CHARS)).toBe(true);
    expect(long.map((x) => x.heading)).toEqual(["Rules", ...long.slice(1).map(() => "Rules (continued)")]);
    expect(long.map((x) => x.text).join("\n")).toContain("Line 299 of the rules, a sentence.");
    expect(splitGuidance("   \n\n  ")).toEqual([]);
  });
});

describe("a condition whose sentence limits or excludes is never plainly met on the model's word", () => {
  it("finds the limiting words, and says which", () => {
    for (const [quote, words] of [["Only organizations with a principal office in Marrow County may apply.", ["only"]], ["Funds may be used solely for program costs.", ["solely"]],
      ["Applicants may not have an open grant from the Fund.", ["may not"]], ["Organizations must not be debarred.", ["must not"]], ["All nonprofits are eligible except fiscal sponsors.", ["except"]],
      ["Eligible unless the applicant received an award last cycle.", ["unless"]], ["Private foundations are not eligible.", ["not eligible"]], ["Awards are limited to organizations under $2 million.", ["limited to"]],
      ["Applicants cannot apply to both programs.", ["cannot"]], ["Applicants must be 501(c)(3) public charities.", []], ["Programs must serve youth residing in Harlow County or Pell County.", []]] as const)
      expect([quote, restrictiveWords(quote)]).toEqual([quote, words]);
    // Known false alarms, kept on purpose: each costs one confirmation.
    expect(restrictiveWords("We fund not only arts groups but also libraries.")).toEqual(["only"]);
    expect(restrictiveWords("Only one application per organization will be accepted.")).toEqual(["only"]);
  });

  it("confirmation is recorded with the person's name, can be undone, and cannot manufacture support", async () => {
    const w = world(); w.pilot("pilot_a", "correct-horse-battery-1");
    const { cookie } = await w.login("pilot_a", "correct-horse-battery-1");
    const id = (await w.call("POST", "/api/opportunities", cookie, notice)).json.id;
    const ev = (await w.call("POST", "/api/evidence", cookie, { kind: "legal", title: "Letter", body: "Office in Marrow County." })).json.id;
    sdk.reply = reply(answer(ev));
    await w.call("POST", `/api/opportunities/${id}/versions/1/review`, cookie, { idempotency_key: "confirm-live-run-1" });
    const view = async () => (await w.call("GET", `/api/opportunities/${id}`, cookie)).json;
    const [plain, geo, open] = (await view()).conditions;
    // Not flagged, or flagged but with nothing on file: no confirmation as met.
    expect((await w.call("POST", `/api/conditions/${plain.id}/confirm`, cookie, { verdict: "met" })).json.error.code).toBe("not_confirmable");
    expect((await w.call("POST", `/api/conditions/${open.id}/confirm`, cookie, { verdict: "met" })).json.error.code).toBe("no_support");
    // "It excludes us" turns the gate: pursue is refused.
    const no = await w.call("POST", `/api/conditions/${geo.id}/confirm`, cookie, { verdict: "not_met" });
    expect(no.json.opportunity).toMatchObject({ eligibility: { state: "conflict" }, pursue_blocked: { code: "eligibility_conflict" } });
    const undo = await w.call("POST", `/api/conditions/${geo.id}/confirm`, cookie, { verdict: null });
    expect(undo.json.opportunity.conditions[1]).toMatchObject({ verdict: "unknown", needs_confirmation: true, confirmed: null });
    expect((await w.call("POST", `/api/conditions/${geo.id}/confirm`, cookie, { verdict: "maybe" })).status).toBe(400);
    expect((w.raw.prepare("SELECT action FROM audit_events WHERE action = 'condition.confirm'").all()).length).toBe(2);
    // A re-run of the review starts from the model's reading again: an earlier confirmation is not carried over silently.
    await w.call("POST", `/api/conditions/${geo.id}/confirm`, cookie, { verdict: "met" });
    await w.call("POST", `/api/opportunities/${id}/versions/1/review`, cookie, { idempotency_key: "confirm-live-run-2" });
    expect((await view()).conditions[1]).toMatchObject({ verdict: "unknown", needs_confirmation: true, confirmed: null });
  });
});

describe("a review job always ends in a state the person can act on", () => {
  it("a live review is finished inside its own request, even when the runtime offers background work", async () => {
    const w = world(); w.pilot("pilot_a", "correct-horse-battery-1");
    const { cookie } = await w.login("pilot_a", "correct-horse-battery-1");
    const id = (await w.call("POST", "/api/opportunities", cookie, notice)).json.id;
    // A slow model: the answer arrives after the handler would have returned if it only queued the work.
    let finish = () => {};
    sdk.reply = new Promise((ok) => { finish = () => ok(reply(answer("EV-none"))); });
    const background: Promise<unknown>[] = [];
    const res = w.callWithCtx("POST", `/api/opportunities/${id}/versions/1/review`, cookie, { idempotency_key: "inline-live-run-1" }, { waitUntil: (p: Promise<unknown>) => { background.push(p); }, passThroughOnException: () => {} });
    // Wait until the model call has actually been sent (no fixed sleep: a slow machine only waits longer).
    for (let i = 0; i < 400 && sdk.sent.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    expect(sdk.sent).toHaveLength(1);
    // The model has not answered, so no response can have gone out: the request is still open, not answered with "queued".
    expect(await Promise.race([res.then(() => "answered"), new Promise((r) => setTimeout(() => r("still open"), 50))])).toBe("still open");
    expect(background).toHaveLength(1);               // the work is also registered with the runtime, so a dropped client does not cancel it
    finish();
    const r = await res;
    expect([r.status, r.json.job.status, r.json.job.mode]).toEqual([202, "reviewable", "live"]);
  });

  it("a job left running by a stopped worker is closed as stalled, its reservation is held as unknown, and a new run is allowed", async () => {
    const w = world(); w.pilot("pilot_a", "correct-horse-battery-1");
    const { cookie } = await w.login("pilot_a", "correct-horse-battery-1");
    const id = (await w.call("POST", "/api/opportunities", cookie, notice)).json.id;
    const old = new Date(Date.now() - 4 * 60 * 1000).toISOString(), recent = new Date(Date.now() - 30 * 1000).toISOString();
    const job = w.raw.prepare("INSERT INTO jobs (workspace_id, id, kind, status, input, mode, created_at, updated_at) VALUES ('pilot_a', ?, 'eligibility', 'running', ?, 'live', ?, ?)");
    job.run("stuck-live-run-1", JSON.stringify({ external_id: id, version: 1 }), old, old);
    w.raw.prepare("INSERT INTO ledger (run_id, created_at, purpose, model, prompt_version, reserved_nano, status) VALUES ('pilot_a:stuck-live-run-1', ?, 'eligibility', 'claude-sonnet-5-5', 'eligibility-v3', 64000000, 'reserved')").run(old);
    w.raw.exec("UPDATE budget SET reserved_nano = 64000000");
    // Reading it closes it, with words the person can act on.
    const j = (await w.call("GET", "/api/jobs/stuck-live-run-1", cookie)).json.job;
    expect(j).toMatchObject({ status: "failed", error: "stalled", result: null });
    expect(j.next_action).toBe("The review stopped before it finished and was closed. Nothing was stored. If a call had been sent, its charge is held as unknown until an operator reconciles it. You can run the review again.");
    expect(w.raw.prepare("SELECT status, reserved_nano FROM ledger").get()).toEqual({ status: "unknown", reserved_nano: 64000000 });
    expect(w.raw.prepare("SELECT reserved_nano FROM budget").get()).toEqual({ reserved_nano: 64000000 });   // still held: not released, not double counted
    // A run that is merely recent is left alone and still counts as in flight.
    job.run("young-live-run-1", JSON.stringify({ external_id: id, version: 1 }), recent, recent);
    const reuse = await w.call("POST", `/api/opportunities/${id}/versions/1/review`, cookie, { idempotency_key: "would-be-second-run" });
    expect(reuse.json).toMatchObject({ reused: true, job: { id: "young-live-run-1", status: "running" } });
    // Once that one is old too, the opportunity view shows no job in flight and a fresh run goes through.
    w.raw.prepare("UPDATE jobs SET updated_at = ? WHERE id = 'young-live-run-1'").run(old);
    expect((await w.call("GET", `/api/opportunities/${id}`, cookie)).json.jobs.map((x: any) => x.status)).toEqual(["failed", "failed"]);
    sdk.reply = reply(answer("EV-none"));
    const fresh = await w.call("POST", `/api/opportunities/${id}/versions/1/review`, cookie, { idempotency_key: "fresh-live-run-01" });
    expect([fresh.json.reused, fresh.json.job.status]).toEqual([false, "reviewable"]);
    // A settled ledger row is never rewritten by the sweep.
    expect(w.raw.prepare("SELECT status FROM ledger WHERE run_id = 'pilot_a:fresh-live-run-01'").get()).toEqual({ status: "settled" });
  });

  it("the call's own 60 s timeout sits below the 90 s job timeout, which sits below the stalled sweep", async () => {
    const meter = readFileSync(new URL("./meter.ts", import.meta.url), "utf8"), domain = readFileSync(new URL("./domain.ts", import.meta.url), "utf8");
    const { STALLED_AFTER_MS } = await import("./domain");
    expect(Number(/timeout: (\d[\d_]*)/.exec(meter)![1]!.replace(/_/g, ""))).toBe(60_000);
    expect(Number(/LIVE_TIMEOUT_MS = (\d[\d_]*)/.exec(domain)![1]!.replace(/_/g, ""))).toBe(90_000);
    expect(STALLED_AFTER_MS).toBeGreaterThan(90_000);
  });
});
