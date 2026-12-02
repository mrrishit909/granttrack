// The operator evaluation route, with the real meter and the real validation pipeline. The Anthropic SDK is replaced:
// no key, no network. What the "model" returns is set per test.
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import fixture from "../fixtures/synthetic-case.json";

const sdk = vi.hoisted(() => ({ parse: [] as unknown[], count: 0, reply: null as unknown }));
vi.mock("@anthropic-ai/sdk", () => {
  class APIError extends Error { status?: number; }
  class Anthropic {
    static APIError = APIError;
    messages = {
      countTokens: async () => { sdk.count++; return { input_tokens: 1500 }; },
      create: async (req: unknown) => { sdk.parse.push(req); if (sdk.reply instanceof Error) throw sdk.reply; return sdk.reply; },
    };
  }
  return { default: Anthropic };
});
vi.mock("@anthropic-ai/sdk/helpers/zod", () => ({ zodOutputFormat: (schema: unknown) => ({ schema }) }));
const { default: app } = await import("./index");
const { Extraction, PROMPT_VERSION, REVIEW_MAX_TOKENS, REVIEW_SYSTEM, reviewUser } = await import("./analyze");
const { clockOf } = await import("./eval");

const A = fixture.ids.riverbend;
const input = {
  notice: { title: "Youth Creative Futures Fund, 2027 cycle", funder: "Riverbend Community Foundation", award_text: "$80,000 over 12 months" },
  sections: fixture.sections.filter((s) => s.external_id === A && s.version === 2).map(({ section_no, heading, text }) => ({ section_no, heading, text })),
  profile: (({ time_zone: _tz, ...p }) => p)(fixture.profile),
  evidence: fixture.evidence.map(({ id, title, body }) => ({ id, title, body })),
};
const cond = (o: object) => ({ kind: "other", section_no: 2, quote: "Applicants must be 501(c)(3) public charities.", requirement: "R", evidence_id: null, profile_field: null, assessment: "unknown", rationale: "why", question: null, ...o });
// A plausible model answer with four things the pipeline must not accept as given.
const modelOutput = {
  conditions: [
    cond({ kind: "entity_type", evidence_id: "EV-01", assessment: "met", requirement: "The applicant is a 501(c)(3) public charity." }),
    cond({ quote: "Applicants must carry general liability insurance of $1 million.", evidence_id: "EV-05", assessment: "met" }),                 // invented sentence
    cond({ kind: "geography", quote: "Programs must serve youth residing in Harlow County or Pell County.", evidence_id: "EV-99", assessment: "met" }),   // invented evidence ID
    cond({ kind: "population", quote: "Participants must be aged 11 to 18 at enrollment.", assessment: "not_met", profile_field: null }),                 // nothing contradicts it
  ],
  match: { percent_as_written: null, basis: "none", section_no: null, quote: null },                                                                       // "none" with no sentence
  deadlines: [
    { label: "Application deadline", section_no: 5, quote: "Applications are due Friday, January 22, 2027.", date_as_written: "Friday, January 22, 2027", time_as_written: null, kind: "date_only", role: "application_deadline", superseded: false },
    { label: "Decisions", section_no: 5, quote: "Decisions are expected in April 2027.", date_as_written: "April 2027", time_as_written: null, kind: "anticipated", role: "other", superseded: false },
  ],
  required_materials: [{ item: "Board roster", section_no: 4, quote: fixture.sections.find((s) => s.external_id === A && s.version === 2 && s.section_no === 4)!.text, evidence_id: null }],
  unknowns: [{ topic: "Match basis", why: "Not stated." }], questions_for_funder: ["Is the match on total cost?"],
};
// What messages.create returns: the model's JSON as a text block. `text` overrides it for a reply that is not JSON at all.
const reply = (output: unknown, stop_reason = "end_turn", text?: string) => ({ content: [{ type: "text", text: text ?? JSON.stringify(output) }], stop_reason, usage: { input_tokens: 1480, output_tokens: 900 }, _request_id: "req_test" });

