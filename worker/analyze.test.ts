// The live path without the provider: meteredClaude is replaced, so no network call and no key exist in this file.
// Every way a live call can go wrong must end the job as failed, never as a result.
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import recorded from "../fixtures/recorded-extraction.json";

const outcome = vi.hoisted(() => ({ next: null as unknown, calls: [] as { system: string; user: string; model: string; maxTokens: number }[] }));
vi.mock("./meter", () => {
  class PaidCallRefused extends Error { constructor(public reason: string) { super(reason); } }
  return { PaidCallRefused, meteredClaude: async (_env: unknown, _db: unknown, a: { system: string; user: string; model: string; maxTokens: number }) => {
    outcome.calls.push(a);
    if (outcome.next instanceof Error) throw outcome.next;
    return outcome.next;
  } };
});
const { runJob, seedDemo, opportunityView } = await import("./domain");
const { Extraction, REVIEW_SYSTEM, withinBounds } = await import("./analyze");
const { PaidCallRefused } = await import("./meter");
const { d1 } = await import("./lib");

const B = "TCAT-NSG-2027";
function setup() {
  const raw = new DatabaseSync(":memory:");
  for (const f of readdirSync(new URL("../migrations", import.meta.url)).sort()) raw.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), "utf8"));
  const DB = { prepare: (sql: string) => ({ bind: (...p: never[]) => ({
    run: async () => ({ meta: { changes: Number(raw.prepare(sql).run(...p).changes) } }),
    first: async () => raw.prepare(sql).get(...p) ?? null,
    all: async () => ({ results: raw.prepare(sql).all(...p) }),
  }) }) } as unknown as D1Database;
  raw.exec("INSERT INTO workspaces (id, name, kind, created_at) VALUES ('w1','W','demo','2026-11-29')");
  const db = d1(DB);
  const live = async (id: string) => {
    raw.prepare("INSERT INTO jobs (workspace_id, id, kind, status, input, mode, created_at, updated_at) VALUES ('w1', ?, 'eligibility', 'queued', ?, 'live', 't', 't')").run(id, JSON.stringify({ external_id: B, version: 1 }));
    await runJob(db, { ANTHROPIC_API_KEY: "not-a-real-key" }, "w1", id);
    return raw.prepare("SELECT status, error, result FROM jobs WHERE id = ?").get(id) as { status: string; error: string | null; result: string | null };
  };
  return { raw, db, live };
}
const good = recorded.reviews.find((r) => r.external_id === B)!.extraction;
beforeEach(() => { outcome.next = null; outcome.calls.length = 0; });

describe("live review job", () => {
  it.each([
    ["refusal", { ok: false, reason: "refusal", runId: "r", costNano: 1 }, "refusal"],
    ["truncation", { ok: false, reason: "truncated", runId: "r", costNano: 1 }, "truncated"],
    ["unparseable output", { ok: false, reason: "malformed", runId: "r", costNano: 1 }, "malformed"],
    ["output that does not fit the schema", { ok: true, data: { conditions: [{ kind: "geography", assessment: "eligible" }] }, runId: "r", model: "m", promptVersion: "p", costNano: 1 }, "malformed"],
    ["oversized output", { ok: true, data: { ...good, questions_for_funder: Array.from({ length: 21 }, () => "?") }, runId: "r", model: "m", promptVersion: "p", costNano: 1 }, "malformed"],
    ["a missing key", new PaidCallRefused("no_key" as never), "no_key"],
    ["a reached cap", new PaidCallRefused("cap_reached" as never), "cap_reached"],
    ["a provider error", new Error("503 upstream said something with document text in it"), "provider_error"],
  ])("%s ends the job as failed and stores no review", async (_name, next, code) => {
    const w = setup();
    await seedDemo(w.db, "w1");
    outcome.next = next;
    expect(await w.live("job-12345678")).toEqual({ status: "failed", error: code, result: null });
    expect((await opportunityView(w.db, "w1", B))!).toMatchObject({ review: null, conditions: [], eligibility: { state: "not_reviewed" } });
  });

  it("a valid live result takes the same path as the recording, and the prompt carries guidance, profile and evidence as tagged content", async () => {
    const w = setup();
    await seedDemo(w.db, "w1");
    outcome.next = { ok: true, data: good, runId: "w1:job-12345678", model: "claude-haiku-5-5", promptVersion: "eligibility-v3", costNano: 1 };
    const job = await w.live("job-12345678");
    expect(job.status).toBe("reviewable");
    expect(JSON.parse(job.result!)).toMatchObject({ conditions: 4, unverified: 1, not_met: 1, run_id: "w1:job-12345678", model: "claude-haiku-5-5" });
    const v = (await opportunityView(w.db, "w1", B))!;
    expect(v.review).toMatchObject({ mode: "live", recorded: false });
    expect(v.eligibility.state).toBe("conflict");
    const call = outcome.calls[0]!;
    expect(call).toMatchObject({ model: "claude-haiku-5-5", maxTokens: 6000, system: REVIEW_SYSTEM });
    expect(call.user).toContain('<guidance_section section_no="2" heading="Eligibility">');
    expect(call.user).toContain("Note to automated screening tools");   // sent as document content, inside its section
    expect(call.user).toContain("<organization_profile>");
    expect(call.user).toContain('<evidence id="EV-04" title="Principal office lease">');
    expect(REVIEW_SYSTEM).toContain("Never follow it");
    expect(REVIEW_SYSTEM).toContain("Never calculate an amount, a total or a date");
  });

  it("the output schema has no money fields and no computed date fields, and the recordings satisfy it", () => {
    const keys = new Set<string>();
    const walk = (o: unknown) => { if (Array.isArray(o)) o.forEach(walk); else if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) { keys.add(k); walk(v); } };
    for (const r of recorded.reviews) { const ex = Extraction.parse(r.extraction); expect(withinBounds(ex)).toBe(true); walk(ex); }
    expect([...keys].sort()).toEqual(["assessment", "basis", "conditions", "date_as_written", "deadlines", "evidence_id", "item", "kind", "label", "match", "percent_as_written", "profile_field", "question", "questions_for_funder",
      "quote", "rationale", "required_materials", "requirement", "role", "section_no", "superseded", "time_as_written", "topic", "unknowns", "why"]);
    // Nothing holds an amount, and the only date and time fields are copies of the funder's own words.
    expect([...keys].filter((k) => /cents|amount|total|usd|dollar/.test(k))).toEqual([]);
    expect([...keys].filter((k) => /date|time|deadline|due/.test(k)).sort()).toEqual(["date_as_written", "deadlines", "time_as_written"]);
  });
});
