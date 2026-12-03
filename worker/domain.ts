// Demo seed, the importer seam, the views the screens read, immutable snapshots and the review job.
// Every query here is scoped by workspace_id.
import { z } from "zod";
import fixture from "../fixtures/synthetic-case.json";
import recorded from "../fixtures/recorded-extraction.json";
import { Extraction, PROMPT_VERSION, applicationDeadline, applyReview, parseExtraction, reviewRequest } from "./analyze";
import { csv, type d1 } from "./lib";
import { PaidCallRefused, markUnknown, meteredClaude } from "./meter";
import { REMINDER_DAYS, addDays, buildIcs, buildPlan, decisionBlocked, eligibility, freshness, matchReview, planSentence, reminders,
  type IcsEvent, type Lane, type MatchInput, type PlanTask, type Verdict } from "./rules";

export type Sql = ReturnType<typeof d1>;
export const RECORDED_LABEL = recorded.label;
export const DEFAULT_MODEL = "claude-haiku-5-5";
const LIVE_TIMEOUT_MS = 90_000;
const nowIso = () => new Date().toISOString();

// Every table that holds workspace rows.
const WS_TABLES = ["dismissals", "audit_events", "exports", "decisions", "jobs", "conditions", "reviews", "match_lines", "materials", "tasks", "pursuits", "refresh_state",
  "guidance_sections", "opportunities", "funders", "evidence_items", "org_profile", "members"];

export async function wipeWorkspace(db: Sql, ws: string, andWorkspace = false) {
  for (const t of WS_TABLES) await db.run(`DELETE FROM ${t} WHERE workspace_id = ?`, ws);
  if (andWorkspace) await db.run("DELETE FROM workspaces WHERE id = ?", ws);
}

// One statement per table: rows travel as a single JSON parameter (D1 allows 100 bound parameters per statement).
const load = (db: Sql, ws: string, table: string, cols: string[], rows: object[]) => db.run(
  `INSERT OR IGNORE INTO ${table} (workspace_id, ${cols.join(", ")}) SELECT ?1, ${cols.map((c) => `json_extract(value, '$.${c}')`).join(", ")} FROM json_each(?2)`, ws, JSON.stringify(rows));

/* ====================================================================================================
   IMPORTER SEAM
   Everything that brings an external opportunity into a workspace goes through importOpportunityVersion,
   keyed by (external_id, version). Today the only caller reads the bundled synthetic snapshot.
   A Grants.gov or Simpler Grants fetcher belongs here: map the provider's record to SourceRecord
   (version = the provider's revision number, or our own counter when it has none), store the full
   guidance as sections, and call this function. Importing the same key twice changes nothing.
   Not built: any network call. See docs/API.md, "Sources".
   ==================================================================================================== */
export type SourceRecord = (typeof fixture.opportunities)[number];
export type SourceSection = { external_id: string; version: number; section_no: number; heading: string; text: string };
const OPP_COLS = ["external_id", "version", "funder_id", "source", "source_url", "fetched_at", "posted_date", "title", "amendment_label", "amendment_summary", "award_ceiling_cents", "award_text",
  "eligible_entities", "geography", "deadline_date", "deadline_status", "deadline_note", "deadline_time", "deadline_tz", "match_percent_bp", "match_basis"];

export async function importOpportunityVersion(db: Sql, ws: string, o: SourceRecord, sections: SourceSection[]): Promise<boolean> {
  if (await load(db, ws, "opportunities", OPP_COLS, [o]) !== 1) return false;          // this (external_id, version) is already stored
  await load(db, ws, "guidance_sections", ["external_id", "version", "section_no", "heading", "text"], sections.filter((s) => s.external_id === o.external_id && s.version === o.version));
  // The newest version is current. Earlier versions, their guidance and their reviews stay and stay readable.
  await db.run("UPDATE opportunities SET is_current = (version = (SELECT MAX(version) FROM opportunities WHERE workspace_id = ?1 AND external_id = ?2)) WHERE workspace_id = ?1 AND external_id = ?2", ws, o.external_id);
  return true;
}

// "Check for updates". The synthetic source reads the bundled snapshot; grants.gov is not connected and records a failed attempt.
export async function refreshSource(db: Sql, ws: string, source: string) {
  if (source !== "synthetic") {
    await db.run(`INSERT INTO refresh_state (workspace_id, source, last_attempt_at, last_error) VALUES (?1, ?2, ?3, 'not_connected')
      ON CONFLICT (workspace_id, source) DO UPDATE SET last_attempt_at = ?3, last_error = 'not_connected'`, ws, source, nowIso());
    return { ok: false as const, imported: [] };
  }
  const u = fixture.snapshot_updates, imported: { external_id: string; version: number; amendment_label: string | null }[] = [];
  for (const o of u.opportunities) if (await importOpportunityVersion(db, ws, o as SourceRecord, u.sections))
    imported.push({ external_id: o.external_id, version: o.version, amendment_label: o.amendment_label });
  // The snapshot carries its own sync time so the sample stays consistent with its fixed "today".
  await db.run(`INSERT INTO refresh_state (workspace_id, source, last_ok_at, last_attempt_at, last_error) VALUES (?1, 'synthetic', ?2, ?2, NULL)
    ON CONFLICT (workspace_id, source) DO UPDATE SET last_ok_at = ?2, last_attempt_at = ?2, last_error = NULL`, ws, u.synced_at);
  return { ok: true as const, imported };
}

/* ---------- demo seed ---------- */

export const recordedFor = (externalId: string, version: number) => recorded.reviews.find((r) => r.external_id === externalId && r.version === version) ?? null;

