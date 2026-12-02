// The rules the commission assigns to code. The three acceptance cases are named "acceptance: ...".
import { describe, expect, it } from "vitest";
import fixture from "../fixtures/synthetic-case.json";
import { addDays, buildIcs, buildPlan, dayDiff, decisionBlocked, effectiveVerdict, eligibility, fmtDate, freshness, isDateOnly, lineStatus, matchFor, matchReview, mondayOf, nextDeadline,
  parseIcs, parseWrittenDate, findDates, statedNumericOrder, planSentence, reminders, usd, zonedToUtc, type IcsEvent, type Lane, type MatchLine } from "./rules";

const lanes: Lane[] = fixture.members.filter((m) => m.weekly_hours != null).map((m) => ({ id: m.id, name: m.display_name, title: m.title, weekly_hours: m.weekly_hours!, hours_exceptions: m.hours_exceptions as Record<string, number> }));
const TODAY = "2026-12-09", PUBLISHED = "2027-01-22";
const plan = (deadline: string, confirmed = true, baseline = PUBLISHED) => buildPlan({ deadline, confirmed, baseline, today: TODAY, tasks: fixture.tasks, lanes });
const line = (o: Partial<MatchLine>): MatchLine => ({ id: "L", label: "x", amount_cents: 100_000, verifiable: true, not_other_federal: true, non_federal_source: true, ...o });

