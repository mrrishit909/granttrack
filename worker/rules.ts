// Everything the commission assigns to code, never to the model: calendar dates, match arithmetic,
// the workback plan, reminders, the ICS file and the pursue gate. Pure functions with no I/O, so the
// Worker, the landing page and the tests all run the same code.

/* ---------- dates: a calendar day is a 'YYYY-MM-DD' string and never gains a time ---------- */

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], MO = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// Day numbers since 1970-01-01. Date is used only as a calendar calculator at UTC midnight; no value with a time leaves this file.
const toDay = (s: string) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10)) / 864e5;
const fromDay = (n: number) => new Date(n * 864e5).toISOString().slice(0, 10);

export const isDateOnly = (s: unknown): s is string => typeof s === "string" && DATE.test(s) && fromDay(toDay(s)) === s;
export const addDays = (d: string, n: number) => fromDay(toDay(d) + n);
export const dayDiff = (a: string, b: string) => toDay(a) - toDay(b);
export const mondayOf = (d: string) => addDays(d, -((new Date(toDay(d) * 864e5).getUTCDay() + 6) % 7));
export function fmtDate(d: string, year = false): string {
  const x = new Date(toDay(d) * 864e5);
  return `${WD[x.getUTCDay()]} ${x.getUTCDate()} ${MO[x.getUTCMonth()]}${year ? " " + x.getUTCFullYear() : ""}`;
}
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/* ---------- match arithmetic: integer cents, basis points, both readings ---------- */

export type MatchBasis = "total_project_cost" | "grant_amount";
const MAX_GRANT_CENTS = 100_000_000_000; // 1 billion USD
export const MAX_MATCH_BP = 50_000;      // 500 percent of the grant. With the grant cap this keeps grant * percent inside exact integer range
const ceilDiv = (a: number, b: number) => (a - (a % b)) / b + (a % b ? 1 : 0);

// percent of total project cost: match = grant * p / (1 - p), total = grant + match (no other sources).
// percent of grant amount:       match = grant * p,           total = grant + match.
// A match is a minimum, so a fraction of a cent rounds up.
export function matchFor(grantCents: number, percentBp: number, basis: MatchBasis): { basis: MatchBasis; match_cents: number; total_cents: number } {
  if (!Number.isInteger(grantCents) || grantCents < 0 || grantCents > MAX_GRANT_CENTS) throw new RangeError("grant must be whole cents between 0 and 1 billion USD");
  if (!Number.isInteger(percentBp) || percentBp < 0 || percentBp > MAX_MATCH_BP) throw new RangeError("match percent must be a whole number of basis points from 0 to 500 percent");
  // A share of total project cost cannot reach 100 percent: the grant would be nothing. A percent of the grant can (1:1 is 100 percent).
  if (basis === "total_project_cost" && percentBp >= 10_000) throw new RangeError("a match measured on total project cost must be under 100 percent; 100 percent or more only makes sense as a percent of the grant amount");
  const match = basis === "grant_amount" ? ceilDiv(grantCents * percentBp, 10_000) : ceilDiv(grantCents * percentBp, 10_000 - percentBp);
  return { basis, match_cents: match, total_cents: grantCents + match };
}

// 2 CFR 200.306(b) checks kept as fields on each line: true, false, or null when nobody has confirmed it yet.
export type MatchLine = { id: string; label: string; amount_cents: number; verifiable: boolean | null; not_other_federal: boolean | null; non_federal_source: boolean | null };
export function lineStatus(l: MatchLine): { state: "counted" | "pending" | "excluded"; reasons: string[] } {
  const checks: [boolean | null, string, string][] = [
    [l.verifiable, "Not verifiable from your records", "Records not yet confirmed"],
    [l.not_other_federal, "Already counted toward another federal award", "Not yet confirmed that it is not counted on another federal award"],
    [l.non_federal_source, "Paid from federal funds", "Source of funds not yet confirmed"],
  ];
  const failed = checks.filter((c) => c[0] === false).map((c) => c[1]);
  if (failed.length) return { state: "excluded", reasons: failed };
  const open = checks.filter((c) => c[0] === null).map((c) => c[2]);
  return open.length ? { state: "pending", reasons: open } : { state: "counted", reasons: [] };
}

