// What code makes of a review: section-aware quote checks, dates read or refused, required materials, the profile rule,
// questions for unknowns, and "no match required" as a claim that needs its sentence. No model and no network.
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Extraction, MAX_QUOTE_CHARS, REVIEW_SYSTEM, applyReview, withinBounds } from "./analyze";
import { opportunityView, seedDemo } from "./domain";
import { d1 } from "./lib";
import { occurrences, verifyQuote, verifySpan } from "./spans";

const B = "TCAT-NSG-2027";
async function setup() {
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
  // Extra guidance for these tests: a repeated sentence, a wrong weekday, a date with a time, and a profile-only contradiction.
  const add = raw.prepare("INSERT INTO guidance_sections VALUES ('w1', ?, 1, ?, ?, ?)");
  add.run(B, 5, "Reporting", "Grantees must submit a final report. Reports are due Thursday, January 22, 2027. Grantees must submit a final report.");
  add.run(B, 6, "Close-out", "Grantees must submit a final report. Proposals close on March 12, 2027 at 5:00 p.m. Central Time. Applicants must employ at least five full-time staff.");
  const review = (ex: unknown) => applyReview(db, { ws: "w1", externalId: B, version: 1, runId: "t", model: "test", promptVersion: "eligibility-v2", mode: "recorded", at: "2026-11-30T00:00:00Z" }, Extraction.parse(ex));
  return { raw, db, review, view: async () => (await opportunityView(db, "w1", B))! };
}
const base = { conditions: [], match: { percent_as_written: null, basis: "ambiguous", section_no: null, quote: null }, deadlines: [], required_materials: [], unknowns: [], questions_for_funder: [] };
const cond = (o: object) => ({ kind: "other", section_no: 2, quote: "Open to tax-exempt arts organizations.", requirement: "R", evidence_id: null, profile_field: null, assessment: "unknown", rationale: "why", question: null, ...o });
const due = (o: object) => ({ label: "Deadline", section_no: 6, quote: "Proposals close on March 12, 2027 at 5:00 p.m. Central Time.", date_as_written: "March 12, 2027", time_as_written: null, kind: "date_only", ...o });

describe("a repeated sentence can be quoted when the section pins down one occurrence", () => {
  const sections = new Map([[1, "Applicants must be public charities. Budgets are due in May."], [2, "Applicants must be public charities. Applicants must be public charities."], [3, "Budgets are due in May, as noted."]]);
  it("verifies one occurrence in the named section, with offsets into that section", () => {
    const r = verifyQuote(sections, 1, "Applicants must be public charities.");
    expect(r).toMatchObject({ ok: true, section_no: 1, start: 0, end: 36 });
    expect(verifySpan([...sections.values()].join("\n"), "Applicants must be public charities.")).toEqual({ ok: false, reason: "ambiguous" });   // the copied check alone would reject it
    expect(occurrences(sections.get(2)!, "Applicants must be public charities.")).toBe(2);
  });
  it("keeps it unverified, and says why, when no single occurrence can be chosen", () => {
    expect(verifyQuote(sections, null, "Applicants must be public charities.")).toEqual({ ok: false, reason: "ambiguous", note: "appears 3 times, section needed" });
    expect(verifyQuote(sections, 2, "Applicants must be public charities.")).toEqual({ ok: false, reason: "ambiguous", note: "appears 2 times in section 2" });
    expect(verifyQuote(sections, 3, "Applicants must be public charities.")).toEqual({ ok: false, reason: "not_found", note: "not in section 3; found in section 1, 2" });
    expect(verifyQuote(sections, 9, "Budgets are due in May")).toMatchObject({ ok: false, reason: "not_found" });
    expect(verifyQuote(sections, null, "Nothing like this is written anywhere.")).toEqual({ ok: false, reason: "not_found", note: "not found in the guidance" });
    expect(verifyQuote(sections, 1, "short")).toMatchObject({ ok: false, reason: "empty" });
    expect(verifyQuote(sections, null, null)).toMatchObject({ ok: false, reason: "empty" });
  });
  it("with no section named, a sentence that occurs once is found and its section reported", () => {
    expect(verifyQuote(sections, null, "Budgets are due in May, as noted.")).toMatchObject({ ok: true, section_no: 3 });
  });
  it("in a stored review: the same sentence verifies in section 6, and is refused in section 5 and with no section", async () => {
    const w = await setup(), q = "Grantees must submit a final report.";
    await w.review({ ...base, conditions: [cond({ section_no: 6, quote: q }), cond({ section_no: 5, quote: q })], required_materials: [{ item: "Final report", section_no: null, quote: q }, { item: "Final report", section_no: 6, quote: q }] });
    const v = await w.view();
    expect(v.conditions.map((c) => [c.section_no, c.span_status, c.span_note])).toEqual([[6, "verified", null], [5, "ambiguous", "appears 2 times in section 5"]]);
    expect(v.sections.find((s) => s.section_no === 6)!.text.slice(v.conditions[0]!.span!.start, v.conditions[0]!.span!.end)).toBe(q);
    expect(v.review!.required_materials).toEqual([{ item: "Final report", section_no: null, quote: q, verified: false, note: "appears 3 times, section needed" }, { item: "Final report", section_no: 6, quote: q, verified: true, note: null }]);
  });
});