describe("match arithmetic, integer cents", () => {
  it("20% of total project cost on an $80,000 grant is a $100,000 project and a $20,000 match", () => {
    expect(matchFor(8_000_000, 2000, "total_project_cost")).toEqual({ basis: "total_project_cost", match_cents: 2_000_000, total_cents: 10_000_000 });
  });
  it("20% of the grant amount on the same grant is a $16,000 match and a $96,000 project", () => {
    expect(matchFor(8_000_000, 2000, "grant_amount")).toEqual({ basis: "grant_amount", match_cents: 1_600_000, total_cents: 9_600_000 });
  });
  it("a fraction of a cent rounds up, because a match is a minimum", () => {
    const r = matchFor(10_001, 3333, "total_project_cost");               // 100.01 USD at 33.33%
    expect(r.match_cents).toBe(5000);                                     // 10001 * 3333 / 6667 = 4999.77...
    expect(r.match_cents * 10_000).toBeGreaterThanOrEqual(r.total_cents * 3333);          // the share is met
    expect((r.match_cents - 1) * 10_000).toBeLessThan((r.total_cents - 1) * 3333);        // and one cent less would not meet it
    expect(matchFor(333, 3333, "grant_amount").match_cents).toBe(111);    // 110.9889 rounds up
    expect(matchFor(8_000_000, 0, "total_project_cost").match_cents).toBe(0);
  });
  it("refuses input that is not whole cents, or a percent of 100 or more", () => {
    expect(() => matchFor(80_000.5, 2000, "grant_amount")).toThrow(RangeError);
    expect(() => matchFor(-1, 2000, "grant_amount")).toThrow(RangeError);
    expect(() => matchFor(8_000_000, 20.5, "total_project_cost")).toThrow(RangeError);
    expect(() => matchFor(8_000_000, 50_001, "grant_amount")).toThrow(/0 to 500 percent/);
  });
  it("handles every valid percentage: a 1:1 match, 50 percent of total, and zero", () => {
    // 1:1 is 100 percent of the grant amount. The same requirement written as a share of total project cost is 50 percent.
    expect(matchFor(8_000_000, 10_000, "grant_amount")).toEqual({ basis: "grant_amount", match_cents: 8_000_000, total_cents: 16_000_000 });
    expect(matchFor(8_000_000, 5000, "total_project_cost")).toEqual({ basis: "total_project_cost", match_cents: 8_000_000, total_cents: 16_000_000 });
    expect(matchFor(8_000_000, 20_000, "grant_amount").match_cents).toBe(16_000_000);          // 2:1
    expect(matchFor(8_000_000, 9999, "total_project_cost").match_cents).toBe(79_992_000_000);   // 99.99 percent: valid, and enormous
    expect(matchFor(8_000_000, 0, "grant_amount")).toEqual({ basis: "grant_amount", match_cents: 0, total_cents: 8_000_000 });
    expect(matchFor(0, 2000, "total_project_cost").match_cents).toBe(0);
    expect(matchFor(100_000_000_000, 50_000, "grant_amount").match_cents).toBe(500_000_000_000);   // the largest input stays exact
  });
  it("rejects a share of total project cost at or above 100 percent, with a message that says why", () => {
    expect(() => matchFor(8_000_000, 10_000, "total_project_cost")).toThrow(/must be under 100 percent; 100 percent or more only makes sense as a percent of the grant amount/);
    expect(() => matchFor(8_000_000, 15_000, "total_project_cost")).toThrow(RangeError);
    // Unconfirmed at 100 percent: the total-cost reading does not exist, so one reading is shown and the basis is still not confirmed by code.
    const r = matchReview({ grant_cents: 8_000_000, percent_bp: 10_000, basis: "unconfirmed", lines: [] });
    expect(r).toMatchObject({ status: "pending_clarification", total_reading_possible: false, difference_cents: 0 });
    expect(r.readings.map((x) => [x.basis, x.match_cents])).toEqual([["grant_amount", 8_000_000]]);
  });
  it("acceptance: ambiguous guidance remains unresolved (both readings shown, status pending clarification)", () => {
    const r = matchReview({ grant_cents: 8_000_000, percent_bp: 2000, basis: "unconfirmed", lines: [] });
    expect(r.status).toBe("pending_clarification");
    expect(r.readings.map((x) => [x.basis, x.match_cents, x.total_cents])).toEqual([["total_project_cost", 2_000_000, 10_000_000], ["grant_amount", 1_600_000, 9_600_000]]);
    expect(r.difference_cents).toBe(400_000);
    // Only a confirmed basis produces a single figure.
    const d = matchReview({ grant_cents: 8_000_000, percent_bp: 2000, basis: "total_project_cost", lines: [] });
    expect(d.status).toBe("determined");
    expect(d.readings).toHaveLength(1);
    expect(matchReview({ grant_cents: 12_000_000, percent_bp: 0, basis: "none", lines: [] })).toMatchObject({ status: "no_match_required", readings: [] });
  });
  it("2 CFR 200.306 checks are fields on each line: only a line passing all three is counted", () => {
    expect(lineStatus(line({}))).toEqual({ state: "counted", reasons: [] });
    expect(lineStatus(line({ verifiable: null }))).toEqual({ state: "pending", reasons: ["Records not yet confirmed"] });
    expect(lineStatus(line({ non_federal_source: false }))).toEqual({ state: "excluded", reasons: ["Paid from federal funds"] });
    expect(lineStatus(line({ not_other_federal: false, verifiable: null }))).toEqual({ state: "excluded", reasons: ["Already counted toward another federal award"] });
    const tri = (v: number | null) => (v == null ? null : v === 1);
    const r = matchReview({ grant_cents: 8_000_000, percent_bp: 2000, basis: "unconfirmed",
      lines: fixture.match_lines.map((l) => ({ ...l, verifiable: tri(l.verifiable), not_other_federal: tri(l.not_other_federal), non_federal_source: tri(l.non_federal_source) })) });
    expect([r.counted_cents, r.pending_cents, r.excluded_cents]).toEqual([900_000, 1_200_000, 500_000]);
    expect(r.readings.map((x) => x.shortfall_cents)).toEqual([1_100_000, 700_000]);
    expect(usd(2_000_000)).toBe("$20,000");
    expect(usd(10_001)).toBe("$100.01");
  });
});