function world(extraEnv: Record<string, string> = { ADMIN_TOKEN: "operator-token", ANTHROPIC_API_KEY: "not-a-real-key" }) {
  const raw = new DatabaseSync(":memory:");
  for (const f of readdirSync(new URL("../migrations", import.meta.url)).sort()) raw.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), "utf8"));
  const DB = { prepare: (sql: string) => ({ bind: (...p: never[]) => ({
    run: async () => ({ meta: { changes: Number(raw.prepare(sql).run(...p).changes) } }),
    first: async () => raw.prepare(sql).get(...p) ?? null,
    all: async () => ({ results: raw.prepare(sql).all(...p) }),
  }) }) } as unknown as D1Database;
  const env = { DB, SESSION_SECRET: "test-secret", ASSETS: { fetch: async () => new Response("shell") }, ...extraEnv };
  const post = async (body: unknown, token: string | null = "operator-token", headers: Record<string, string> = {}) => {
    const res = await app.request("/api/admin/eval", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "Content-Type": "application/json", ...(token ? { "X-Admin-Token": token } : {}), ...headers } }, env);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.status, json: await res.json() as any };
  };
  const ledger = () => raw.prepare("SELECT run_id, purpose, model, prompt_version, status, reserved_nano, settled_nano, input_tokens, output_tokens FROM ledger ORDER BY rowid").all();
  const budget = () => raw.prepare("SELECT reserved_nano, settled_nano FROM budget").get() as { reserved_nano: number; settled_nano: number };
  return { raw, post, ledger, budget };
}
const body = (run_id = "eval-dev-01-haiku-a") => ({ run_id, model: "claude-haiku-5-5", input });
beforeEach(() => { sdk.parse.length = 0; sdk.count = 0; sdk.reply = reply(modelOutput); });

