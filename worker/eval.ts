// Operator-only evaluation: one labeled case through the same metered call and the same validation the live job uses.
// Nothing here writes workspace data. The only table touched is the spend ledger, by meteredClaude.
import { z } from "zod";
import { PROMPT_VERSION, parseExtraction, reviewRequest, validateReview, type Extraction, type ReviewInput, type ValidatedReview } from "./analyze";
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

// The application deadline for the scorer's optional x_deadline check. EVALUATION ONLY: the product never turns a time
// into a clock value (it keeps the funder's words), so the HH:MM and zone below exist nowhere but in this response.
// Choice rule, stated so results can be read: among validated dates whose label starts with "application deadline"
// (the label the prompt gives as its example), take the one from the highest section number, because an amendment is
// appended as a later section; if no label matches, take the first validated date. If code refused the date, date is null.
function xDeadline(v: ValidatedReview) {
  const named = v.deadlines.filter((d) => /^application deadline/i.test(d.label.trim()));
  const d = named.length ? named.reduce((a, b) => ((b.section_no ?? 0) >= (a.section_no ?? 0) ? b : a)) : v.deadlines[0];
  if (!d) return null;
  const t = d.time_as_written, m = t ? /(\d{1,2})(?::(\d{2}))?\s*([ap])\.?\s?m\.?/i.exec(t) : null;
  const time = m ? `${String((Number(m[1]) % 12) + (m[3]!.toLowerCase() === "p" ? 12 : 0)).padStart(2, "0")}:${m[2] ?? "00"}` : t && /\bnoon\b/i.test(t) ? "12:00" : null;
  const tz = t && time ? t.replace(/(\d{1,2})(?::(\d{2}))?\s*([ap])\.?\s?m\.?|\bnoon\b/i, "").replace(/^[\s,]+|[\s,.]+$/g, "").toLowerCase() || null : null;
  return { date: d.date, time, tz, status: d.status, label: d.label, section_no: d.section_no, date_as_written: d.date_as_written, time_as_written: t, refused: d.refused };
}

// The validated review in the shape evals/granttrack/score.mjs reads (the model's own output schema), after validation:
// "assessment" is the verdict the product would show, an evidence ID that was not supplied is null, and the match basis
// falls back to "ambiguous" when its quote did not verify (the scorer's schema has no "not_stated"; basis_shown carries the product's word).
export function scorable(v: ValidatedReview, ex: Extraction) {
  const verified = v.match.span_status === "verified";
  return {
    conditions: v.conditions.map((c) => ({ kind: c.kind, section_no: c.section_no, quote: c.quote, requirement: c.requirement, evidence_id: c.evidence_id, assessment: c.verdict, rationale: c.rationale,
      model_assessment: c.assessment, span_status: c.span_status, span_note: c.span_note, profile_field: c.profile_field, question: c.question })),
    match: { percent_as_written: ex.match.percent_as_written, basis: verified ? ex.match.basis : "ambiguous", section_no: ex.match.section_no, quote: ex.match.quote,
      basis_shown: verified ? ex.match.basis : "not_stated", verified, span_note: v.match.span_note },
    unknowns: v.unknowns, questions_for_funder: v.questions,
    deadlines: v.deadlines, required_materials: v.materials, x_deadline: xDeadline(v), counts: v.counts,
  };
}

export type EvalResult =
  | { status: 200; body: { ok: true; output: ReturnType<typeof scorable>; raw: Extraction; model: string; prompt_version: string; cost_nano: number; latency_ms: number } | { ok: false; reason: string; cost_nano: number } }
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
  if (!r.ok) return { status: 200, body: { ok: false, reason: r.reason, cost_nano: r.costNano } };
  let ex: Extraction | null = null;
  try { ex = parseExtraction(r.data); } catch { /* schema failure: malformed */ }
  if (!ex) return { status: 200, body: { ok: false, reason: "malformed", cost_nano: r.costNano } };
  const v = validateReview({ sections: new Map(input.sections.map((s) => [s.section_no, s.text])), evidence: new Set(input.evidence.map((e) => e.id)), profile: input.profile }, ex);
  return { status: 200, body: { ok: true, output: scorable(v, ex), raw: ex, model: b.model, prompt_version: PROMPT_VERSION, cost_nano: r.costNano, latency_ms: Date.now() - started } };
}