describe("workback: tasks are offsets from the deadline", () => {
  it("at the published deadline nothing has moved and one week is over capacity", () => {
    const p = plan(PUBLISHED);
    expect(p.counts).toEqual({ total: 33, moved: 0, fixed: 4, past: 0, over: 3, after: 0, unowned: 4 });
    expect(p.view_start).toBe("2026-12-07");
    expect(p.items.filter((i) => i.over).map((i) => [i.owner_id, i.week_start])).toEqual([["M", "2027-01-04"], ["M", "2027-01-04"], ["M", "2027-01-04"]]);
    expect(planSentence(p)).toBe("Deadline Fri 22 Jan 2027, Confirmed. No tasks moved. 0 tasks in the past, 3 in an over-capacity week.");
  });
  it("moving the deadline recomputes every non-fixed task, leaves fixed dates, and counts moved, fixed, past and over-capacity", () => {
    const p = plan("2027-01-15", false);
    expect(p.counts).toEqual({ total: 33, moved: 29, fixed: 4, past: 5, over: 8, after: 0, unowned: 4 });
    for (const i of p.items) {
      const t = fixture.tasks.find((x) => x.id === i.id)!;
      if (t.fixed_date) expect([i.date, i.was, i.status]).toEqual([t.fixed_date, null, t.fixed_status]);
      else expect([i.date, i.was, i.status]).toEqual([addDays("2027-01-15", -t.offset_days!), addDays(PUBLISHED, -t.offset_days!), "tentative"]);
    }
    expect(p.items.filter((i) => i.flags.includes("In the past")).map((i) => i.date)).toEqual(["2026-12-02", "2026-12-03", "2026-12-04", "2026-12-07", "2026-12-08"]);
    // The office is closed in the week of 28 Dec: capacity 0, so anything landing there is over.
    expect(p.items.filter((i) => i.week_start === "2026-12-28").every((i) => i.owner_id === null || i.over)).toBe(true);
    expect(planSentence(p)).toBe("Deadline moved 7 days earlier to Fri 15 Jan 2027, Tentative until confirmed. 29 tasks moved, 4 fixed dates stayed. 5 tasks in the past, 8 in an over-capacity week.");
  });
  it("a fixed date that must come before the deadline is flagged when the deadline passes it", () => {
    const p = plan("2027-01-11", false);
    expect(p.counts.after).toBe(1);
    expect(p.items.find((i) => i.title.startsWith("Funder applicant webinar"))!.flags).toContain("Falls after the deadline");
    expect(planSentence(p)).toContain("1 fixed date now after the deadline");
  });
  it("a moved date is tentative until someone confirms it; the funder's published confirmed date is confirmed", () => {
    const pub = { date: PUBLISHED, confirmed: true }, cur = { date: PUBLISHED, confirmed: true };
    expect(nextDeadline(cur, pub, { date: "2027-01-15" })).toEqual({ date: "2027-01-15", confirmed: false });
    expect(nextDeadline({ date: "2027-01-15", confirmed: false }, pub, { date: "2027-01-15", confirmed: true })).toEqual({ date: "2027-01-15", confirmed: true });
    expect(nextDeadline({ date: "2027-01-15", confirmed: true }, pub, { date: PUBLISHED })).toEqual({ date: PUBLISHED, confirmed: true });
    expect(nextDeadline({ date: "2027-03-01", confirmed: false }, { date: "2027-03-12", confirmed: false }, { date: "2027-03-12" })).toEqual({ date: "2027-03-12", confirmed: false });
  });
});

describe("dates", () => {
  it("a calendar date is exactly YYYY-MM-DD: anything with a time, a zone or an impossible day is not one", () => {
    for (const ok of ["2027-01-22", "2028-02-29"]) expect(isDateOnly(ok)).toBe(true);
    for (const bad of ["2027-01-22T00:00:00Z", "2027-01-22T17:00", "2027-01-22 17:00", "2027-1-22", "2027-02-30", "2027-13-01", "22 Jan 2027", "", null, 20270122]) expect(isDateOnly(bad)).toBe(false);
    expect(addDays("2027-01-22", -44)).toBe("2026-12-09");
    expect(addDays("2027-03-13", 1)).toBe("2027-03-14");     // across a US daylight-saving change: still one calendar day
    expect(dayDiff("2027-01-15", "2027-01-22")).toBe(-7);
    expect(mondayOf("2026-12-09")).toBe("2026-12-07");
    expect(mondayOf("2026-12-13")).toBe("2026-12-07");
    expect(fmtDate("2027-01-22", true)).toBe("Fri 22 Jan 2027");
  });
  it("reminders derive only from a confirmed deadline, at 09:00 in the member's time zone", () => {
    expect(reminders("2027-01-22", false, "America/Chicago")).toEqual([]);
    expect(reminders("2027-01-22", true, "America/Chicago")).toEqual([
      { days_before: 7, date: "2027-01-15", local_time: "09:00", time_zone: "America/Chicago", at_utc: "2027-01-15T15:00:00.000Z" },
      { days_before: 1, date: "2027-01-21", local_time: "09:00", time_zone: "America/Chicago", at_utc: "2027-01-21T15:00:00.000Z" }]);
    expect(reminders("2027-01-22", true, "Asia/Kolkata").map((r) => r.at_utc)).toEqual(["2027-01-15T03:30:00.000Z", "2027-01-21T03:30:00.000Z"]);
    expect(zonedToUtc("2027-07-01", 9, "America/Chicago")).toBe("2027-07-01T14:00:00.000Z");   // daylight time
    expect(zonedToUtc("2027-03-14", 9, "America/Chicago")).toBe("2027-03-14T14:00:00.000Z");   // the morning clocks change
    expect(reminders("2027-01-22", true, "America/Chicago", "2027-01-16").map((r) => r.days_before)).toEqual([1]);   // one already gone by
  });
});