describe("POST /api/admin/eval", () => {
  it("is 404 without ADMIN_TOKEN, 401 with a wrong or missing token, and needs no session", async () => {
    expect((await world({ ANTHROPIC_API_KEY: "not-a-real-key" }).post(body())).status).toBe(404);
    const w = world();
    for (const t of ["wrong", "operator-toke", null]) { const r = await w.post(body(), t); expect([r.status, r.json.error.code]).toEqual([401, "bad_token"]); }
    expect((await w.post(body(), "operator-token", { Origin: "https://elsewhere.example" })).status).toBe(403);
    expect(sdk.count + sdk.parse.length).toBe(0);
    expect(w.ledger()).toEqual([]);
  });

  it("sends the live job's prompt, schema and allowance, runs the same validation, and returns scorable output beside the raw output", async () => {
    const w = world(), r = await w.post(body());
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, model: "claude-haiku-5-5", prompt_version: PROMPT_VERSION, cost_nano: 1480 * 100 + 900 * 500 });
    expect(r.json.latency_ms).toBeGreaterThanOrEqual(0);
    // Exactly the request the live job makes: same system prompt, same user message builder, same schema, same max tokens.
    const sent = sdk.parse[0] as { model: string; max_tokens: number; system: string; messages: { content: string }[]; output_config: { format: { schema: unknown } } };
    expect(sent).toMatchObject({ model: "claude-haiku-5-5", max_tokens: REVIEW_MAX_TOKENS, system: REVIEW_SYSTEM });
    expect(sent.messages[0]!.content).toBe(reviewUser(input.notice, input.sections, input.profile, input.evidence));
    expect(sent.output_config.format.schema).toBe(Extraction);
    expect(REVIEW_MAX_TOKENS).toBe(6000);

    // raw is the model's parsed output, untouched.
    expect(r.json.raw).toEqual(modelOutput);
    const out = r.json.output, raw = r.json.raw;
    // 1. The invented sentence: present in raw as "met", shown as unknown and unverified in output.
    expect([raw.conditions[1].assessment, out.conditions[1].assessment, out.conditions[1].model_assessment, out.conditions[1].span_status, out.conditions[1].span_note]).toEqual(["met", "unknown", "met", "not_found", "not found in the guidance"]);
    // 2. The invented evidence ID: in raw, dropped from output, and "met" without a record becomes unknown.
    expect([raw.conditions[2].evidence_id, out.conditions[2].evidence_id, out.conditions[2].assessment, out.conditions[2].span_status]).toEqual(["EV-99", null, "unknown", "verified"]);
    // 3. "Not met" with nothing that contradicts the rule is unknown, and leaves with a question.
    expect(out.conditions[3]).toMatchObject({ assessment: "unknown", model_assessment: "not_met", question: "What would you accept as proof of this: R" });
    expect(out.conditions[0]).toMatchObject({ assessment: "met", evidence_id: "EV-01", span_status: "verified", question: null });
    // 4. "No match" with no sentence is not accepted: the product shows "not stated"; the scorer's schema gets "ambiguous".
    expect([raw.match.basis, out.match.basis, out.match.basis_shown, out.match.verified]).toEqual(["none", "ambiguous", "not_stated", false]);
    // Dates: parsed by code from the verified quote, or refused. The scorer's optional x_deadline is the application deadline.
    expect(out.deadlines.map((d: any) => [d.date, d.refused])).toEqual([["2027-01-22", null], [null, "not a full calendar date (day, month and year)"]]);
    expect(out.x_deadline).toMatchObject({ date: "2027-01-22", time: null, tz: null, status: "confirmed", state: "one" });
    expect(out.application_deadline).toEqual({ state: "one", date: "2027-01-22" });
    expect(out.required_materials).toEqual([expect.objectContaining({ item: "Board roster", verified: true, section_no: 4 })]);
    expect(out.counts).toMatchObject({ conditions: 4, unverified: 1, met: 1, not_met: 0, unknown: 3, downgraded: 3, dates: 2, dates_stored: 1 });
    // The scorer's own schema check passes on output: the four top-level fields, and every condition field it requires.
    expect(Object.keys(out)).toEqual(expect.arrayContaining(["conditions", "match", "unknowns", "questions_for_funder"]));
    for (const c of out.conditions) expect(Object.keys(c)).toEqual(expect.arrayContaining(["kind", "section_no", "quote", "requirement", "evidence_id", "assessment", "rationale"]));

    // Metered as purpose "eval", settled from usage, and no workspace data was written.
    expect(w.ledger()).toEqual([{ run_id: "eval-dev-01-haiku-a", purpose: "eval", model: "claude-haiku-5-5", prompt_version: PROMPT_VERSION, status: "settled",
      reserved_nano: 1500 * 100 + 6000 * 500, settled_nano: 598_000, input_tokens: 1480, output_tokens: 900 }]);
    expect(w.budget()).toEqual({ reserved_nano: 0, settled_nano: 598_000 });
    for (const t of ["workspaces", "reviews", "conditions", "jobs", "audit_events", "opportunities", "guidance_sections", "evidence_items"])
      expect([t, (w.raw.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n]).toEqual([t, 0]);
  });

  it("a date with a published time: the product keeps the words; only the evaluation adapter formats them", async () => {
    const w = world(), sections = [...input.sections.slice(0, 4), { section_no: 5, heading: "Dates", text: "Applications must be submitted no later than 5:00 p.m. Eastern Time on Wednesday, March 3, 2027." }];
    sdk.reply = reply({ ...modelOutput, conditions: [], required_materials: [], deadlines: [
      { label: "Application deadline", section_no: 5, quote: "Applications must be submitted no later than 5:00 p.m. Eastern Time on Wednesday, March 3, 2027.", date_as_written: "Wednesday, March 3, 2027", time_as_written: "5:00 p.m. Eastern Time", kind: "date_time_zone", role: "application_deadline", superseded: false }] });
    const r = await w.post({ ...body("eval-time-case-1"), input: { ...input, sections } });
    expect(r.json.output.deadlines[0]).toMatchObject({ date: "2027-03-03", time_as_written: "5:00 p.m. Eastern Time", status: "confirmed", refused: null });
    expect(r.json.output.x_deadline).toMatchObject({ date: "2027-03-03", time: "17:00", tz: "eastern time", status: "confirmed" });
  });

  it("x_deadline is the current application deadline whatever it is labeled, never a superseded date or a letter of intent", async () => {
    const w = world(), text = "Letters of intent are due January 15, 2027. Applications must be received by Friday, February 12, 2027.";
    const sections = [...input.sections.slice(0, 4), { section_no: 5, heading: "Dates", text }, { section_no: 6, heading: "Amendment", text: "Applications must now be received by 12:00 noon Central Time on Friday, February 26, 2027." }];
    const d = (o: object) => ({ label: "x", section_no: 5, quote: "", date_as_written: "", time_as_written: null, kind: "date_only", role: "other", superseded: false, ...o });
    const loi = d({ label: "Optional letters of intent", quote: "Letters of intent are due January 15, 2027.", date_as_written: "January 15, 2027" });
    const old = d({ label: "Application deadline (superseded)", quote: "Applications must be received by Friday, February 12, 2027.", date_as_written: "Friday, February 12, 2027", role: "application_deadline", superseded: true });
    const now = d({ label: "Amended closing date", section_no: 6, quote: "Applications must now be received by 12:00 noon Central Time on Friday, February 26, 2027.", date_as_written: "Friday, February 26, 2027", time_as_written: "12:00 noon Central Time", kind: "date_time_zone", role: "application_deadline" });
    sdk.reply = reply({ ...modelOutput, conditions: [], required_materials: [], deadlines: [loi, old, now] });
    let r = await w.post({ ...body("eval-amended-case-1"), input: { ...input, sections } });
    expect(r.json.output.deadlines.map((x: any) => x.status)).toEqual(["confirmed", "superseded", "confirmed"]);
    expect(r.json.output.x_deadline).toMatchObject({ date: "2027-02-26", time: "12:00", tz: "central time", status: "confirmed", state: "one" });
    // Only a letter of intent: there is no application deadline to report, so none is invented from the first date in the list.
    sdk.reply = reply({ ...modelOutput, conditions: [], required_materials: [], deadlines: [loi] });
    r = await w.post({ ...body("eval-amended-case-2"), input: { ...input, sections } });
    expect(r.json.output.x_deadline).toEqual({ date: null, time: null, tz: null, status: null, state: "none" });
    // Two current application deadlines: reported as conflicting, with no date.
    sdk.reply = reply({ ...modelOutput, conditions: [], required_materials: [], deadlines: [{ ...old, superseded: false }, now] });
    r = await w.post({ ...body("eval-amended-case-3"), input: { ...input, sections } });
    expect(r.json.output.x_deadline).toMatchObject({ date: null, state: "conflicting" });
  });

  it("the evaluation-only clock adapter reads a time and leaves the zone words", () => {
    for (const [words, time, tz] of [["12:00 noon Central Time", "12:00", "central time"], ["noon ET", "12:00", "et"], ["5:00 p.m. Eastern Time", "17:00", "eastern time"], ["11:59 PM Pacific Time", "23:59", "pacific time"],
      ["4:30 p.m. local time", "16:30", "local time"], ["12 a.m. ET", "00:00", "et"], ["5 pm", "17:00", null], ["17:00 CET", "17:00", "cet"], ["by 11:59 p.m. ET", "23:59", "et"], ["midnight Eastern", null, null], ["close of business", null, null]] as const)
      expect([words, clockOf(words)]).toEqual([words, { time, tz }]);
    expect(clockOf(null)).toEqual({ time: null, tz: null });
  });

  it("a duplicate run_id is refused with 402 and no second reservation or model call", async () => {
    const w = world();
    expect((await w.post(body("eval-same-run-id"))).status).toBe(200);
    const before = w.budget();
    const again = await w.post(body("eval-same-run-id"));
    expect([again.status, again.json]).toEqual([402, { error: { code: "duplicate_run", message: "The paid call was refused before it was sent. Nothing was spent." } }]);
    expect(sdk.parse).toHaveLength(1);
    expect(w.ledger()).toHaveLength(1);
    expect(w.budget()).toEqual(before);
  });

  it("when the cap is reached it returns 402 and makes no model call", async () => {
    const w = world();
    w.raw.exec("UPDATE budget SET cap_nano = 1000000");   // 0.001 USD: below the 3,150,000 nano-USD worst case for this call
    const r = await w.post(body("eval-over-the-cap"));
    expect([r.status, r.json.error.code]).toEqual([402, "cap_reached"]);
    expect(sdk.parse).toHaveLength(0);
    expect(w.ledger()).toMatchObject([{ run_id: "eval-over-the-cap", status: "refused", settled_nano: null }]);
    expect(w.budget()).toEqual({ reserved_nano: 0, settled_nano: 0 });
    w.raw.exec("UPDATE budget SET cap_nano = 35000000000, kill = 1");
    expect((await w.post(body("eval-kill-switch"))).json.error.code).toBe("kill_switch");
    expect(sdk.parse).toHaveLength(0);
  });

  it("refuses before any call without a key or with a model that has no pinned price", async () => {
    const noKey = await world({ ADMIN_TOKEN: "operator-token" }).post(body("eval-no-key-set"));
    expect([noKey.status, noKey.json.error.code]).toEqual([402, "no_key"]);
    const w = world(), r = await w.post({ ...body("eval-odd-model-1"), model: "some-other-model" });
    expect([r.status, r.json.error.code]).toEqual([402, "unknown_model"]);
    expect(sdk.count + sdk.parse.length).toBe(0);
    expect(w.ledger()).toEqual([]);
  });

  it("a model-side failure is 200 with ok false, the reason and what it cost; nothing is presented as output", async () => {
    const w = world();
    for (const [name, r, reason, detail] of [["refusal", reply(null, "refusal"), "refusal", null], ["truncated", reply(modelOutput, "max_tokens", '{"conditions":[{"kind":"geo'), "truncated", null],
      ["not-json", reply(null, "end_turn", "Here is the review you asked for."), "malformed", "not_json"], ["no-text", { ...reply(null), content: [] }, "malformed", "no_text_block"],
      ["oversized", reply({ ...modelOutput, questions_for_funder: Array.from({ length: 21 }, () => "?") }), "malformed", "out_of_bounds: more items or longer strings than the review accepts"]] as const) {
      sdk.reply = r;
      const res = await w.post(body(`eval-fail-${name}`));
      expect([name, res.status, res.json]).toEqual([name, 200, { ok: false, reason, detail, cost_nano: 598_000 }]);
    }
    // A provider failure is not a model answer: 502, and the ledger row is unknown with its reservation held.
    sdk.reply = new Error("upstream said something with case text in it");
    const down = await w.post(body("eval-provider-down"));
    expect([down.status, down.json.error.code]).toEqual([502, "provider_error"]);
    expect(JSON.stringify(down.json)).not.toContain("case text");
    expect(w.ledger().at(-1)).toMatchObject({ run_id: "eval-provider-down", status: "unknown" });
    expect(w.budget().reserved_nano).toBe(1500 * 100 + 6000 * 500);
  });

  it("a response whose JSON breaks a schema rule is settled and comes back as malformed with a detail, not as an exception", async () => {
    const w = world();
    // The answer arrived and was billed: one condition has a kind the schema does not allow, and the match object is missing.
    sdk.reply = reply({ ...modelOutput, conditions: [cond({ kind: "SECRET MODEL TEXT" })], match: undefined });
    const r = await w.post(body("eval-schema-miss-1"));
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ ok: false, reason: "malformed", detail: "schema: conditions.0.kind invalid_value; match invalid_type", cost_nano: 598_000 });
    expect(JSON.stringify(r.json)).not.toContain("SECRET");   // paths and rule codes only, never what the model wrote
    // Settled from usage: the reservation is gone, the cost is recorded, and the row is not left "unknown".
    expect(w.ledger()).toEqual([{ run_id: "eval-schema-miss-1", purpose: "eval", model: "claude-haiku-5-5", prompt_version: PROMPT_VERSION, status: "settled",
      reserved_nano: 1500 * 100 + 6000 * 500, settled_nano: 598_000, input_tokens: 1480, output_tokens: 900 }]);
    expect(w.budget()).toEqual({ reserved_nano: 0, settled_nano: 598_000 });
    expect(w.raw.prepare("SELECT COUNT(*) AS n FROM reviews").get()).toEqual({ n: 0 });
  });

  it("validates the body and keeps the 16 KB limit", async () => {
    const w = world();
    for (const bad of [{ ...body(), run_id: "short" }, { ...body(), run_id: "has spaces in it" }, { run_id: "eval-missing-model", input }, { ...body(), input: { ...input, sections: [] } }, { ...body(), input: { notice: input.notice } }, "{not json"])
      expect((await w.post(bad)).status).toBe(400);
    expect((await w.post({ ...body(), input: { ...input, evidence: [{ id: "E", title: "t", body: "x".repeat(3000) }, { id: "F", title: "t", body: "x".repeat(3900) }, { id: "G", title: "t", body: "x".repeat(3900) }, { id: "H", title: "t", body: "x".repeat(3900) }, { id: "I", title: "t", body: "x".repeat(3900) }] } })).status).toBe(413);
    expect(sdk.count + sdk.parse.length).toBe(0);
    expect(Buffer.byteLength(JSON.stringify(body()))).toBeLessThan(16 * 1024);
  });
});
