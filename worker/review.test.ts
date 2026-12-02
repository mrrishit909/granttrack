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
  const review = (ex: unknown) => applyReview(db, { ws: "w1", externalId: B, version: 1, runId: "t", model: "test", promptVersion: "eligibility-v3", mode: "recorded", at: "2026-11-30T00:00:00Z" }, Extraction.parse(ex));
  return { raw, db, review, view: async () => (await opportunityView(db, "w1", B))! };
}
const base = { conditions: [], match: { percent_as_written: null, basis: "ambiguous", section_no: null, quote: null }, deadlines: [], required_materials: [], unknowns: [], questions_for_funder: [] };
const cond = (o: object) => ({ kind: "other", section_no: 2, quote: "Open to tax-exempt arts organizations.", requirement: "R", evidence_id: null, profile_field: null, assessment: "unknown", rationale: "why", question: null, ...o });
const due = (o: object) => ({ label: "Deadline", section_no: 6, quote: "Proposals close on March 12, 2027 at 5:00 p.m. Central Time.", date_as_written: "March 12, 2027", time_as_written: null, kind: "date_only", role: "other", superseded: false, ...o });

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
    await w.review({ ...base, conditions: [cond({ section_no: 6, quote: q }), cond({ section_no: 5, quote: q })], required_materials: [{ item: "Final report", section_no: null, quote: q, evidence_id: null }, { item: "Final report", section_no: 6, quote: q, evidence_id: null }] });
    const v = await w.view();
    expect(v.conditions.map((c) => [c.section_no, c.span_status, c.span_note])).toEqual([[6, "verified", null], [5, "ambiguous", "appears 2 times in section 5"]]);
    expect(v.sections.find((s) => s.section_no === 6)!.text.slice(v.conditions[0]!.span!.start, v.conditions[0]!.span!.end)).toBe(q);
    expect(v.review!.required_materials).toMatchObject([{ item: "Final report", section_no: null, quote: q, verified: false, note: "appears 3 times, section needed", on_file: false }, { item: "Final report", section_no: 6, quote: q, verified: true, note: null, on_file: false }]);
  });
});