describe("a date as written becomes a calendar date only when code can read it", () => {
  it("reads the forms guidance uses and returns a ten-character date, never a time", () => {
    for (const [text, date] of [["Friday, January 22, 2027", "2027-01-22"], ["January 22, 2027", "2027-01-22"], ["Jan. 22, 2027", "2027-01-22"], ["22 January 2027", "2027-01-22"],
      ["Fri 15 Jan 2027", "2027-01-15"], ["March 1st, 2027", "2027-03-01"], ["2027-02-26", "2027-02-26"], ["  FRIDAY,  February 26, 2027 ", "2027-02-26"]] as const)
      expect([text, parseWrittenDate(text)]).toEqual([text, { date }]);
  });
  it("refuses anything it would have to complete, guess or strip", () => {
    for (const [text, why] of [["April 2027", /not a full calendar date/], ["the second Friday of March", /not a full calendar date/], ["January 22", /not a full calendar date/], ["01/02/27", /two digits/], ["late April", /not a full calendar date/],
      ["Thursday, January 22, 2027", /weekday does not match: Fri 22 Jan 2027/], ["February 30, 2027", /no such day/], ["Smarch 3, 2027", /month not recognized/],
      ["January 22, 2027 at 5:00 p.m. ET", /contains a time/], ["January 22, 2027 5pm", /contains a time/], ["2027-01-22T17:00:00Z", /contains a time/], ["", /not a full calendar date/]] as const) {
      const r = parseWrittenDate(text);
      expect("refused" in r && why.test(r.refused), `${text} -> ${JSON.stringify(r)}`).toBe(true);
    }
  });
});