// Restores the committed synthetic case. Safe to run again; refuses anything that is not a demo workspace.
export async function seedDemo(db: Sql, ws: string): Promise<Record<string, number>> {
  const w = await db.first<{ kind: string }>("SELECT kind FROM workspaces WHERE id = ?", ws);
  if (w?.kind !== "demo") throw new Error("seed refused: not a demo workspace");
  await wipeWorkspace(db, ws);
  const f = fixture;
  await db.run("UPDATE workspaces SET name = ?, today_date = ?, week_notes = ? WHERE id = ?", f.workspace.name, f.workspace.today_date, JSON.stringify(f.workspace.week_notes), ws);
  const n: Record<string, number> = {
    members: await load(db, ws, "members", ["id", "display_name", "title", "role", "time_zone", "weekly_hours", "hours_exceptions"], f.members),
    evidence: await load(db, ws, "evidence_items", ["id", "kind", "title", "body"], f.evidence),
    funders: await load(db, ws, "funders", ["id", "name", "kind", "region"], f.funders),
    opportunities: 0,
    refresh_state: await load(db, ws, "refresh_state", ["source", "last_ok_at", "last_attempt_at", "last_error"], f.refresh_state),
    pursuits: await load(db, ws, "pursuits", ["external_id", "owner_id", "grant_requested_cents", "match_percent_bp", "match_basis", "match_basis_note", "fit_score", "fit_note", "readiness", "readiness_note",
      "plan_deadline_date", "plan_deadline_confirmed", "plan_baseline_date", "plan_source_version"], f.pursuits),
    tasks: await load(db, ws, "tasks", ["id", "external_id", "title", "offset_days", "fixed_date", "fixed_status", "must_precede_deadline", "hours", "owner_id"], f.tasks),
    materials: await load(db, ws, "materials", ["id", "external_id", "task_id", "kind", "title", "status", "evidence_id"], f.materials),
    match_lines: await load(db, ws, "match_lines", ["id", "external_id", "label", "amount_cents", "source_kind", "evidence_id", "note", "verifiable", "not_other_federal", "non_federal_source"], f.match_lines),
  };
  await load(db, ws, "org_profile", ["legal_name", "entity_type", "principal_office", "service_area", "ages_served", "staff", "summary", "time_zone"], [f.profile]);
  // Opportunities arrive through the importer seam, oldest version first.
  for (const o of [...f.opportunities].sort((a, b) => a.version - b.version)) if (await importOpportunityVersion(db, ws, o, f.sections)) n.opportunities!++;
  // Riverbend v2 starts with its recorded review already applied, through the same pipeline a job uses. Three Counties starts unreviewed.
  const first = recordedFor(f.ids.riverbend, 2)!;
  n.conditions = (await applyReview(db, { ws, externalId: first.external_id, version: first.version, runId: "recorded:seed", model: recorded.model, promptVersion: PROMPT_VERSION, mode: "recorded", at: nowIso() },
    Extraction.parse(first.extraction))).conditions;
  return n;
}

/* ---------- views ---------- */

export type Member = { id: string; display_name: string; title: string; role: "owner" | "reviewer" | "reader"; time_zone: string; weekly_hours: number | null; hours_exceptions: string };
export const listMembers = (db: Sql, ws: string) => db.all<Member>(
  "SELECT id, display_name, title, role, time_zone, weekly_hours, hours_exceptions FROM members WHERE workspace_id = ? ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'reviewer' THEN 1 ELSE 2 END, display_name", ws);