export type MatchInput = { grant_cents: number; percent_bp: number; basis: "unconfirmed" | "none" | MatchBasis; lines: MatchLine[] };
export function matchReview(m: MatchInput) {
  const lines = m.lines.map((l) => ({ ...l, ...lineStatus(l) }));
  const sum = (s: string) => lines.filter((l) => l.state === s).reduce((n, l) => n + l.amount_cents, 0);
  const counted = sum("counted");
  const reading = (b: MatchBasis) => { const r = matchFor(m.grant_cents, m.percent_bp, b); return { ...r, shortfall_cents: Math.max(0, r.match_cents - counted) }; };
  const none = m.basis === "none" || m.percent_bp === 0;
  // An unconfirmed basis is never resolved by code: both readings stay, and the status says why.
  // At 100 percent or more the total-project-cost reading does not exist, so only the grant reading is shown. The basis is still not confirmed by code.
  const totalPossible = m.percent_bp < 10_000;
  const readings = none ? [] : m.basis === "unconfirmed" ? [...(totalPossible ? [reading("total_project_cost")] : []), reading("grant_amount")] : [reading(m.basis as MatchBasis)];
  return {
    status: none ? "no_match_required" as const : m.basis === "unconfirmed" ? "pending_clarification" as const : "determined" as const,
    grant_cents: m.grant_cents, percent_bp: m.percent_bp, basis: m.basis, readings, total_reading_possible: totalPossible,
    difference_cents: readings.length === 2 ? Math.abs(readings[0]!.match_cents - readings[1]!.match_cents) : 0,
    counted_cents: counted, pending_cents: sum("pending"), excluded_cents: sum("excluded"), lines,
  };
}
export type MatchReview = ReturnType<typeof matchReview>;

/* ---------- workback: tasks are offsets from the deadline ---------- */

export type PlanTask = { id: string; title: string; offset_days: number | null; fixed_date: string | null; fixed_status: string | null; must_precede_deadline: number | boolean; hours: number; owner_id: string | null };
export type Lane = { id: string; name: string; title: string; weekly_hours: number; hours_exceptions: Record<string, number> };
export const laneCapacity = (l: Lane, weekStart: string) => l.hours_exceptions[weekStart] ?? l.weekly_hours;

export function buildPlan(p: { deadline: string; confirmed: boolean; baseline: string; today: string; tasks: PlanTask[]; lanes: Lane[]; weeks?: number }) {
  const viewStart = mondayOf(p.today), nWeeks = p.weeks ?? 10;
  const lanes = new Map(p.lanes.map((l) => [l.id, l]));
  const load: Record<string, number> = {};
  const key = (owner: string, weekStart: string) => `${owner}|${weekStart}`;
  const items = p.tasks.map((t) => {
    const fixed = t.fixed_date != null;
    const date = fixed ? t.fixed_date! : addDays(p.deadline, -t.offset_days!);
    const old = fixed ? date : addDays(p.baseline, -t.offset_days!);
    const weekStart = mondayOf(date);
    if (t.owner_id && lanes.has(t.owner_id)) load[key(t.owner_id, weekStart)] = (load[key(t.owner_id, weekStart)] ?? 0) + t.hours;
    return { id: t.id, title: t.title, hours: t.hours, owner_id: t.owner_id, fixed, offset_days: t.offset_days, date, was: old === date ? null : old,
      week_start: weekStart, week: dayDiff(weekStart, viewStart) / 7, was_week: dayDiff(mondayOf(old), viewStart) / 7,
      status: (fixed ? t.fixed_status : p.confirmed ? "confirmed" : "tentative") as "confirmed" | "tentative", over: false, flags: [] as string[] };
  });
  const counts = { total: items.length, moved: 0, fixed: 0, past: 0, over: 0, after: 0, unowned: 0 };
  p.tasks.forEach((t, n) => {
    const i = items[n]!, lane = t.owner_id ? lanes.get(t.owner_id) : undefined;
    if (i.was !== null) counts.moved++;
    if (i.fixed) counts.fixed++;
    if (i.date < p.today) { counts.past++; i.flags.push("In the past"); }
    if (lane && load[key(lane.id, i.week_start)]! > laneCapacity(lane, i.week_start)) { i.over = true; counts.over++; i.flags.push("Over-capacity week"); }
    if (t.must_precede_deadline && i.date > p.deadline) { counts.after++; i.flags.push("Falls after the deadline"); }
    if (!t.owner_id) { counts.unowned++; i.flags.push("No owner"); }
  });
  items.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : b.hours - a.hours || (a.id < b.id ? -1 : 1)));
  const weeks = Array.from({ length: nWeeks }, (_, w) => ({ index: w, start: addDays(viewStart, w * 7) }));
  return { deadline: p.deadline, confirmed: p.confirmed, baseline: p.baseline, today: p.today, view_start: viewStart, weeks, items, load, counts };
}
export type Plan = ReturnType<typeof buildPlan>;
export type PlanItem = Plan["items"][number];
export const loadOf = (plan: Plan, owner: string, weekStart: string) => plan.load[`${owner}|${weekStart}`] ?? 0;