describe("numeric dates: read when only one reading is possible, never guessed", () => {
  it("a field over 12 settles the order, in either position and with any of the usual separators", () => {
    for (const [text, date] of [["06/30/2027", "2027-06-30"], ["10/31/2028", "2028-10-31"], ["30/06/2027", "2027-06-30"], ["6/30/2027", "2027-06-30"], ["30.06.2027", "2027-06-30"], ["06-30-2027", "2027-06-30"],
      ["07/07/2027", "2027-07-07"], ["Wednesday, 06/30/2027", "2027-06-30"]] as const)
      expect([text, parseWrittenDate(text)]).toEqual([text, { date }]);
  });
  it("an ambiguous numeric date is refused with both readings, so a person confirms it", () => {
    expect(parseWrittenDate("03/04/2027")).toEqual({ refused: "could be Thu 4 Mar 2027 or Sat 3 Apr 2027: confirm which", candidates: ["2027-03-04", "2027-04-03"] });
    expect(parseWrittenDate("01/02/2027")).toMatchObject({ candidates: ["2027-01-02", "2027-02-01"] });
    // A stated weekday can settle it, because only one reading falls on that day. That is reading, not guessing.
    expect(parseWrittenDate("Thursday, 03/04/2027")).toEqual({ date: "2027-03-04" });
    expect(parseWrittenDate("Saturday, 03/04/2027")).toEqual({ date: "2027-04-03" });
    expect(parseWrittenDate("Friday, 03/04/2027")).toEqual({ refused: "no such day in the calendar" });
    for (const bad of ["13/13/2027", "00/10/2027", "02/30/2027", "31/11/2027"]) expect(parseWrittenDate(bad)).toMatchObject({ refused: "no such day in the calendar" });
    expect(parseWrittenDate("06/30/27")).toEqual({ refused: "the year has two digits; not read" });
  });
  it("uses a date format only when the notice states it in words", () => {
    expect(statedNumericOrder("All dates are written MM/DD/YYYY.")).toBe("mdy");
    expect(statedNumericOrder("Dates use the format dd-mm-yyyy throughout.")).toBe("dmy");
    expect(statedNumericOrder("Estimated application due date: 06/30/2027. Install by 10/31/2028.")).toBeNull();   // using a format is not stating it
    expect(statedNumericOrder("Use MM/DD/YYYY or DD/MM/YYYY.")).toBeNull();
    expect(parseWrittenDate("03/04/2027", "mdy")).toEqual({ date: "2027-03-04" });
    expect(parseWrittenDate("03/04/2027", "dmy")).toEqual({ date: "2027-04-03" });
    expect(parseWrittenDate("30/06/2027", "mdy")).toEqual({ refused: "no such day in the calendar" });   // the stated format is not overridden
  });
  it("finds the full dates written in a text, with every day each could mean", () => {
    expect(findDates("FY ending 30 June 2025. Filed on November 14, 2025; due 2027-01-22 and 06/30/2027, maybe 03/04/2027. Expected late April 2027.")).toEqual([
      { raw: "30 June 2025", days: ["2025-06-30"] }, { raw: "November 14, 2025", days: ["2025-11-14"] }, { raw: "2027-01-22", days: ["2027-01-22"] }, { raw: "06/30/2027", days: ["2027-06-30"] },
      { raw: "03/04/2027", days: ["2027-03-04", "2027-04-03"] }]);
    expect(findDates("No dates here, only $1,500 and section 4.2.")).toEqual([]);
  });
});

