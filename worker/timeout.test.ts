// The 90 second job timeout, with the real meter and a provider client that never answers. No network: the SDK is replaced.
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

const sdk = vi.hoisted(() => ({ parseCalls: 0, timeoutMs: 0 }));
vi.mock("@anthropic-ai/sdk", () => {
  class APIError extends Error { status?: number; }
  class Anthropic {
    static APIError = APIError;
    constructor(o: { timeout: number }) { sdk.timeoutMs = o.timeout; }
    messages = {
      countTokens: async () => ({ input_tokens: 1200 }),
      create: () => { sdk.parseCalls++; return new Promise(() => {}); },   // a slow client: the answer never arrives
    };
  }
  return { default: Anthropic };
});
vi.mock("@anthropic-ai/sdk/helpers/zod", () => ({ zodOutputFormat: () => ({}) }));
const { runJob, seedDemo, getJob, opportunityView } = await import("./domain");
const { d1 } = await import("./lib");

afterEach(() => vi.useRealTimers());

describe("live review job timeout", () => {
  it("after 90 s the job ends as failed with a next action, nothing is stored, and the ledger row is unknown with its reservation held", async () => {
    const raw = new DatabaseSync(":memory:");
    for (const f of readdirSync(new URL("../migrations", import.meta.url)).sort()) raw.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), "utf8"));
    const DB = { prepare: (sql: string) => ({ bind: (...p: never[]) => ({
      run: async () => ({ meta: { changes: Number(raw.prepare(sql).run(...p).changes) } }),
      first: async () => raw.prepare(sql).get(...p) ?? null,
      all: async () => ({ results: raw.prepare(sql).all(...p) }),
    }) }) } as unknown as D1Database;
    const db = d1(DB);
    raw.exec("INSERT INTO workspaces (id, name, kind, created_at) VALUES ('w1','W','demo','2026-11-29')");
    await seedDemo(db, "w1");
    raw.prepare("INSERT INTO jobs (workspace_id, id, kind, status, input, mode, created_at, updated_at) VALUES ('w1', 'slow-job-1', 'eligibility', 'queued', ?, 'live', 't', 't')")
      .run(JSON.stringify({ external_id: "TCAT-NSG-2027", version: 1 }));

    vi.useFakeTimers();
    const run = runJob(db, { ANTHROPIC_API_KEY: "not-a-real-key" }, "w1", "slow-job-1");
    await vi.advanceTimersByTimeAsync(89_000);
    expect((await getJob(db, "w1", "slow-job-1"))!.status).toBe("running");          // still waiting just before the limit
    expect(raw.prepare("SELECT status FROM ledger").get()).toEqual({ status: "reserved" });
    await vi.advanceTimersByTimeAsync(1_500);
    await run;

    expect(sdk.parseCalls).toBe(1);
    expect(sdk.timeoutMs).toBe(60_000);
    const job = (await getJob(db, "w1", "slow-job-1"))!;
    expect(job).toMatchObject({ status: "failed", error: "timeout", result: null, mode: "live" });
    expect(job.next_action).toBe("The review took longer than 90 seconds and was stopped. Nothing was stored. Any charge for that call is held as unknown until an operator reconciles it. You can run the review again.");
    expect((await opportunityView(db, "w1", "TCAT-NSG-2027"))!).toMatchObject({ review: null, conditions: [] });
    // The reservation is the worst case for the call (1200 input tokens and 6000 output tokens at Haiku prices) and it is NOT released.
    const reserved = 1200 * 100 + 6000 * 500;
    expect(raw.prepare("SELECT run_id, status, reserved_nano, settled_nano FROM ledger").all()).toEqual([{ run_id: "w1:slow-job-1", status: "unknown", reserved_nano: reserved, settled_nano: null }]);
    expect(raw.prepare("SELECT reserved_nano, settled_nano FROM budget").get()).toEqual({ reserved_nano: reserved, settled_nano: 0 });
  });
});