// The sentence the live region speaks after every move.
export function planSentence(plan: Plan): string {
  const c = plan.counts, n = dayDiff(plan.deadline, plan.baseline);
  const tail = `${plural(c.past, "task")} in the past, ${c.over} in an over-capacity week${c.after ? `, ${plural(c.after, "fixed date")} now after the deadline` : ""}.`;
  return n === 0
    ? `Deadline ${fmtDate(plan.deadline, true)}, ${plan.confirmed ? "Confirmed" : "Tentative"}. No tasks moved. ${tail}`
    : `Deadline moved ${plural(Math.abs(n), "day")} ${n < 0 ? "earlier" : "later"} to ${fmtDate(plan.deadline, true)}, ${plan.confirmed ? "Confirmed" : "Tentative until confirmed"}. ${plural(c.moved, "task")} moved, ${plural(c.fixed, "fixed date")} stayed. ${tail}`;
}

// Confirmed versus tentative is stored, never inferred from colour or position. A date the reviewer moved is tentative
// until someone says the funder confirmed it; landing on the funder's own published confirmed date is confirmed.
export function nextDeadline(cur: { date: string; confirmed: boolean }, published: { date: string; confirmed: boolean }, req: { date: string; confirmed?: boolean }) {
  const confirmed = req.confirmed ?? (req.date === cur.date ? cur.confirmed : req.date === published.date && published.confirmed);
  return { date: req.date, confirmed };
}

/* ---------- reminders: only from a confirmed deadline, at 09:00 in the member's time zone ---------- */

function zoneOffsetMs(utcMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric" }).formatToParts(new Date(utcMs));
  const v = (t: string) => Number(parts.find((x) => x.type === t)!.value);
  return Date.UTC(v("year"), v("month") - 1, v("day"), v("hour"), v("minute"), v("second")) - utcMs;
}
// A reminder is an instant, so this is the one place a time of day exists. The deadline it derives from stays a date.
export function zonedToUtc(date: string, hour: number, timeZone: string): string {
  const wall = toDay(date) * 864e5 + hour * 36e5;
  const first = wall - zoneOffsetMs(wall, timeZone);
  return new Date(wall - zoneOffsetMs(first, timeZone)).toISOString(); // second pass settles a daylight-saving boundary
}
export const REMINDER_DAYS = [7, 1], REMINDER_HOUR = 9;
export function reminders(deadline: string, confirmed: boolean, timeZone: string, today?: string) {
  if (!confirmed) return [];
  return REMINDER_DAYS.map((d) => ({ days_before: d, date: addDays(deadline, -d), local_time: `${String(REMINDER_HOUR).padStart(2, "0")}:00`, time_zone: timeZone,
    at_utc: zonedToUtc(addDays(deadline, -d), REMINDER_HOUR, timeZone) })).filter((r) => !today || r.date >= today);
}