describe("dates and required materials are extracted with quotes; code stores a date or refuses", () => {
  it("the recorded reviews: a stated deadline is stored as a date, an anticipated or pattern date is not", async () => {
    const w = await setup();
    const a = (await opportunityView(w.db, "w1", "RCF-YCF-2027"))!.review!;
    expect(a.deadlines).toEqual([
      { label: "Application deadline", section_no: 5, quote: "Applications are due Friday, January 22, 2027.", date_as_written: "Friday, January 22, 2027", time_as_written: null, kind: "date_only", verified: true, date: "2027-01-22", refused: null, status: "confirmed" },
      { label: "Decisions", section_no: 5, quote: "Decisions are expected in April 2027.", date_as_written: "April 2027", time_as_written: null, kind: "anticipated", verified: true, date: null, refused: "not a full calendar date (day, month and year)", status: "tentative" }]);
    expect(a.required_materials).toHaveLength(8);
    expect(a.required_materials.every((m) => m.verified && m.section_no === 4)).toBe(true);
    expect(a.required_materials.map((m) => m.item)).toContain("Two letters of support");
    const rec = (await import("../fixtures/recorded-extraction.json")).default.reviews.find((r) => r.external_id === B)!.extraction;
    await w.review(rec);
    expect((await w.view()).review!.deadlines).toMatchObject([{ kind: "anticipated", verified: true, date: null, refused: "not a full calendar date (day, month and year)", status: "tentative" }]);
  });
  it("never lets a time into the stored date, and refuses a date code cannot stand behind", async () => {
    const w = await setup();
    const r = await w.review({ ...base, deadlines: [
      due({ kind: "date_time_zone", time_as_written: "5:00 p.m. Central Time" }),                                   // a published time: kept as words, date stored alone
      due({ time_as_written: "5:00 p.m. Central Time" }),                                                             // marked date_only: the time is dropped, not stored
      due({ date_as_written: "March 12, 2027 at 5:00 p.m. Central Time" }),                                           // time inside the date field: refused
      due({ date_as_written: "March 13, 2027" }),                                                                     // not what the sentence says
      due({ kind: "date_time_zone", time_as_written: "11:59 p.m. Eastern" }),                                         // a time the sentence does not state
      due({ section_no: 5, quote: "Reports are due Thursday, January 22, 2027.", date_as_written: "Thursday, January 22, 2027" }),   // 22 Jan 2027 is a Friday
      due({ quote: "Proposals close on March 19, 2027.", date_as_written: "March 19, 2027" }),                        // a sentence that is not in the guidance
      due({ kind: "anticipated", date_as_written: "March 12, 2027" }),                                                // readable, but only an estimate
    ] });
    expect(r).toMatchObject({ dates: 8, dates_stored: 3 });
    const d = (await w.view()).review!.deadlines;
    expect(d.map((x) => [x.date, x.time_as_written, x.status, x.refused])).toEqual([
      ["2027-03-12", "5:00 p.m. Central Time", "confirmed", null],
      ["2027-03-12", null, "confirmed", null],
      [null, null, "confirmed", "contains a time; send the date alone"],
      [null, null, "confirmed", "the date or time as written is not in the quoted sentence"],
      [null, "11:59 p.m. Eastern", "confirmed", "the date or time as written is not in the quoted sentence"],
      [null, null, "confirmed", "the weekday does not match: Fri 22 Jan 2027"],
      [null, null, "confirmed", "quote not verified: not found in the guidance"],
      ["2027-03-12", null, "tentative", null]]);
    expect(d.every((x) => x.date == null || /^\d{4}-\d{2}-\d{2}$/.test(x.date))).toBe(true);
    // The notice's own deadline and the plan are untouched by anything a review extracts.
    expect((await w.view()).current.deadline_date).toBe("2027-03-12");
  });
});

