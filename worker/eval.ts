// Operator-only evaluation: one labeled case through the same metered call and the same validation the live job uses.
// Nothing here writes workspace data. The only table touched is the spend ledger, by meteredClaude.
import { z } from "zod";
import { PROMPT_VERSION, parseExtraction, reviewRequest, sourceTextOf, validateReview, type Extraction, type ReviewInput, type ValidatedReview } from "./analyze";
import { PaidCallRefused, meteredClaude, type Db } from "./meter";

// The `input` object of a case file, taken verbatim: the same four parts the live job reads from the database.
export const EvalBody = z.object({
  run_id: z.string().regex(/^[A-Za-z0-9._:-]{8,100}$/, "8 to 100 characters of A-Z a-z 0-9 . _ : -"),
  model: z.string().min(1).max(64),
  input: z.object({
    notice: z.object({ title: z.string().max(400), funder: z.string().max(400), award_text: z.string().max(400).nullable() }),
    sections: z.array(z.object({ section_no: z.number().int(), heading: z.string().max(400), text: z.string().max(12_000) })).min(1).max(60),
    profile: z.record(z.string().max(64), z.unknown()),
    evidence: z.array(z.object({ id: z.string().min(1).max(64), title: z.string().max(400), body: z.string().max(4000) })).max(60),
  }),
});

// The application deadline for the scorer's optional x_deadline check: the same one the product compares with the
// notice's listed deadline (applicationDeadline in analyze.ts). A superseded date is never returned, nothing is picked
// by label text, and when the review supports no single date (none, conflicting, or code could not read it) date is null.
// EVALUATION ONLY below this line: the product never turns a time into a clock value (it keeps the funder's words),
// so the HH:MM and zone exist nowhere but in this response.
const CLOCK = /\b(\d{1,2})(?::(\d{2}))?\s*([ap])\.?\s?m\b\.?/i, NOON = /\b(?:12(?::00)?\s*)?noon\b/i, H24 = /\b([01]?\d|2[0-3]):([0-5]\d)\b/;
export function clockOf(words: string | null): { time: string | null; tz: string | null } {
  if (!words) return { time: null, tz: null };
  const c = CLOCK.exec(words), n = c ? null : NOON.exec(words), h = c || n ? null : H24.exec(words), hit = c ?? n ?? h;
  if (!hit) return { time: null, tz: null };   // "midnight", "close of business": not a clock value this adapter will assert
  const time = c ? `${String((Number(c[1]) % 12) + (c[3]!.toLowerCase() === "p" ? 12 : 0)).padStart(2, "0")}:${c[2] ?? "00"}` : n ? "12:00" : `${h![1]!.padStart(2, "0")}:${h![2]}`;
  // The zone is whatever words remain once the whole time expression is taken out ("12:00 noon Central Time" leaves "central time").
  const tz = (words.slice(0, hit.index) + " " + words.slice(hit.index + hit[0].length)).replace(/\b(at|by|on)\b/gi, " ").replace(/\s+/g, " ").replace(/^[\s,.]+|[\s,.]+$/g, "").toLowerCase();
  return { time, tz: tz || null };
}
function xDeadline(v: ValidatedReview) {
  const a = v.application_deadline, d = a.entry;
  if (!d) return { date: null, time: null, tz: null, status: null, state: a.state };
  return { date: d.date, ...clockOf(d.time_as_written), status: d.status, state: a.state, label: d.label, section_no: d.section_no, date_as_written: d.date_as_written, time_as_written: d.time_as_written };
}

// The validated review in the shape evals/granttrack/score.mjs reads (the model's own output schema), after validation:
// "assessment" is the verdict the product would show, an evidence ID that was not supplied is null, and the match basis
// falls back to "ambiguous" when its quote did not verify (the scorer's schema has no "not_stated"; basis_shown carries the product's word).
export function scorable(v: ValidatedReview, ex: Extraction) {
  const verified = v.match.span_status === "verified";
  return {
    conditions: v.conditions.map((c) => ({ kind: c.kind, section_no: c.section_no, quote: c.quote, requirement: c.requirement, evidence_id: c.evidence_id, assessment: c.verdict, rationale: c.rationale,
      model_assessment: c.assessment, span_status: c.span_status, span_note: c.span_note, profile_field: c.profile_field, question: c.question,
      restricts: c.restricts, needs_confirmation: c.needs_confirmation })),
    match: { percent_as_written: ex.match.percent_as_written, basis: verified ? ex.match.basis : "ambiguous", section_no: ex.match.section_no, quote: ex.match.quote,
      basis_shown: verified ? ex.match.basis : "not_stated", verified, span_note: v.match.span_note },
    unknowns: v.unknowns, questions_for_funder: v.questions,
    deadlines: v.deadlines, required_materials: v.materials, application_deadline: { state: v.application_deadline.state, date: v.application_deadline.entry?.date ?? null }, x_deadline: xDeadline(v), counts: v.counts,
  };
}

export type EvalResult =
  | { status: 200; body: { ok: true; output: ReturnType<typeof scorable>; raw: Extraction; model: string; prompt_version: string; cost_nano: number; latency_ms: number } | { ok: false; reason: string; detail: string | null; cost_nano: number } }
  | { status: 402 | 502; body: { error: { code: string; message: string } } };

export async function runEval(env: { ANTHROPIC_API_KEY?: string }, db: Db, b: z.infer<typeof EvalBody>): Promise<EvalResult> {
  const input = b.input as ReviewInput, started = Date.now();
  let r;
  try {
    r = await meteredClaude(env, db, { runId: b.run_id, purpose: "eval", model: b.model, ...reviewRequest(input) });
  } catch (e) {
    if (e instanceof PaidCallRefused) return { status: 402, body: { error: { code: e.reason, message: "The paid call was refused before it was sent. Nothing was spent." } } };
    // Provider text can carry case content, so only a code leaves here. The meter has already released or marked the reservation.
    return { status: 502, body: { error: { code: "provider_error", message: "The provider call failed. Check the ledger row for this run: it is released, or unknown with its reservation held." } } };
  }
  // detail names schema paths and rule codes only (from the meter), or the size rule; never model text.
  if (!r.ok) return { status: 200, body: { ok: false, reason: r.reason, detail: r.detail ?? null, cost_nano: r.costNano } };
  let ex: Extraction | null = null;
  try { ex = parseExtraction(r.data); } catch { /* schema failure: malformed */ }
  if (!ex) return { status: 200, body: { ok: false, reason: "malformed", detail: "out_of_bounds: more items or longer strings than the review accepts", cost_nano: r.costNano } };
  const v = validateReview({ sections: new Map(input.sections.map((s) => [s.section_no, s.text])), evidence: new Set(input.evidence.map((e) => e.id)), profile: input.profile, sourceText: sourceTextOf(input) }, ex);
  return { status: 200, body: { ok: true, output: scorable(v, ex), raw: ex, model: b.model, prompt_version: PROMPT_VERSION, cost_nano: r.costNano, latency_ms: Date.now() - started } };
}