/* ---------- ICS: all-day VALUE=DATE events, tentative ones marked, nothing with a clock time ---------- */

export type IcsEvent = { uid: string; date: string; summary: string; status: "confirmed" | "tentative"; description?: string; alarm_days_before?: number[] };
const icsText = (s: string) => s.replace(/\\/g, "\\\\").replace(/([,;])/g, "\\$1").replace(/\r?\n/g, "\\n");
const bytes = (s: string) => new TextEncoder().encode(s).length;
function fold(line: string): string { // RFC 5545 3.1: lines of at most 75 octets, continuation lines start with a space
  let out = "", cur = "";
  for (const ch of line) { if (bytes(cur + ch) > (out ? 74 : 75)) { out += (out ? "\r\n " : "") + cur; cur = ""; } cur += ch; }
  return out + (out ? "\r\n " : "") + cur;
}
// stamp is the export's creation instant (DTSTAMP must be UTC date-time); it is the only time value in the file.
export function buildIcs(cal: { name: string; stamp: string; events: IcsEvent[] }): string {
  const z = (d: string) => { if (!isDateOnly(d)) throw new RangeError(`not a calendar date: ${d}`); return d.replace(/-/g, ""); };
  const stamp = cal.stamp.replace(/[-:]|\.\d+/g, "");
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//GrantTrack//Workback export//EN", "CALSCALE:GREGORIAN", `X-WR-CALNAME:${icsText(cal.name)}`];
  for (const e of cal.events) {
    lines.push("BEGIN:VEVENT", `UID:${e.uid}`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${z(e.date)}`, `DTEND;VALUE=DATE:${z(addDays(e.date, 1))}`,
      `SUMMARY:${icsText(e.summary)}`, `STATUS:${e.status === "confirmed" ? "CONFIRMED" : "TENTATIVE"}`, "TRANSP:TRANSPARENT");
    if (e.description) lines.push(`DESCRIPTION:${icsText(e.description)}`);
    // Alarms exist only on confirmed events. An all-day event starts at local midnight in the reader's own zone, so 09:00 the day before is 15 hours earlier.
    if (e.status === "confirmed") for (const d of e.alarm_days_before ?? [])
      lines.push("BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${icsText(e.summary)}`, `TRIGGER:-PT${d * 24 - REMINDER_HOUR}H`, "END:VALARM");
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}

// Reads the file back. Used by the tests that reopen an export; strict enough to fail on a malformed file.
export function parseIcs(text: string) {
  const lines = text.replace(/\r\n[ \t]/g, "").split("\r\n").filter(Boolean);
  if (lines[0] !== "BEGIN:VCALENDAR" || lines.at(-1) !== "END:VCALENDAR") throw new Error("not a VCALENDAR");
  const un = (s: string) => s.replace(/\\n/g, "\n").replace(/\\([,;\\])/g, "$1");
  const events: { props: Record<string, string>; params: Record<string, string>; alarms: string[] }[] = [];
  let ev: (typeof events)[number] | null = null, inAlarm = false;
  for (const l of lines) {
    if (l === "BEGIN:VEVENT") { if (ev) throw new Error("nested VEVENT"); ev = { props: {}, params: {}, alarms: [] }; continue; }
    if (l === "END:VEVENT") { if (!ev) throw new Error("END without BEGIN"); events.push(ev); ev = null; continue; }
    if (l === "BEGIN:VALARM") { inAlarm = true; continue; }
    if (l === "END:VALARM") { inAlarm = false; continue; }
    if (!ev) continue;
    const at = l.indexOf(":"); if (at < 0) throw new Error(`bad line: ${l}`);
    const [name, ...params] = l.slice(0, at).split(";"), value = un(l.slice(at + 1));
    if (inAlarm) { if (name === "TRIGGER") ev.alarms.push(value); continue; }
    ev.props[name!] = value; ev.params[name!] = params.join(";");
  }
  if (ev) throw new Error("unterminated VEVENT");
  return events.map((e) => ({ uid: e.props.UID!, start: e.props.DTSTART!, end: e.props.DTEND!, start_params: e.params.DTSTART!, end_params: e.params.DTEND!,
    summary: e.props.SUMMARY!, status: e.props.STATUS!, alarms: e.alarms }));
}

/* ---------- eligibility gate: fit and readiness never enter it ---------- */

export type Verdict = "met" | "not_met" | "unknown";
// What a model assessment is allowed to become. A quote that is not in the guidance proves nothing either way,
// and "met" needs an evidence record that exists in this workspace.
// "Not met" needs something that contradicts the rule: an evidence record, or a named profile field that has a value.
// When the profile is silent there is nothing to contradict it with, so it is "unknown" and goes to the funder as a question.
export function effectiveVerdict(assessment: Verdict, spanVerified: boolean, support: { evidence: boolean; profile: boolean }): Verdict {
  if (!spanVerified) return "unknown";
  if (assessment === "met" && !support.evidence) return "unknown";
  if (assessment === "not_met" && !support.evidence && !support.profile) return "unknown";
  return assessment;
}

/* ---------- a sentence that limits or excludes ---------- */

// Words that make a sentence a limit on who may apply rather than a plain description. A condition quoted from such a
// sentence is never shown as plainly "met" on the model's word: it is held as unknown until a person confirms it.
// The list errs toward asking. Known false alarms: "not only ... but also", "only one application per organization",
// an "unless" clause about something other than the applicant, and limits on activities ("funds may not be used for").
// Each costs one confirmation; a missed limit could cost a wasted application.
const RESTRICT: [RegExp, string][] = [[/\bonly\b/i, "only"], [/\bsolely\b/i, "solely"], [/\bexclusively\b/i, "exclusively"], [/\bmay not\b/i, "may not"], [/\bmust not\b/i, "must not"],
  [/\bshall not\b/i, "shall not"], [/\bcan ?not\b/i, "cannot"], [/\b(?:not eligible|ineligible)\b/i, "not eligible"], [/\bexcept\b/i, "except"], [/\bunless\b/i, "unless"],
  [/\bexclud(?:e|es|ed|ing)\b/i, "excluded"], [/\bprohibit(?:s|ed)?\b/i, "prohibited"], [/\b(?:limited|restricted) to\b/i, "limited to"], [/\bno more than\b/i, "no more than"], [/\bother than\b/i, "other than"]];
export const restrictiveWords = (quote: string): string[] => RESTRICT.filter(([re]) => re.test(quote)).map(([, word]) => word);

/* ---------- pasted guidance, cut into the numbered sections quotes are checked against ---------- */

export const MAX_SECTION_CHARS = 6000, MAX_SECTIONS = 60;
// Paragraphs are separated by blank lines. A short first line with no sentence ending, followed by more text, is taken as a heading.
// Nothing is rewritten: every character of every paragraph is kept, so a quote from the pasted text can be found again.
export function splitGuidance(text: string): { section_no: number; heading: string; text: string }[] {
  const paras = text.replace(/\r\n?/g, "\n").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const isHeading = (line: string) => line.length <= 90 && !/[.;:?!,]$/.test(line) && /[A-Za-z]/.test(line);
  const out: { heading: string | null; text: string }[] = [];
  for (let i = 0; i < paras.length; i++) {
    const p = paras[i]!, nl = p.indexOf("\n"), first = nl < 0 ? p : p.slice(0, nl).trim(), rest = nl < 0 ? "" : p.slice(nl + 1).trim();
    if (isHeading(first) && rest) out.push({ heading: first, text: rest });                      // heading and body in one paragraph
    else if (isHeading(p) && nl < 0 && i + 1 < paras.length) out.push({ heading: p, text: "" });  // heading alone: the following paragraphs are its body
    else if (out.length && (out.at(-1)!.text === "" || out.at(-1)!.text.length + p.length + 2 <= MAX_SECTION_CHARS)) out.at(-1)!.text += (out.at(-1)!.text ? "\n\n" : "") + p;
    else out.push({ heading: null, text: p });
  }
  // A section longer than the cap is cut at paragraph or line ends, never mid-line unless one line is itself too long.
  const cut = (t: string): string[] => { const parts: string[] = []; let cur = "";
    for (const line of t.split("\n")) { for (let l = line; ; l = l.slice(MAX_SECTION_CHARS)) { const piece = l.slice(0, MAX_SECTION_CHARS);
      if (cur && cur.length + piece.length + 1 > MAX_SECTION_CHARS) { parts.push(cur); cur = ""; } cur += (cur ? "\n" : "") + piece; if (l.length <= MAX_SECTION_CHARS) break; } }
    if (cur) parts.push(cur); return parts; };
  return out.filter((s) => s.text).flatMap((s) => cut(s.text).map((t, k) => ({ heading: s.heading ? (k ? `${s.heading} (continued)` : s.heading) : null, text: t })))
    .map((s, i) => ({ section_no: i + 1, heading: (s.heading ?? `Part ${i + 1}`).slice(0, 200), text: s.text }));
}

/* ---------- a date as the guidance wrote it, turned into a calendar date by code or refused ---------- */

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const monthNo = (w: string) => { const i = MONTHS.findIndex((m) => m === w || m.slice(0, 3) === w.replace(/\.$/, "")); return i < 0 ? null : i + 1; };
// Reads "Friday, January 22, 2027", "January 22, 2027", "22 January 2027", "Jan 22 2027", "2027-01-22", and a numeric
// date with a four-digit year ("06/30/2027") when only one reading is possible. Nothing else.
// It never guesses a missing day or year, never reads a time, and refuses a weekday that does not match the date.
// A numeric date that could be read two ways ("03/04/2027") is refused with both candidates, so a person confirms it;
// `numericOrder` is used only when the notice itself states its format in words such as "MM/DD/YYYY".
export type WrittenDate = { date: string } | { refused: string; candidates?: string[] };
const ymd = (y: number, m: number, d: number) => `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
export function parseWrittenDate(text: string, numericOrder: "mdy" | "dmy" | null = null): WrittenDate {
  const t = text.trim().toLowerCase().replace(/(\d)(st|nd|rd|th)\b/g, "$1").replace(/\s+/g, " ");
  if (/\d{1,2}:\d{2}|\b\d{1,2}\s?(a\.?m\.?|p\.?m\.?)\b|\bnoon\b|\bmidnight\b/.test(t)) return { refused: "contains a time; send the date alone" };
  let weekday: string | null = null, rest = t;
  const wd = /^([a-z]+)\.?,? (.+)$/.exec(t);
  if (wd && DAYS.some((d) => d === wd[1] || d.slice(0, 3) === wd[1])) { weekday = DAYS.find((d) => d === wd[1] || d.slice(0, 3) === wd[1])!; rest = wd[2]!; }
  const sameDay = (date: string) => !weekday || DAYS[new Date(toDay(date) * 864e5).getUTCDay()] === weekday;
  const num = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(rest);
  if (num) {
    const [a, b, y] = [+num[1]!, +num[2]!, +num[3]!];
    // Each reading that is a real day (and matches a stated weekday) is a candidate. One candidate is an answer; two is a question.
    const readings = [...new Set([...(numericOrder !== "dmy" ? [ymd(y, a, b)] : []), ...(numericOrder !== "mdy" ? [ymd(y, b, a)] : [])])].filter((x) => isDateOnly(x) && sameDay(x));
    if (readings.length === 1) return { date: readings[0]! };
    if (!readings.length) return { refused: "no such day in the calendar" };
    return { refused: `could be ${readings.map((x) => fmtDate(x, true)).join(" or ")}: confirm which`, candidates: readings };
  }
  if (/^\d{1,2}[/.-]\d{1,2}[/.-]\d{2}$/.test(rest)) return { refused: "the year has two digits; not read" };
  let y: number, m: number | null, d: number;
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(rest), mdy = /^([a-z]+\.?) (\d{1,2}),? (\d{4})$/.exec(rest), dmy = /^(\d{1,2}) ([a-z]+\.?),? (\d{4})$/.exec(rest);
  if (iso) [y, m, d] = [+iso[1]!, +iso[2]!, +iso[3]!];
  else if (mdy) [y, m, d] = [+mdy[3]!, monthNo(mdy[1]!), +mdy[2]!];
  else if (dmy) [y, m, d] = [+dmy[3]!, monthNo(dmy[2]!), +dmy[1]!];
  else return { refused: "not a full calendar date (day, month and year)" };
  if (m == null) return { refused: "month not recognized" };
  const date = ymd(y, m, d);
  if (!isDateOnly(date)) return { refused: "no such day in the calendar" };
  if (!sameDay(date)) return { refused: `the weekday does not match: ${fmtDate(date, true)}` };
  return { date };
}
// The numeric date order a notice states in so many words, if it does. A notice that only uses numeric dates states nothing.
export function statedNumericOrder(text: string): "mdy" | "dmy" | null {
  const m = /\bmm\s?[/.-]\s?dd\s?[/.-]\s?yyyy\b/i.test(text), d = /\bdd\s?[/.-]\s?mm\s?[/.-]\s?yyyy\b/i.test(text);
  return m === d ? null : m ? "mdy" : "dmy";
}

// Every full calendar date written in a piece of text, with the day or days it can mean. Used to check that a date in
// the model's own words was in its input: the model copies dates, it never works one out.
const MON = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?";
const DATE_FORMS = new RegExp(`\\b(?:${MON} \\d{1,2}(?:st|nd|rd|th)?,? \\d{4}|\\d{1,2}(?:st|nd|rd|th)? ${MON},? \\d{4}|\\d{4}-\\d{2}-\\d{2}|\\d{1,2}[/.-]\\d{1,2}[/.-]\\d{4})\\b`, "gi");
export function findDates(text: string): { raw: string; days: string[] }[] {
  return [...text.replace(/\s+/g, " ").matchAll(DATE_FORMS)].map((m) => { const p = parseWrittenDate(m[0]); return { raw: m[0], days: "date" in p ? [p.date] : p.candidates ?? [] }; }).filter((d) => d.days.length);
}
export function eligibility(conditions: { verdict: Verdict }[]) {
  const conflicts = conditions.filter((c) => c.verdict === "not_met").length, unknown = conditions.filter((c) => c.verdict === "unknown").length;
  return { state: !conditions.length ? "not_reviewed" as const : conflicts ? "conflict" as const : unknown ? "unresolved" as const : "clear" as const, conflicts, unknown };
}
// The signature takes no fit score and no readiness: nothing a reviewer scores can reach this decision.
export function decisionBlocked(decision: "pursue" | "pass" | "undecided", e: ReturnType<typeof eligibility>, reviewIsCurrent: boolean): { code: string; message: string } | null {
  if (decision !== "pursue") return null;
  if (e.state === "not_reviewed") return { code: "not_reviewed", message: "Run the eligibility review before recording a decision to pursue." };
  if (e.state === "conflict") return { code: "eligibility_conflict", message: "An eligibility rule is not met. Pursue cannot be recorded, whatever the fit score." };
  if (!reviewIsCurrent) return { code: "review_stale", message: "The notice was amended after the eligibility review. Review the current version before recording a decision to pursue." };
  return null;
}

/* ---------- source freshness ---------- */

export const STALE_AFTER_DAYS = 7;
export function freshness(r: { last_ok_at: string | null; last_attempt_at: string | null; last_error: string | null }, today: string) {
  const age = r.last_ok_at ? dayDiff(today, r.last_ok_at.slice(0, 10)) : null;
  const failed = !!r.last_error && (!r.last_ok_at || (r.last_attempt_at ?? "") > r.last_ok_at);
  return { state: failed ? "failed" as const : age == null ? "never" as const : age > STALE_AFTER_DAYS ? "stale" as const : "fresh" as const, age_days: age };
}

export const usd = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