// The workspace's "today" as a calendar date: the sample's fixed day, or the real date in the member's zone.
export async function todayFor(db: Sql, ws: string, timeZone: string): Promise<string> {
  const w = await db.first<{ today_date: string | null }>("SELECT today_date FROM workspaces WHERE id = ?", ws);
  return w?.today_date ?? new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

type Opp = { external_id: string; version: number; funder_id: string; funder_name: string; source: string; source_url: string | null; fetched_at: string; posted_date: string | null; title: string;
  amendment_label: string | null; amendment_summary: string | null; award_ceiling_cents: number | null; award_text: string | null; eligible_entities: string | null; geography: string | null;
  deadline_date: string | null; deadline_status: "confirmed" | "tentative"; deadline_note: string | null; deadline_time: string | null; deadline_tz: string | null;
  match_percent_bp: number | null; match_basis: string | null; is_current: number };
const OPP_SELECT = "SELECT o.*, f.name AS funder_name FROM opportunities o JOIN funders f ON f.workspace_id = o.workspace_id AND f.id = o.funder_id";
const versionsOf = (db: Sql, ws: string, id: string) => db.all<Opp>(`${OPP_SELECT} WHERE o.workspace_id = ? AND o.external_id = ? ORDER BY o.version`, ws, id);

type Pursuit = { external_id: string; owner_id: string | null; grant_requested_cents: number; match_percent_bp: number; match_basis: MatchInput["basis"]; match_basis_note: string | null;
  fit_score: number | null; fit_note: string | null; readiness: "ready" | "stretched" | "not_ready" | null; readiness_note: string | null; decision: "undecided" | "pursue" | "pass";
  plan_deadline_date: string; plan_deadline_confirmed: number; plan_baseline_date: string; plan_source_version: number; version: number };
export const getPursuit = (db: Sql, ws: string, id: string) => db.first<Pursuit>("SELECT * FROM pursuits WHERE workspace_id = ? AND external_id = ?", ws, id);

export type ReviewDate = { label: string; section_no: number | null; quote: string; date_as_written: string; time_as_written: string | null; kind: "date_only" | "date_time_zone" | "anticipated";
  role: "application_deadline" | "other"; superseded: boolean; candidates: string[];
  verified: boolean; date: string | null; refused: string | null; status: "confirmed" | "tentative" | "superseded" | "conflicting" };
export type ReviewMaterial = { item: string; section_no: number | null; quote: string; verified: boolean; note: string | null; evidence_id: string | null; on_file: boolean; evidence_title?: string | null };
type CondRow = { restricts: string | null; confirmed_verdict: Verdict | null; confirmed_by: string | null; confirmed_at: string | null; span_note: string | null; profile_field: string | null; question: string | null; id: string; opp_version: number; kind: string; requirement: string; section_no: number; quote: string; span_start: number | null; span_end: number | null; span_status: string;
  evidence_id: string | null; evidence_title: string | null; evidence_body: string | null; rationale: string; assessment: Verdict; verdict: Verdict };
type ReviewRow = { opp_version: number; run_id: string; model: string; prompt_version: string; mode: "live" | "recorded"; created_at: string; unknowns: string; questions: string;
  match_percent_text: string | null; match_basis_read: string; match_section_no: number | null; match_quote: string | null; match_span_status: string; match_span_note: string | null; deadlines: string; materials: string };

async function pursuitMatch(db: Sql, ws: string, p: Pursuit) {
  const lines = await db.all<{ id: string; version: number; label: string; amount_cents: number; source_kind: string; note: string | null; evidence_title: string | null; verifiable: number | null; not_other_federal: number | null; non_federal_source: number | null }>(
    `SELECT l.id, l.version, l.label, l.amount_cents, l.source_kind, l.note, e.title AS evidence_title, l.verifiable, l.not_other_federal, l.non_federal_source FROM match_lines l
     LEFT JOIN evidence_items e ON e.workspace_id = l.workspace_id AND e.id = l.evidence_id WHERE l.workspace_id = ? AND l.external_id = ? ORDER BY l.id`, ws, p.external_id);
  const tri = (v: number | null) => (v == null ? null : v === 1);
  return matchReview({ grant_cents: p.grant_requested_cents, percent_bp: p.match_percent_bp, basis: p.match_basis,
    lines: lines.map((l) => ({ ...l, verifiable: tri(l.verifiable), not_other_federal: tri(l.not_other_federal), non_federal_source: tri(l.non_federal_source) })) });
}

// One opportunity with everything the decision needs. Eligibility, strategic fit and staff readiness are separate objects on purpose.
export async function opportunityView(db: Sql, ws: string, id: string, sectionsVersion?: number) {
  const versions = await versionsOf(db, ws, id);
  const current = versions.find((v) => v.is_current === 1);
  if (!current) return null;
  const shown = versions.find((v) => v.version === sectionsVersion) ?? current;
  const sections = await db.all<{ section_no: number; heading: string; text: string }>(
    "SELECT section_no, heading, text FROM guidance_sections WHERE workspace_id = ? AND external_id = ? AND version = ? ORDER BY section_no", ws, id, shown.version);
  // The review shown is the newest one at or before the current version. If it is older than the current version it is stale, and says so.
  const rv = await db.first<ReviewRow>("SELECT * FROM reviews WHERE workspace_id = ? AND external_id = ? ORDER BY opp_version DESC LIMIT 1", ws, id);
  const rows = rv ? await db.all<CondRow>(
    `SELECT c.*, e.title AS evidence_title, e.body AS evidence_body FROM conditions c LEFT JOIN evidence_items e ON e.workspace_id = c.workspace_id AND e.id = c.evidence_id
     WHERE c.workspace_id = ? AND c.external_id = ? AND c.opp_version = ? ORDER BY c.id`, ws, id, rv.opp_version) : [];
  const memberNames = new Map((await listMembers(db, ws)).map((m) => [m.id, m.display_name]));
  const conditions = rows.map((c) => ({ id: c.id, kind: c.kind, requirement: c.requirement, section_no: c.section_no, quote: c.quote,
    span: c.span_status === "verified" ? { start: c.span_start!, end: c.span_end! } : null, span_status: c.span_status,
    evidence: c.evidence_id ? { id: c.evidence_id, title: c.evidence_title, body: c.evidence_body } : null, rationale: c.rationale,
    span_note: c.span_note, profile_field: c.profile_field, question: c.question,
    // A sentence that limits or excludes. If the review read it as met, it is shown as unknown until a named person confirms a verdict.
    restricts: c.restricts ? JSON.parse(c.restricts) as string[] : [],
    needs_confirmation: !!c.restricts && c.assessment === "met" && c.verdict === "unknown" && c.span_status === "verified" && !c.confirmed_verdict,
    confirmed: c.confirmed_verdict ? { verdict: c.confirmed_verdict, by: memberNames.get(c.confirmed_by ?? "") ?? c.confirmed_by, at: c.confirmed_at } : null,
    assessment: c.assessment, verdict: c.confirmed_verdict ?? c.verdict, downgraded: c.assessment !== (c.confirmed_verdict ?? c.verdict) }));
  const stale = !!rv && rv.opp_version !== current.version;
  const evidenceTitles = new Map((await db.all<{ id: string; title: string }>("SELECT id, title FROM evidence_items WHERE workspace_id = ?", ws)).map((e) => [e.id, e.title]));
  const elig = eligibility(conditions);
  const p = await getPursuit(db, ws, id);
  await sweepStalled(db, ws);
  const review = rv && { version: rv.opp_version, stale, run_id: rv.run_id, model: rv.model, prompt_version: rv.prompt_version, mode: rv.mode, recorded: rv.mode === "recorded", created_at: rv.created_at,
    unknowns: JSON.parse(rv.unknowns) as { topic: string; why: string }[], questions: JSON.parse(rv.questions) as string[],
    // What the review read in the guidance about the match. A proposal: only a reviewer confirms the basis.
    // Every reading needs its verified quote, "no match required" included. Without one the guidance has not been shown to say anything.
    match_read: { percent_text: rv.match_percent_text, basis: (rv.match_span_status === "verified" ? rv.match_basis_read : "not_stated") as "total_project_cost" | "grant_amount" | "ambiguous" | "none" | "not_stated",
      claimed: rv.match_basis_read, section_no: rv.match_section_no, quote: rv.match_quote, verified: rv.match_span_status === "verified", note: rv.match_span_note },
    // Dates and required materials the review found, each with its quote. A date is stored only when code could read it from a verified quote.
    // Reviews stored before these fields existed are read with the cautious defaults: no role, nothing superseded, nothing on file.
    deadlines: (JSON.parse(rv.deadlines) as Partial<ReviewDate>[]).map((d) => ({ role: "other", superseded: false, candidates: [], ...d }) as ReviewDate),
    required_materials: (JSON.parse(rv.materials) as Partial<ReviewMaterial>[]).map((m) => ({ evidence_id: null, on_file: false, ...m, evidence_title: m.evidence_id ? evidenceTitles.get(m.evidence_id) ?? null : null }) as ReviewMaterial),
    deadline_check: null as null | { state: "one" | "none" | "conflicting" | "unreadable"; date: string | null; status: string | null; agrees: boolean } };
  if (review) {
    // The application deadline the guidance itself supports, set beside the notice's listed deadline. A superseded date is never used. Nothing here changes the notice or the plan.
    const a = applicationDeadline(review.deadlines);
    review.deadline_check = { state: a.state, date: a.entry?.date ?? null, status: a.entry?.status ?? null, agrees: a.state === "one" && a.entry.date === current.deadline_date };
  }
  const match = p ? await pursuitMatch(db, ws, p) : null;
  // "No match" recorded on the pursuit (from the notice's metadata) is not settled once a review has looked and found no sentence that says so.
  // A pasted notice starts with nothing known about its match, so "no match" is unsupported there until a review finds the sentence.
  const noneUnsupported = !!match && !!p && p.match_basis === "none" && (review ? review.match_read.basis !== "none" : current.source === "manual");
  const matchOut = match && { ...match, none_unsupported: noneUnsupported, status: noneUnsupported ? "pending_clarification" as const : match.status };
  return {
    id, current, sections_version: shown.version, sections,
    versions: versions.map((v) => ({ version: v.version, amendment_label: v.amendment_label, amendment_summary: v.amendment_summary, posted_date: v.posted_date, fetched_at: v.fetched_at,
      deadline_date: v.deadline_date, deadline_status: v.deadline_status, is_current: v.is_current === 1 })),
    review, conditions, eligibility: elig,
    pursue_blocked: decisionBlocked("pursue", elig, !stale),
    fit: p && { score: p.fit_score, note: p.fit_note, applied: elig.state !== "conflict" },
    readiness: p && { level: p.readiness, note: p.readiness_note },
    pursuit: p && { version: p.version, owner_id: p.owner_id, decision: p.decision, grant_requested_cents: p.grant_requested_cents, match_percent_bp: p.match_percent_bp,
      match_basis: p.match_basis, match_basis_note: p.match_basis_note },
    match: matchOut,
    recorded_available: !!recordedFor(id, current.version),
    jobs: await db.all<Job>("SELECT id, kind, status, mode, input, error, result, created_at, updated_at FROM jobs WHERE workspace_id = ? AND json_extract(input, '$.external_id') = ? ORDER BY created_at DESC LIMIT 5", ws, id),
    decisions: (await db.all<{ id: string; opp_version: number; decision: string; decided_by: string; decided_at: string }>(
      `SELECT d.id, d.opp_version, d.decision, COALESCE(m.display_name, d.decided_by) AS decided_by, d.decided_at FROM decisions d
       LEFT JOIN members m ON m.workspace_id = d.workspace_id AND m.id = d.decided_by WHERE d.workspace_id = ? AND d.external_id = ? ORDER BY d.decided_at DESC, d.rowid DESC LIMIT 10`, ws, id)),
  };
}
export type OpportunityView = NonNullable<Awaited<ReturnType<typeof opportunityView>>>;

export async function feedView(db: Sql, ws: string, today: string) {
  const rows = await db.all<Opp & { version_count: number; decision: string | null; reviewed_version: number | null; saved: number; dismissed: number }>(
    `SELECT o.*, f.name AS funder_name, p.decision, p.external_id IS NOT NULL AS saved,
       EXISTS (SELECT 1 FROM dismissals d WHERE d.workspace_id = o.workspace_id AND d.external_id = o.external_id) AS dismissed,
       (SELECT COUNT(*) FROM opportunities v WHERE v.workspace_id = o.workspace_id AND v.external_id = o.external_id) AS version_count,
       (SELECT MAX(r.opp_version) FROM reviews r WHERE r.workspace_id = o.workspace_id AND r.external_id = o.external_id) AS reviewed_version
     FROM opportunities o JOIN funders f ON f.workspace_id = o.workspace_id AND f.id = o.funder_id
     LEFT JOIN pursuits p ON p.workspace_id = o.workspace_id AND p.external_id = o.external_id
     WHERE o.workspace_id = ? AND o.is_current = 1 ORDER BY o.deadline_date IS NULL, o.deadline_date LIMIT 100`, ws);
  const refresh = await db.all<{ source: string; last_ok_at: string | null; last_attempt_at: string | null; last_error: string | null }>(
    "SELECT source, last_ok_at, last_attempt_at, last_error FROM refresh_state WHERE workspace_id = ? ORDER BY source DESC", ws);
  return { today, opportunities: rows.map((r) => ({ ...r, saved: r.saved === 1, dismissed: r.dismissed === 1 })), sources: refresh.map((r) => ({ ...r, ...freshness(r, today) })) };
}

const lanesOf = (members: Member[]): Lane[] => members.filter((m) => m.weekly_hours != null).map((m) => ({ id: m.id, name: m.display_name, title: m.title, weekly_hours: m.weekly_hours!,
  hours_exceptions: JSON.parse(m.hours_exceptions) as Record<string, number> }));

// The season planner for one pursuit: the stored deadline, every task placed from its offset, capacity per lane and week.
export async function planView(db: Sql, ws: string, id: string, viewer: { time_zone: string }) {
  const p = await getPursuit(db, ws, id);
  const cur = (await versionsOf(db, ws, id)).find((v) => v.is_current === 1);
  if (!p || !cur) return null;
  const today = await todayFor(db, ws, viewer.time_zone);
  const tasks = await db.all<PlanTask & { version: number }>(
    "SELECT id, title, offset_days, fixed_date, fixed_status, must_precede_deadline, hours, owner_id, version FROM tasks WHERE workspace_id = ? AND external_id = ? ORDER BY id", ws, id);
  const lanes = lanesOf(await listMembers(db, ws));
  const plan = buildPlan({ deadline: p.plan_deadline_date, confirmed: p.plan_deadline_confirmed === 1, baseline: p.plan_baseline_date, today, tasks, lanes });
  const w = await db.first<{ week_notes: string }>("SELECT week_notes FROM workspaces WHERE id = ?", ws);
  const published = { date: cur.deadline_date ?? p.plan_deadline_date, confirmed: cur.deadline_status === "confirmed", version: cur.version, note: cur.deadline_note };
  return {
    external_id: id, title: cur.title, funder: cur.funder_name, opp_version: cur.version, amendment_label: cur.amendment_label, posted_date: cur.posted_date,
    grant_requested_cents: p.grant_requested_cents, pursuit_version: p.version, published,
    // The funder amended the notice after the plan last took its date from it, and the plan is not on the new date.
    amendment: cur.version > p.plan_source_version && published.date !== p.plan_deadline_date
      ? { version: cur.version, label: cur.amendment_label, summary: cur.amendment_summary, posted_date: cur.posted_date, deadline_date: published.date, confirmed: published.confirmed } : null,
    range: { min: addDays(today, 1), max: addDays(plan.view_start, 67) },
    lanes, week_notes: JSON.parse(w?.week_notes ?? "{}") as Record<string, string>, plan, sentence: planSentence(plan),
    task_versions: Object.fromEntries(tasks.map((t) => [t.id, t.version])),
    time_zone: viewer.time_zone, reminders: reminders(p.plan_deadline_date, p.plan_deadline_confirmed === 1, viewer.time_zone, today),
  };
}
export type PlanView = NonNullable<Awaited<ReturnType<typeof planView>>>;

const STATUS_WORDS: Record<string, string> = { missing: "Missing", requested: "Requested", drafting: "Drafting", in_hand: "In hand" };

export async function materialsView(db: Sql, ws: string, id: string, viewer: { time_zone: string }) {
  const pv = await planView(db, ws, id, viewer);
  if (!pv) return null;
  const names = new Map((await listMembers(db, ws)).map((m) => [m.id, m.display_name]));
  const rows = await db.all<{ id: string; version: number; task_id: string; kind: string; title: string; status: string; evidence_title: string | null }>(
    `SELECT m.id, m.version, m.task_id, m.kind, m.title, m.status, e.title AS evidence_title FROM materials m LEFT JOIN evidence_items e ON e.workspace_id = m.workspace_id AND e.id = m.evidence_id
     WHERE m.workspace_id = ? AND m.external_id = ? ORDER BY m.id`, ws, id);
  const items = new Map(pv.plan.items.map((i) => [i.id, i]));
  return { external_id: id, title: pv.title, funder: pv.funder, deadline: { date: pv.plan.deadline, confirmed: pv.plan.confirmed },
    materials: rows.map((m) => { const t = items.get(m.task_id)!; return { id: m.id, version: m.version, kind: m.kind, title: m.title, status: m.status, status_words: STATUS_WORDS[m.status]!, evidence: m.evidence_title,
      task_id: m.task_id, task_version: pv.task_versions[m.task_id]!, owner_id: t.owner_id, owner: t.owner_id ? names.get(t.owner_id) ?? null : null,
      due_date: t.date, was_date: t.was, date_status: t.status, flags: t.flags.filter((f) => f !== "No owner") }; }) };
}

/* ---------- immutable snapshots ---------- */

export type ExportSnapshot = NonNullable<Awaited<ReturnType<typeof buildExport>>>;

// Checklist rows and calendar events as they stood when the export was made. CSV, the printable page and the ICS file all render from this.
export async function buildExport(db: Sql, ws: string, id: string, viewer: { time_zone: string }, by: string, at: string, demo: boolean) {
  const mv = await materialsView(db, ws, id, viewer), pv = await planView(db, ws, id, viewer);
  if (!mv || !pv) return null;
  const names = new Map((await listMembers(db, ws)).map((m) => [m.id, m.display_name]));
  const profile = await db.first<{ legal_name: string }>("SELECT legal_name FROM org_profile WHERE workspace_id = ?", ws);
  const word = (s: string) => (s === "confirmed" ? "Confirmed" : "Tentative");
  const status = pv.plan.confirmed ? "confirmed" as const : "tentative" as const;
  const events: IcsEvent[] = [
    { uid: `${id}-deadline@granttrack`, date: pv.plan.deadline, status, summary: `Funder deadline (${word(status)}): ${pv.funder}, ${pv.title}`,
      description: "Date only. The funder published no time, so none is given here.", alarm_days_before: REMINDER_DAYS },
    ...pv.plan.items.map((i) => ({ uid: `${id}-${i.id}@granttrack`, date: i.date, status: i.status,
      summary: `${i.title} (${word(i.status)}, ${i.owner_id ? names.get(i.owner_id) ?? "owner" : "no owner"})` })),
  ];
  const checklist = mv.materials.map((m) => ({ id: m.id, kind: m.kind, title: m.title, status: m.status_words, owner: m.owner, due_date: m.due_date, date_status: word(m.date_status), flags: m.flags, evidence: m.evidence }));
  return {
    label: demo ? "Synthetic sample: every organization, person and figure is fictional." : null,
    opportunity: { id, version: pv.opp_version, title: pv.title, funder: pv.funder, amendment_label: pv.amendment_label },
    deadline: { date: pv.plan.deadline, status, baseline_date: pv.plan.baseline, note: "Date only, no time published" },
    prepared_for: profile?.legal_name ?? null, created_by: names.get(by) ?? by, created_at: at, today: pv.plan.today, counts: pv.plan.counts,
    summary: { materials: checklist.length, in_hand: checklist.filter((c) => c.status === "In hand").length, without_owner: checklist.filter((c) => !c.owner).length,
      events: events.length, tentative_events: events.filter((e) => e.status === "tentative").length },
    checklist, events,
  };
}

export const exportCsv = (s: ExportSnapshot) => csv([
  ["Material", "Kind", "Status", "Owner", "Due", "Date status", "Flags", "Evidence on file"],
  ...s.checklist.map((c) => [c.title, c.kind, c.status, c.owner ?? "No owner", c.due_date, c.date_status, c.flags.join("; "), c.evidence]),
]);
export const exportIcs = (s: ExportSnapshot) => buildIcs({ name: `${s.opportunity.funder}: ${s.opportunity.title}`, stamp: s.created_at, events: s.events });

// What was known when a decision was recorded: the rules with their evidence, the three separate judgments, both match readings if unresolved.
export async function buildDecision(db: Sql, ws: string, id: string, viewer: { time_zone: string }, decision: "pursue" | "pass" | "undecided", reason: string | null, by: string, at: string) {
  const v = (await opportunityView(db, ws, id))!, pv = await planView(db, ws, id, viewer);
  const names = new Map((await listMembers(db, ws)).map((m) => [m.id, m.display_name]));
  return {
    opportunity: { id, version: v.current.version, title: v.current.title, funder: v.current.funder_name, amendment_label: v.current.amendment_label },
    decision, reason, decided_by: names.get(by) ?? by, decided_at: at,
    eligibility: { ...v.eligibility, reviewed_version: v.review?.version ?? null, review_stale: v.review?.stale ?? false,
      conditions: v.conditions.map((c) => ({ kind: c.kind, requirement: c.requirement, quote: c.quote, passage_verified: c.span != null, verdict: c.verdict, evidence: c.evidence?.title ?? null, rationale: c.rationale })) },
    strategic_fit: v.fit, staff_readiness: v.readiness && { ...v.readiness, plan: pv?.plan.counts ?? null },
    match: v.match && { status: v.match.status, grant_cents: v.match.grant_cents, percent_bp: v.match.percent_bp, basis: v.match.basis, basis_note: v.pursuit?.match_basis_note ?? null,
      none_unsupported: v.match.none_unsupported, readings: v.match.readings, counted_cents: v.match.counted_cents, pending_cents: v.match.pending_cents, excluded_cents: v.match.excluded_cents },
    deadline: pv && { date: pv.plan.deadline, status: pv.plan.confirmed ? "confirmed" : "tentative" },
    unknowns: v.review?.unknowns ?? [], questions_for_funder: [...(v.review?.questions ?? []), ...v.conditions.flatMap((c) => (c.question ? [c.question] : []))],
    dates_found: v.review?.deadlines ?? [], required_materials: v.review?.required_materials ?? [],
    review: v.review && { run_id: v.review.run_id, model: v.review.model, prompt_version: v.review.prompt_version, mode: v.review.mode, label: v.review.recorded ? RECORDED_LABEL : null },
  };
}
export type DecisionSnapshot = Awaited<ReturnType<typeof buildDecision>>;

/* ---------- the eligibility review job ---------- */

export type Job = { id: string; kind: string; status: string; mode: string; input: string; error: string | null; result: string | null; created_at: string; updated_at: string; next_action?: string | null };
// What the person can do after a failed run. Plain words for every code a job can end with; nothing here is provider text.
const NEXT: Record<string, string> = {
  timeout: "The review took longer than 90 seconds and was stopped. Nothing was stored. Any charge for that call is held as unknown until an operator reconciles it. You can run the review again.",
  no_key: "Live review is not set up on this server. An operator needs to add the API key. Nothing was stored.",
  cap_reached: "The spending limit for live reviews has been reached. An operator needs to look at the ledger. Nothing was stored.",
  kill_switch: "Live reviews are switched off by the operator. Nothing was stored.",
  stale_prices: "The price table is out of date, so paid reviews are paused until an operator checks it. Nothing was stored.",
  refusal: "The model declined to review this notice. Nothing was stored. Read the guidance by hand, or run the review again.",
  truncated: "The review was cut off before it finished. Nothing was stored. You can run it again.",
  malformed: "The review came back in a form that failed validation. Nothing was stored. You can run it again.",
  no_recording: "No recorded example exists for this notice version.",
  no_guidance: "This notice version has no stored guidance to review.",
  stalled: "The review stopped before it finished and was closed. Nothing was stored. If a call had been sent, its charge is held as unknown until an operator reconciles it. You can run the review again.",
  prompt_too_large: "The notice, profile and evidence together are too long for one review. Nothing was sent and nothing was spent. Shorten the pasted guidance to the eligibility, match, dates and submission sections and run it again.",
  unknown_model: "The server is set to a model with no pinned price, so the review was not sent. An operator needs to fix the model setting.",
  ledger_unavailable: "The spend ledger could not be read, so the review was not sent. Nothing was spent. Try again shortly.",
  duplicate_run: "This run was already sent once. Start a new review instead of repeating it.",
  provider_error: "The model provider did not answer. Nothing was stored. Any charge for that call is held as unknown until an operator reconciles it. You can run the review again.",
};
export const jobNextAction = (code: string | null) => NEXT[code ?? ""] ?? "The review did not finish. Nothing was stored. You can run it again.";
// A job must always end somewhere the person can act on. A live job is awaited inside its own request, where the meter's
// 60 s call timeout and the 90 s job timeout settle it. If the worker is stopped anyway (a dropped connection, a deploy),
// the row would stay "running" for ever: any job still in flight this long after its last update is closed as "stalled",
// and a ledger reservation it left behind is marked unknown, so the charge stays held until someone reconciles it.
export const STALLED_AFTER_MS = 150_000;
export async function sweepStalled(db: Sql, ws: string): Promise<number> {
  const cutoff = new Date(Date.now() - STALLED_AFTER_MS).toISOString();
  const stuck = await db.all<{ id: string; mode: string }>("SELECT id, mode FROM jobs WHERE workspace_id = ? AND status IN ('queued','running') AND updated_at < ?", ws, cutoff);
  let n = 0;
  for (const j of stuck) {
    if (await db.run("UPDATE jobs SET status = 'failed', error = 'stalled', updated_at = ? WHERE workspace_id = ? AND id = ? AND status IN ('queued','running') AND updated_at < ?", nowIso(), ws, j.id, cutoff) !== 1) continue;
    n++;
    // Only a reservation that never settled is touched: a settled or released row already says what happened.
    const l = await db.first<{ status: string }>("SELECT status FROM ledger WHERE run_id = ?", `${ws}:${j.id}`);
    if (l && (l.status === "reserved" || l.status === "pending")) await markUnknown(db, `${ws}:${j.id}`);
  }
  return n;
}
export async function getJob(db: Sql, ws: string, id: string): Promise<Job | null> {
  await sweepStalled(db, ws);
  const j = await db.first<Job>("SELECT id, kind, status, mode, input, error, result, created_at, updated_at FROM jobs WHERE workspace_id = ? AND id = ?", ws, id);
  return j && { ...j, next_action: j.status === "failed" ? jobNextAction(j.error) : null };
}

// Runs a queued job to reviewable or failed. A job that is no longer queued is left alone, so a retried request cannot run it twice.
// Live mode goes through meteredClaude; nothing else may call the provider. Recorded output takes the same path from Extraction.parse onward.
export async function runJob(db: Sql, env: { ANTHROPIC_API_KEY?: string; CLAUDE_MODEL?: string }, ws: string, id: string): Promise<void> {
  if (await db.run("UPDATE jobs SET status = 'running', updated_at = ? WHERE workspace_id = ? AND id = ? AND status = 'queued'", nowIso(), ws, id) !== 1) return;
  const job = (await getJob(db, ws, id))!;
  const input = JSON.parse(job.input) as { external_id: string; version: number };
  try {
    let raw: unknown, runId: string, model: string;
    if (job.mode === "recorded") {
      const rec = recordedFor(input.external_id, input.version);
      if (!rec) throw new JobFailure("no_recording");
      raw = rec.extraction; runId = `recorded:${id}`; model = recorded.model;
    } else {
      const o = await db.first<Opp>(`${OPP_SELECT} WHERE o.workspace_id = ? AND o.external_id = ? AND o.version = ?`, ws, input.external_id, input.version);
      const sections = await db.all<{ section_no: number; heading: string; text: string }>(
        "SELECT section_no, heading, text FROM guidance_sections WHERE workspace_id = ? AND external_id = ? AND version = ? ORDER BY section_no", ws, input.external_id, input.version);
      if (!o || !sections.length) throw new JobFailure("no_guidance");
      const profile = (await db.first<Record<string, unknown>>("SELECT legal_name, entity_type, principal_office, service_area, ages_served, staff, summary FROM org_profile WHERE workspace_id = ?", ws)) ?? {};
      const evidence = await db.all<{ id: string; title: string; body: string }>("SELECT id, title, body FROM evidence_items WHERE workspace_id = ? ORDER BY id", ws);
      runId = `${ws}:${id}`; model = env.CLAUDE_MODEL ?? DEFAULT_MODEL;
      let timer: ReturnType<typeof setTimeout> | undefined;
      // A timeout fails the job here. The ledger keeps the reservation until the call settles or a person reconciles it.
      const r = await Promise.race([
        meteredClaude(env, db, { runId, purpose: "eligibility", model, ...reviewRequest({ notice: { title: o.title, funder: o.funder_name, award_text: o.award_text }, sections, profile, evidence }) }),
        new Promise<never>((_, no) => { timer = setTimeout(() => no(new JobFailure("timeout")), LIVE_TIMEOUT_MS); }),
      ]).finally(() => clearTimeout(timer));
      if (!r.ok) throw new JobFailure(r.reason);
      raw = r.data;
    }
    const ex = parseExtraction(raw);
    if (!ex) throw new JobFailure("malformed");
    // Cancelled while the work was in flight: the draft is not applied.
    if ((await getJob(db, ws, id))?.status !== "running") return;
    const counts = await applyReview(db, { ws, externalId: input.external_id, version: input.version, runId, model, promptVersion: PROMPT_VERSION, mode: job.mode as "live" | "recorded", at: nowIso() }, ex);
    await db.run("UPDATE jobs SET status = 'reviewable', result = ?, updated_at = ? WHERE workspace_id = ? AND id = ? AND status = 'running'",
      JSON.stringify({ ...counts, run_id: runId, model, prompt_version: PROMPT_VERSION }), nowIso(), ws, id);
  } catch (e) {
    // Only a short code is stored: provider messages can carry document text.
    // The job gave up waiting, but the provider may still have done the work: the ledger row is marked unknown and its reservation stays held.
    if (e instanceof JobFailure && e.code === "timeout") await markUnknown(db, `${ws}:${id}`);
    const code = e instanceof JobFailure ? e.code : e instanceof PaidCallRefused ? e.reason : e instanceof z.ZodError ? "malformed" : "provider_error";
    await db.run("UPDATE jobs SET status = 'failed', error = ?, updated_at = ? WHERE workspace_id = ? AND id = ? AND status = 'running'", code, nowIso(), ws, id);
  }
}
class JobFailure extends Error { constructor(public code: string) { super(code); } }


/* ---------- saving an opportunity from the feed ---------- */

// A saved opportunity is a pursuit. Its starting figures come from the notice; everything after that is the reviewer's.
export async function savePursuit(db: Sql, ws: string, id: string, owner: string, today: string): Promise<boolean> {
  const o = (await versionsOf(db, ws, id)).find((v) => v.is_current === 1);
  if (!o) return false;
  const bp = o.match_percent_bp ?? 0;
  // ponytail: a notice with no published date gets a tentative placeholder 60 days out; ask for a date at save time if that ever misleads.
  const date = o.deadline_date ?? addDays(today, 60);
  await db.run(
    `INSERT OR IGNORE INTO pursuits (workspace_id, external_id, owner_id, grant_requested_cents, match_percent_bp, match_basis, plan_deadline_date, plan_deadline_confirmed, plan_baseline_date, plan_source_version)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
    ws, id, owner, o.award_ceiling_cents ?? 0, bp, bp === 0 || o.match_basis === "none" ? "none" : "unconfirmed", date, o.deadline_date && o.deadline_status === "confirmed" ? 1 : 0, date, o.version);
  await db.run("DELETE FROM dismissals WHERE workspace_id = ? AND external_id = ?", ws, id);
  return true;
}

/* ---------- a pilot's own notice, pasted as text ---------- */

// A starting workback for a pasted notice, as offsets from its deadline. Generic on purpose: the owner edits, adds and deletes.
const STARTER_TASKS: [number, number, string][] = [[35, 1, "Read the full guidance"], [30, 2, "Record the pursue or pass decision"], [28, 2, "Request letters and outside documents"],
  [21, 3, "Draft the budget"], [18, 4, "Draft the narrative"], [14, 2, "Gather required attachments"], [7, 3, "Internal review and revisions"], [2, 1, "Sign-off"], [1, 1, "Submit one day early"], [-3, 1, "File the confirmation and the submitted copy"]];
export const MAX_PILOT_NOTICES = 25;

export type PastedNotice = { title: string; funder: string; award_text: string | null; grant_requested_cents: number; deadline_date: string | null; deadline_confirmed: boolean; sections: { section_no: number; heading: string; text: string }[] };
// Goes through the importer seam like every other notice (source "manual", version 1), then is saved as a pursuit with a starter plan.
export async function createPastedNotice(db: Sql, ws: string, n: PastedNotice, member: string, today: string): Promise<string> {
  const id = `N-${crypto.randomUUID().replace(/-/g, "").slice(0, 10).toUpperCase()}`, funderId = `F-${id.slice(2)}`;
  await db.run("INSERT INTO funders (workspace_id, id, name) VALUES (?,?,?)", ws, funderId, n.funder);
  await importOpportunityVersion(db, ws, { external_id: id, version: 1, funder_id: funderId, source: "manual", source_url: null, fetched_at: nowIso(), posted_date: null, title: n.title,
    amendment_label: null, amendment_summary: null, award_ceiling_cents: n.grant_requested_cents, award_text: n.award_text, eligible_entities: null, geography: null,
    deadline_date: n.deadline_date, deadline_status: n.deadline_date && n.deadline_confirmed ? "confirmed" : "tentative", deadline_note: n.deadline_date ? "Entered by hand, date only" : "No deadline entered",
    deadline_time: null, deadline_tz: null, match_percent_bp: null, match_basis: null } as unknown as SourceRecord, n.sections.map((s) => ({ ...s, external_id: id, version: 1 })));
  await savePursuit(db, ws, id, member, today);
  await load(db, ws, "tasks", ["id", "external_id", "title", "offset_days", "hours", "owner_id"], STARTER_TASKS.map(([offset_days, hours, title], i) => ({ id: `${id}-T${String(i + 1).padStart(2, "0")}`, external_id: id, title, offset_days, hours, owner_id: member })));
  return id;
}