describe("dates and required materials are extracted with quotes; code stores a date or refuses", () => {
  it("the recorded reviews: a stated deadline is stored as a date, an anticipated or pattern date is not", async () => {
    const w = await setup();
    const a = (await opportunityView(w.db, "w1", "RCF-YCF-2027"))!.review!;
    expect(a.deadlines).toEqual([
      { label: "Application deadline", section_no: 5, quote: "Applications are due Friday, January 22, 2027.", date_as_written: "Friday, January 22, 2027", time_as_written: null, kind: "date_only", role: "application_deadline", superseded: false, candidates: [], verified: true, date: "2027-01-22", refused: null, status: "confirmed" },
      { label: "Decisions", section_no: 5, quote: "Decisions are expected in April 2027.", date_as_written: "April 2027", time_as_written: null, kind: "anticipated", role: "other", superseded: false, candidates: [], verified: true, date: null, refused: "not a full calendar date (day, month and year)", status: "tentative" }]);
    expect(a.deadline_check).toEqual({ state: "one", date: "2027-01-22", status: "confirmed", agrees: true });
    expect(a.required_materials.filter((m) => m.on_file).map((m) => [m.item, m.evidence_title])).toEqual([["IRS determination letter", "IRS determination letter, 2014"], ["Most recent Form 990", "Form 990, FY2025"], ["Audited financial statements", "Audited financial statements, FY2025"]]);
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

describe("round after the first live evaluation", () => {
  it("a superseded deadline is never shown as current, and two current application deadlines are a conflict, not a choice", async () => {
    const w = await setup();
    w.raw.prepare("INSERT INTO guidance_sections VALUES ('w1', ?, 1, 7, 'Amendment 1', 'The deadline in Section 6 is replaced: proposals now close on March 26, 2027. Letters of intent were due January 15, 2027.')").run(B);
    const old = due({ label: "Proposals close", role: "application_deadline", superseded: true }), amended = due({ label: "New closing date", section_no: 7, quote: "The deadline in Section 6 is replaced: proposals now close on March 26, 2027.", date_as_written: "March 26, 2027", role: "application_deadline" });
    const loi = due({ label: "Letters of intent", section_no: 7, quote: "Letters of intent were due January 15, 2027.", date_as_written: "January 15, 2027", role: "other" });
    // The amended date is found whatever the labels say and wherever it sits in the list; the letter of intent is never the deadline.
    for (const order of [[loi, old, amended], [amended, loi, old]]) {
      const r = await w.review({ ...base, deadlines: order });
      expect(r).toMatchObject({ dates: 3, dates_stored: 3, dates_superseded: 1, dates_to_confirm: 0 });
      const v = (await w.view()).review!;
      expect(Object.fromEntries(v.deadlines.map((d) => [d.date, d.status]))).toEqual({ "2027-01-15": "confirmed", "2027-03-12": "superseded", "2027-03-26": "confirmed" });
      // The guidance's deadline is set beside the notice's listed one (12 March in the fixture). They differ, and the view says so.
      expect(v.deadline_check).toEqual({ state: "one", date: "2027-03-26", status: "confirmed", agrees: false });
    }
    // Both left as current: neither is settled.
    await w.review({ ...base, deadlines: [{ ...old, superseded: false }, amended] });
    let v = (await w.view()).review!;
    expect(v.deadlines.map((d) => d.status)).toEqual(["conflicting", "conflicting"]);
    expect(v.deadline_check).toEqual({ state: "conflicting", date: null, status: null, agrees: false });
    // "Superseded" with nothing current to replace it is not accepted.
    await w.review({ ...base, deadlines: [old] });
    v = (await w.view()).review!;
    expect(v.deadlines[0]).toMatchObject({ superseded: false, status: "confirmed" });
    // The same day stated twice is one deadline, not a conflict. No application deadline at all is "none".
    await w.review({ ...base, deadlines: [amended, { ...amended, label: "Restated" }] });
    expect((await w.view()).review!.deadline_check).toMatchObject({ state: "one", date: "2027-03-26" });
    await w.review({ ...base, deadlines: [loi] });
    expect((await w.view()).review!.deadline_check).toMatchObject({ state: "none", date: null });
  });

  it("a numeric date is stored when it has one reading and left for confirmation when it has two", async () => {
    const w = await setup();
    const add = w.raw.prepare("INSERT INTO guidance_sections VALUES ('w1', ?, 1, ?, ?, ?)");
    add.run(B, 7, "Timeline", "Estimated application due date: 06/30/2027. Site visits begin 03/04/2027.");
    const est = due({ label: "Estimated due date", section_no: 7, quote: "Estimated application due date: 06/30/2027.", date_as_written: "06/30/2027", kind: "anticipated", role: "application_deadline" });
    const amb = due({ label: "Site visits", section_no: 7, quote: "Site visits begin 03/04/2027.", date_as_written: "03/04/2027" });
    expect(await w.review({ ...base, deadlines: [est, amb] })).toMatchObject({ dates_stored: 1, dates_to_confirm: 1 });
    let d = (await w.view()).review!.deadlines;
    expect(d[0]).toMatchObject({ date: "2027-06-30", status: "tentative", candidates: [], refused: null });
    expect(d[1]).toMatchObject({ date: null, candidates: ["2027-03-04", "2027-04-03"], refused: "could be Thu 4 Mar 2027 or Sat 3 Apr 2027: confirm which" });
    // An ambiguous application deadline is "unreadable": the view asks for confirmation instead of offering a date.
    await w.review({ ...base, deadlines: [{ ...amb, role: "application_deadline" }] });
    expect((await w.view()).review!.deadline_check).toEqual({ state: "unreadable", date: null, status: null, agrees: false });
    // Only a notice that states its format in words settles it.
    add.run(B, 8, "Format", "All dates in this notice are written MM/DD/YYYY.");
    await w.review({ ...base, deadlines: [amb] });
    d = (await w.view()).review!.deadlines;
    expect(d[0]).toMatchObject({ date: "2027-03-04", candidates: [] });
  });

  it("an anticipated deadline keeps the time the sentence states, as words", async () => {
    const w = await setup();
    await w.review({ ...base, deadlines: [due({ kind: "anticipated", time_as_written: "5:00 p.m. Central Time", role: "application_deadline" })] });
    expect((await w.view()).review!.deadlines[0]).toMatchObject({ date: "2027-03-12", time_as_written: "5:00 p.m. Central Time", status: "tentative" });
  });

  it("a date in the model's own words that is not in what it was shown is removed; a copied date is kept", async () => {
    const w = await setup();
    const r = await w.review({ ...base,
      conditions: [cond({ rationale: "The Form 990 covers FY2025. Whether FY2026 (ended 30 June 2026) has been filed is not shown. Proposals close on March 12, 2027.", question: "Was a return filed for the year to June 30, 2026?" })],
      unknowns: [{ topic: "Fiscal year", why: "The next year would end 2026-06-30." }], questions_for_funder: ["Is March 12, 2027 firm?", "Will you accept a return dated 07/15/2026?"] });
    expect(r.dates_removed_from_text).toBe(4);
    const v = await w.view();
    expect(v.conditions[0]!.rationale).toBe("The Form 990 covers FY2025. Whether FY2026 (ended [a date that is not in the source was removed]) has been filed is not shown. Proposals close on March 12, 2027.");
    expect(v.conditions[0]!.question).toBe("Was a return filed for the year to [a date that is not in the source was removed]?");
    expect(v.review!.unknowns[0]!.why).toBe("The next year would end [a date that is not in the source was removed].");
    expect(v.review!.questions).toEqual(["Is March 12, 2027 firm?", "Will you accept a return dated [a date that is not in the source was removed]?"]);
    // A date that is in an evidence record is in the source: writing it in another form is copying, not computing.
    w.raw.exec("UPDATE evidence_items SET body = body || ' Fiscal year ended 30 June 2025.' WHERE workspace_id = 'w1' AND id = 'EV-05'");
    await w.review({ ...base, conditions: [cond({ rationale: "The return is for the year ended June 30, 2025 (06/30/2025)." })] });
    expect((await w.view()).conditions[0]!.rationale).toBe("The return is for the year ended June 30, 2025 (06/30/2025).");
    expect(REVIEW_SYSTEM).toContain("mention a calendar date only if that same date appears in the supplied text. Never work out a date from another one");
  });

  it("a required document is on file only when a real evidence record is named as that document", async () => {
    const w = await setup(), q = "Applicants must employ at least five full-time staff.";
    const r = await w.review({ ...base, required_materials: [{ item: "Determination letter", section_no: 6, quote: q, evidence_id: "EV-01" }, { item: "Insurance certificate", section_no: 6, quote: q, evidence_id: null },
      { item: "Made-up record", section_no: 6, quote: q, evidence_id: "EV-99" }, { item: "Unverified", section_no: 6, quote: "A sentence that is not in the guidance at all.", evidence_id: "EV-01" }] });
    expect(r).toMatchObject({ materials: 4, materials_unverified: 1, materials_not_on_file: 3 });
    expect((await w.view()).review!.required_materials.map((m) => [m.item, m.on_file, m.evidence_id, m.evidence_title])).toEqual([
      ["Determination letter", true, "EV-01", "IRS determination letter, 2014"], ["Insurance certificate", false, null, null], ["Made-up record", false, null, null], ["Unverified", false, "EV-01", "IRS determination letter, 2014"]]);
  });

  it("the prompt asks for role and superseded, and says what a quote does and does not show", () => {
    expect(REVIEW_SYSTEM).toContain('Set "role" to "application_deadline" only for the date the full application or proposal is due');
    expect(REVIEW_SYSTEM).toContain('the replaced date with "superseded": true and the new date with "superseded": false');
    expect(REVIEW_SYSTEM).toContain("A quote shows only that the sentence is in the guidance.");
  });
});