describe("ICS export", () => {
  const events: IcsEvent[] = [
    { uid: "deadline@granttrack", date: "2027-01-15", status: "confirmed", summary: "Funder deadline (Confirmed): Riverbend Community Foundation, Youth Creative Futures Fund; 2027 cycle", description: "Date only.", alarm_days_before: [7, 1] },
    { uid: "T-32@granttrack", date: "2027-01-12", status: "tentative", summary: "Funder applicant webinar (date estimated from last cycle)", alarm_days_before: [1] },
    { uid: "T-05@granttrack", date: "2026-12-31", status: "tentative", summary: "Request letter of support: Harlow County Public Schools, Office of Arts Education and Community Partnerships (Tentative, Mateus Villanueva-Reyes)" },
  ];
  const text = buildIcs({ name: "Riverbend", stamp: "2026-12-09T15:04:05.123Z", events });

  it("acceptance: date-only deadlines never acquire an invented time (the file is parsed back)", () => {
    const back = parseIcs(text);
    expect(back).toHaveLength(3);
    for (const e of back) {
      expect(e.start_params).toBe("VALUE=DATE");
      expect(e.end_params).toBe("VALUE=DATE");
      expect(e.start).toMatch(/^\d{8}$/);
      expect(e.end).toMatch(/^\d{8}$/);
    }
    expect(back.map((e) => [e.start, e.end])).toEqual([["20270115", "20270116"], ["20270112", "20270113"], ["20261231", "20270101"]]);
    // Outside DTSTAMP (when the file was made) there is no clock time anywhere in the file.
    expect(text.replace(/^DTSTAMP:.*$/gm, "")).not.toMatch(/\d{8}T\d{6}/);
    expect(text).toContain("DTSTAMP:20261209T150405Z");
    expect(() => buildIcs({ name: "x", stamp: "2026-12-09T15:04:05Z", events: [{ ...events[0]!, date: "2027-01-15T17:00:00Z" }] })).toThrow(RangeError);
  });
  it("marks tentative events STATUS:TENTATIVE and gives alarms only to confirmed ones", () => {
    const back = parseIcs(text);
    expect(back.map((e) => e.status)).toEqual(["CONFIRMED", "TENTATIVE", "TENTATIVE"]);
    expect(back.map((e) => e.alarms)).toEqual([["-PT159H", "-PT15H"], [], []]);
  });
  it("folds long lines at 75 octets and escapes text, and both survive the round trip", () => {
    for (const l of text.split("\r\n")) expect(new TextEncoder().encode(l).length).toBeLessThanOrEqual(75);
    expect(text.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect(parseIcs(text).map((e) => e.summary)).toEqual(events.map((e) => e.summary));
    const unfolded = text.replace(/\r\n /g, "");
    expect(unfolded).toContain(String.raw`Foundation\, Youth Creative Futures Fund\; 2027`);
    expect(() => parseIcs("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nEND:VCALENDAR\r\n")).toThrow();
  });
});

describe("eligibility gate", () => {
  const met = { verdict: "met" as const }, not = { verdict: "not_met" as const }, unk = { verdict: "unknown" as const };
  it("acceptance: a fit score cannot erase an eligibility conflict", () => {
    const e = eligibility([met, not, met]);
    expect(e).toEqual({ state: "conflict", conflicts: 1, unknown: 0 });
    // The gate has no parameter for fit or readiness: there is nothing to pass a score into.
    expect(decisionBlocked.length).toBe(3);
    expect(decisionBlocked("pursue", e, true)).toMatchObject({ code: "eligibility_conflict" });
    expect(decisionBlocked("pass", e, true)).toBeNull();
    expect(decisionBlocked("undecided", e, true)).toBeNull();
  });
  it("pursue also needs a review, and one made on the current notice version", () => {
    expect(decisionBlocked("pursue", eligibility([]), true)).toMatchObject({ code: "not_reviewed" });
    expect(decisionBlocked("pursue", eligibility([met, unk]), false)).toMatchObject({ code: "review_stale" });
    expect(eligibility([met, unk])).toEqual({ state: "unresolved", conflicts: 0, unknown: 1 });
    expect(decisionBlocked("pursue", eligibility([met, unk]), true)).toBeNull();   // an open unknown is recorded, not hidden, and does not block
    expect(eligibility([met, met]).state).toBe("clear");
  });
  it("an unverified quote proves nothing either way, and met needs a real evidence record", () => {
    const both = { evidence: true, profile: true }, none = { evidence: false, profile: false };
    expect(effectiveVerdict("met", false, both)).toBe("unknown");
    expect(effectiveVerdict("not_met", false, both)).toBe("unknown");
    expect(effectiveVerdict("met", true, none)).toBe("unknown");
    expect(effectiveVerdict("met", true, { evidence: false, profile: true })).toBe("unknown");   // a profile line is not proof that a rule is met
    expect(effectiveVerdict("met", true, both)).toBe("met");
  });
  it("not met needs a contradiction (an evidence record or a profile field); a silent profile is unknown", () => {
    expect(effectiveVerdict("not_met", true, { evidence: true, profile: false })).toBe("not_met");
    expect(effectiveVerdict("not_met", true, { evidence: false, profile: true })).toBe("not_met");
    expect(effectiveVerdict("not_met", true, { evidence: false, profile: false })).toBe("unknown");
    expect(effectiveVerdict("unknown", true, { evidence: true, profile: true })).toBe("unknown");
  });
});

describe("source freshness", () => {
  it("reports fresh, stale, failed and never from the stored sync state", () => {
    expect(freshness({ last_ok_at: "2026-12-03T15:04:00Z", last_attempt_at: "2026-12-03T15:04:00Z", last_error: null }, "2026-12-09")).toEqual({ state: "fresh", age_days: 6 });
    expect(freshness({ last_ok_at: "2026-11-20T15:04:00Z", last_attempt_at: "2026-11-20T15:04:00Z", last_error: null }, "2026-12-09")).toEqual({ state: "stale", age_days: 19 });
    expect(freshness({ last_ok_at: "2026-12-03T15:04:00Z", last_attempt_at: "2026-12-08T09:00:00Z", last_error: "not_connected" }, "2026-12-09")).toEqual({ state: "failed", age_days: 6 });
    expect(freshness({ last_ok_at: null, last_attempt_at: "2026-12-08T09:00:00Z", last_error: "not_connected" }, "2026-12-09")).toEqual({ state: "failed", age_days: null });
    expect(freshness({ last_ok_at: null, last_attempt_at: null, last_error: null }, "2026-12-09").state).toBe("never");
  });
});