describe("how a condition is assessed against the organization profile", () => {
  it("a profile field that contradicts the rule is not met and is cited; a silent profile is unknown with a question for the funder", async () => {
    const w = await setup();
    await w.review({ ...base, conditions: [
      cond({ kind: "geography", quote: "The applicant's principal office must be located in Aldine, Brecken or Corwith County.", assessment: "not_met", profile_field: "principal_office", rationale: "The profile gives 418 Tannery Row, Harlow County." }),
      cond({ section_no: 6, quote: "Applicants must employ at least five full-time staff.", requirement: "The applicant employs at least five full-time staff.", assessment: "not_met", profile_field: "annual_budget" }),   // not a profile field: silence
      cond({ section_no: 6, quote: "Applicants must employ at least five full-time staff.", requirement: "The applicant employs at least five full-time staff.", assessment: "not_met", profile_field: null }),             // nothing cited
      cond({ assessment: "unknown", requirement: "The applicant is a tax-exempt arts organization.", question: "Does a fiscally sponsored group count as tax-exempt?" }),
      cond({ assessment: "met", evidence_id: "EV-01", question: "ignored when the verdict is not unknown" }),
    ] });
    const c = (await w.view()).conditions;
    expect(c.map((x) => [x.assessment, x.verdict, x.profile_field, x.question])).toEqual([
      ["not_met", "not_met", "principal_office", null],
      ["not_met", "unknown", null, "What would you accept as proof of this: The applicant employs at least five full-time staff."],
      ["not_met", "unknown", null, "What would you accept as proof of this: The applicant employs at least five full-time staff."],
      ["unknown", "unknown", null, "Does a fiscally sponsored group count as tax-exempt?"],
      ["met", "met", null, null]]);
    // An empty profile field is silence too.
    w.raw.exec("UPDATE org_profile SET principal_office = '  ' WHERE workspace_id = 'w1'");
    await w.review({ ...base, conditions: [cond({ quote: "The applicant's principal office must be located in Aldine, Brecken or Corwith County.", assessment: "not_met", profile_field: "principal_office" })] });
    expect((await w.view()).conditions[0]).toMatchObject({ verdict: "unknown", profile_field: null, downgraded: true });
    expect((await w.view()).eligibility).toEqual({ state: "unresolved", conflicts: 0, unknown: 1 });
  });
  it("the prompt states the rule, the quote limit and the date rule in words", () => {
    expect(REVIEW_SYSTEM).toContain(`at most ${MAX_QUOTE_CHARS} characters`);
    expect(MAX_QUOTE_CHARS).toBe(800);
    expect(REVIEW_SYSTEM).toContain('a field of the organization profile (name that field in "profile_field", one of legal_name, entity_type, principal_office, service_area, ages_served, staff, summary)');
    expect(REVIEW_SYSTEM).toContain('Silence is never "not_met". Put the one question the applicant should ask the funder in "question".');
    expect(REVIEW_SYSTEM).toContain("naming the section is what lets it be verified");
    expect(REVIEW_SYSTEM).toContain("Never add a time, a year or a day the text does not state");
    expect(REVIEW_SYSTEM).toContain('"none" is a claim like any other');
    const long = Extraction.parse({ ...base, conditions: [cond({ quote: "x".repeat(MAX_QUOTE_CHARS + 1) })] });
    expect(withinBounds(long)).toBe(false);
    expect(withinBounds(Extraction.parse({ ...base, conditions: [cond({ quote: "x".repeat(MAX_QUOTE_CHARS) })] }))).toBe(true);
  });
});

describe("no match required is a claim that needs its sentence", () => {
  it("with a verified quote it is shown as none; without one it is not stated and the match stays unresolved", async () => {
    const w = await setup();
    await w.review({ ...base, match: { percent_as_written: null, basis: "none", section_no: 3, quote: "No match is required." } });
    let v = await w.view();
    expect(v.review!.match_read).toMatchObject({ basis: "none", claimed: "none", verified: true });
    expect(v.match).toMatchObject({ status: "no_match_required", none_unsupported: false });
    for (const match of [{ percent_as_written: null, basis: "none", section_no: null, quote: null }, { percent_as_written: null, basis: "none", section_no: 3, quote: "Matching funds are not needed for this grant." }]) {
      await w.review({ ...base, match });
      v = await w.view();
      expect(v.review!.match_read).toMatchObject({ basis: "not_stated", claimed: "none", verified: false });
      expect(v.match).toMatchObject({ status: "pending_clarification", none_unsupported: true, readings: [] });
    }
    // An unverified claim of any other basis is treated the same way.
    await w.review({ ...base, match: { percent_as_written: "20%", basis: "total_project_cost", section_no: 3, quote: "A match of 20% of total project cost is required." } });
    expect((await w.view()).review!.match_read).toMatchObject({ basis: "not_stated", claimed: "total_project_cost", note: "not found in the guidance" });
  });
});
