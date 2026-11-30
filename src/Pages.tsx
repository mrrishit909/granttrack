// Secondary screens: notices with sources and the guidance viewer, the materials checklist with its printable export, records, 404.
import { useState, type ReactNode } from "react";
import fixture from "../fixtures/synthetic-case.json";
import { ApiError, Word, api, fmtDate, fmtStamp, pct, usd, useApi, type DecisionSnapshot, type ExportSnapshot, type Feed, type MaterialsView, type OpportunityView, type Source } from "./api";
import { Failure, Link, navigate, useApp } from "./main";
import { Exports } from "./Season";

const A = fixture.ids.riverbend;
const Loading = ({ what }: { what: string }) => <div className="wrap"><p className="state loading" aria-busy="true">Loading {what}</p></div>;
const Status = ({ s }: { s: "confirmed" | "tentative" }) => <span className={`tag ${s}`}>{Word[s]}</span>;

/* ---------- notices: feed, source freshness, guidance viewer ---------- */

const SOURCE_NAME: Record<string, string> = { synthetic: "Sample snapshot (bundled, fictional)", "grants.gov": "Grants.gov" };
function sourceWords(s: Source): ReactNode {
  const ok = s.last_ok_at ? `Last synced ${fmtDate(s.last_ok_at.slice(0, 10), true)}${s.age_days === 0 ? ", today" : `, ${s.age_days} days ago`}.` : "Never synced.";
  if (s.state === "failed") return <><span className="flag">Refresh failed: {s.last_error === "not_connected" ? "this source is not connected in this build" : "the source did not answer"}.</span>Last attempt {fmtStamp(s.last_attempt_at!)}. {ok}</>;
  return <><strong>{s.state === "fresh" ? "Fresh" : s.state === "stale" ? "Stale" : "Never synced"}.</strong> {ok}{s.state === "stale" ? " Check for updates before relying on a deadline." : ""}</>;
}

export function Notices({ url }: { url: URL }) {
  const { say, canEdit, readOnlyWhy } = useApp();
  const feed = useApi<Feed>("/api/opportunities");
  const id = url.searchParams.get("id") ?? A, gv = url.searchParams.get("v");
  const opp = useApi<OpportunityView>(`/api/opportunities/${encodeURIComponent(id)}${gv ? `?guidance_version=${encodeURIComponent(gv)}` : ""}`);
  const [msg, setMsg] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  if (feed.error && !feed.data) return <Failure error={feed.error} retry={feed.reload} />;
  if (!feed.data) return <Loading what="notices" />;
  const refresh = async (source: string) => {
    setBusy(true);
    let m: string;
    try {
      const r = await api<{ imported: { amendment_label: string | null; version: number }[] }>(`/api/sources/${source}/refresh`, "POST");
      m = r.imported.length ? `${r.imported.length} new notice version imported: ${r.imported.map((i) => i.amendment_label ?? `version ${i.version}`).join(", ")}.` : "No new versions. The snapshot is up to date.";
    } catch (e) { m = (e as ApiError).message; }
    setMsg((x) => ({ ...x, [source]: m })); say(m);
    await Promise.all([feed.reload(), opp.reload()]);
    setBusy(false);
  };
  const v = opp.data;
  return (
    <div className="wrap page">
      <h1 tabIndex={-1}>Notices and sources</h1>
      <section aria-labelledby="src-h">
        <h2 id="src-h">Sources</h2>
        <ul className="sources">
          {feed.data.sources.map((s) => (
            <li key={s.source} data-source={s.source} data-state={s.state}>
              <b>{SOURCE_NAME[s.source] ?? s.source}</b>
              <span className="small">{sourceWords(s)}</span>
              <button type="button" className="btn" disabled={busy || !canEdit} onClick={() => void refresh(s.source)}>{s.source === "synthetic" ? "Check for updates" : "Try again"}</button>
              <span className="small" role="status">{msg[s.source]}</span>
            </li>))}
        </ul>
        {!canEdit && <p className="small why">{readOnlyWhy}</p>}
        <p className="small quiet">This build ships a fictional snapshot and makes no request to Grants.gov. The importer keeps every notice version by external ID and version number.</p>
      </section>

      <section aria-labelledby="feed-h">
        <h2 id="feed-h">Saved opportunities</h2>
        {!feed.data.opportunities.length ? <p className="quiet">No notices in this workspace.</p> : (
          <ul className="feed">
            {feed.data.opportunities.map((o) => (
              <li key={o.external_id} className={o.external_id === id ? "on" : undefined}>
                <p className="illus">{o.funder_name} · {o.external_id}</p>
                <h3>{o.title}</h3>
                <p className="small">{o.award_text}. Closes {o.deadline_date ? fmtDate(o.deadline_date, true) : "not stated"} <Status s={o.deadline_status} /> <span className="quiet">{o.deadline_note}</span></p>
                <p className="small quiet">Notice v{o.version}{o.amendment_label ? ` (${o.amendment_label})` : ""}, {o.version_count} version{o.version_count === 1 ? "" : "s"} kept. {o.reviewed_version == null ? "Not reviewed." : o.reviewed_version === o.version ? "Eligibility reviewed." : `Review is stale: made on v${o.reviewed_version}.`} Decision: {o.decision ?? "none"}.</p>
                <Link to={`/notices?id=${o.external_id}`} aria-current={o.external_id === id ? "page" : undefined}>Read the guidance<span className="sr"> for {o.title}</span></Link>
              </li>))}
          </ul>)}
      </section>

      <section aria-labelledby="g-h" className="guidance">
        <h2 id="g-h">Guidance</h2>
        {opp.error ? <div role="alert"><p>{opp.error.message}</p><button type="button" className="btn" onClick={() => void opp.reload()}>Try again</button></div>
          : !v ? <p className="loading" aria-busy="true">Loading the guidance</p> : <>
            <p className="illus">{v.current.funder_name}</p>
            <h3>{v.current.title}</h3>
            <label className="pick">Version <select value={v.sections_version} onChange={(e) => navigate(`/notices?id=${id}&v=${e.target.value}`)}>
              {v.versions.map((x) => <option key={x.version} value={x.version}>v{x.version}{x.amendment_label ? `, ${x.amendment_label}` : ", original"}{x.posted_date ? `, posted ${fmtDate(x.posted_date, true)}` : ""}{x.is_current ? " (current)" : " (superseded)"}</option>)}
            </select></label>
            {v.sections_version !== v.current.version && <p className="small why">You are reading a superseded version. It is kept so earlier reviews and decisions still point at what was read.</p>}
            <p className="small quiet">{v.review && v.review.version === v.sections_version ? "Marked sentences are the passages the eligibility review quoted, checked by code against this text. A quote that is not in the text is never marked." : "No review was made on this version, so nothing is marked."}</p>
            <ol className="sections">
              {v.sections.map((s) => {
                const spans = v.review?.version === v.sections_version ? v.conditions.filter((c) => c.span && c.section_no === s.section_no).map((c) => c.span!).sort((x, y) => x.start - y.start) : [];
                const parts: ReactNode[] = []; let at = 0;
                for (const sp of spans) { if (sp.start < at) continue; parts.push(s.text.slice(at, sp.start), <mark key={sp.start}>{s.text.slice(sp.start, sp.end)}</mark>); at = sp.end; }
                parts.push(s.text.slice(at));
                return <li key={s.section_no}><h4>{s.section_no}. {s.heading}</h4><p>{parts}</p></li>;
              })}
            </ol>
          </>}
      </section>
    </div>
  );
}

/* ---------- materials checklist ---------- */

export function Checklist() {
  const { session, say, canEdit, readOnlyWhy } = useApp();
  const m = useApi<MaterialsView>(`/api/pursuits/${A}/materials`);
  const [msg, setMsg] = useState("");
  if (m.error && !m.data) return <Failure error={m.error} retry={m.reload} />;
  if (!m.data) return <Loading what="the checklist" />;
  const lanes = session!.members.filter((x) => x.plans_work);
  const assign = async (row: MaterialsView["materials"][number], member: string) => {
    let text: string;
    try {
      await api(`/api/tasks/${row.task_id}/owner`, "PUT", { version: row.task_version, member_id: member || null });
      text = `${row.title}: ${member ? `assigned to ${lanes.find((l) => l.id === member)?.display_name}` : "owner removed"}. Logged.`;
    } catch (e) { text = (e as ApiError).message; }
    await m.reload();
    setMsg(text); say(text);
  };
  const d = m.data, st = d.deadline.confirmed ? "confirmed" : "tentative";
  return (
    <div className="wrap page">
      <p className="illus">{d.funder}</p>
      <h1 tabIndex={-1}>Materials checklist</h1>
      <p>{d.title}. Funder deadline {fmtDate(d.deadline.date, true)} <Status s={st} />, date only. Each row is due on the date of the workback task that produces it, so the dates follow the deadline.</p>
      <p className="small" role="status" data-msg>{msg}</p>
      {!canEdit && <p className="small why">{readOnlyWhy}</p>}
      {!d.materials.length ? <p className="quiet">No materials are listed for this opportunity.</p> : (
        <table className="list">
          <thead><tr><th scope="col">Material</th><th scope="col">Status</th><th scope="col">Owner</th><th scope="col">Due</th></tr></thead>
          <tbody>
            {d.materials.map((r) => (
              <tr key={r.id} data-material={r.id}>
                <th scope="row"><span className="illus">{r.kind}</span>{r.title}{r.evidence && <span className="small quiet">On file: {r.evidence}</span>}</th>
                <td data-label="Status"><span className={`verdict ${r.status === "in_hand" ? "v-met" : "v-unknown"}`}>{r.status_words}</span></td>
                <td data-label="Owner">
                  <select aria-label={`Owner for ${r.title}`} value={r.owner_id ?? ""} disabled={!canEdit} onChange={(e) => void assign(r, e.target.value)}>
                    <option value="">No owner</option>
                    {lanes.map((l) => <option key={l.id} value={l.id}>{l.display_name}</option>)}
                  </select>
                  {!r.owner_id && <span className="flag">No owner</span>}
                </td>
                <td data-label="Due">{fmtDate(r.due_date, true)} <Status s={r.date_status} />{r.was_date && <span className="moved">Moved from {fmtDate(r.was_date)}</span>}{r.flags.map((f) => <span className="flag" key={f}>{f}</span>)}</td>
              </tr>))}
          </tbody>
        </table>)}
      <section aria-labelledby="ex-h" className="export">
        <h2 id="ex-h">Export</h2>
        <Exports externalId={A} />
      </section>
    </div>
  );
}

export function PrintChecklist({ id }: { id: string }) {
  const e = useApi<{ id: string; created_at: string; snapshot: ExportSnapshot }>(`/api/exports/${encodeURIComponent(id)}`);
  if (e.error && !e.data) return <Failure error={e.error} retry={e.reload} />;
  if (!e.data) return <Loading what="the export" />;
  const s = e.data.snapshot;
  return (
    <div className="wrap page print">
      <p className="print-bar"><Link to="/checklist">Back to the checklist</Link> <button type="button" className="btn" onClick={() => print()}>Print</button></p>
      {s.label && <p className="illus">{s.label}</p>}
      <p className="illus">{s.opportunity.funder} · notice v{s.opportunity.version}{s.opportunity.amendment_label ? ` (${s.opportunity.amendment_label})` : ""}</p>
      <h1 tabIndex={-1}>Materials checklist: {s.opportunity.title}</h1>
      <p>Prepared for {s.prepared_for} by {s.created_by}, {fmtStamp(s.created_at)}. Funder deadline <strong>{fmtDate(s.deadline.date, true)}</strong> <Status s={s.deadline.status} />. {s.deadline.note}.</p>
      <p className="small">{s.summary.materials} materials: {s.summary.in_hand} in hand, {s.summary.without_owner} without an owner. This is a snapshot: it does not change when the plan does.</p>
      <table className="list plain">
        <thead><tr><th scope="col">Material</th><th scope="col">Status</th><th scope="col">Owner</th><th scope="col">Due</th><th scope="col">Done</th></tr></thead>
        <tbody>
          {s.checklist.map((c) => (
            <tr key={c.id} data-row={c.id}>
              <th scope="row"><span className="illus">{c.kind}</span>{c.title}{c.evidence && <span className="small quiet">On file: {c.evidence}</span>}</th>
              <td data-label="Status">{c.status}</td>
              <td data-label="Owner">{c.owner ?? <span className="flag">No owner</span>}</td>
              <td data-label="Due">{fmtDate(c.due_date, true)}, {c.date_status}{c.flags.map((f) => <span className="flag" key={f}>{f}</span>)}</td>
              <td data-label="Done"><span className="box" aria-hidden="true" /></td>
            </tr>))}
        </tbody>
      </table>
    </div>
  );
}

/* ---------- records: profile, evidence, decisions, activity, review runs ---------- */

type Org = { profile: Record<string, string | number | null> | null; evidence: { id: string; kind: string; title: string; body: string }[] };
type Decisions = { decisions: { id: string; external_id: string; opp_version: number; decision: string; decided_at: string; snapshot: DecisionSnapshot }[] };
type Audit = { events: { id: number; at: string; action: string; subject: string; actor_name: string }[] };
type Usage = { analysis_mode: string; live_available: boolean; jobs: { id: string; kind: string; status: string; mode: string; error: string | null; created_at: string; input: string }[]; calls: { runs: number } };
const PROFILE: [string, string][] = [["legal_name", "Legal name"], ["entity_type", "Entity type"], ["principal_office", "Principal office"], ["service_area", "Where it works"], ["ages_served", "Ages served"], ["staff", "Staff"]];
const ACTION: Record<string, string> = { "demo.start": "opened the sample", "demo.reset": "reset the sample", "demo.actor": "switched actor", "deadline.move": "moved the deadline for", "task.assign": "changed the owner of",
  "decision.record": "recorded a decision on", "pursuit.update": "changed reviewer inputs for", "source.refresh": "checked for updates from", "source.refresh_failed": "tried a refresh that failed from", "job.create": "started a review, run", "job.cancel": "cancelled run", "export.create": "created export" };

export function Records() {
  const { session } = useApp();
  const org = useApi<Org>("/api/org"), dec = useApi<Decisions>("/api/decisions"), log = useApi<Audit>("/api/audit"), use = useApi<Usage>("/api/usage");
  const firstErr = org.error ?? dec.error ?? log.error ?? use.error;
  if (firstErr && !(org.data && dec.data && log.data && use.data)) return <Failure error={firstErr} retry={() => Promise.all([org.reload(), dec.reload(), log.reload(), use.reload()])} />;
  if (!org.data || !dec.data || !log.data || !use.data) return <Loading what="records" />;
  return (
    <div className="wrap page">
      <h1 tabIndex={-1}>Records</h1>
      <div className="cols">
        <section aria-labelledby="d-h" className="wide">
          <h2 id="d-h">Decision records</h2>
          <p className="small quiet">Each record is a snapshot taken when the decision was made. It is never edited: a change of mind is a new record.</p>
          {!dec.data.decisions.length ? <p className="quiet">No decisions recorded yet. Record one from the Season screen.</p> : (
            <ol className="records">
              {dec.data.decisions.map((d) => { const s = d.snapshot; return (
                <li key={d.id} data-record={d.id}>
                  <h3><span className={`verdict ${d.decision === "pursue" ? "v-met" : d.decision === "pass" ? "v-not" : "v-unknown"}`}>{d.decision[0]!.toUpperCase() + d.decision.slice(1)}</span> {s.opportunity.title}</h3>
                  <p className="small">{s.decided_by}, {fmtStamp(s.decided_at)}. {s.opportunity.funder}, notice v{s.opportunity.version}. Record {d.id.slice(0, 8)}.</p>
                  {s.review?.label && <p className="recorded">{s.review.label}</p>}
                  <dl className="three">
                    <dt>Eligibility</dt>
                    <dd>{s.eligibility.state === "conflict" ? "Not eligible" : s.eligibility.state === "clear" ? "Every rule met" : s.eligibility.state === "not_reviewed" ? "Not reviewed" : `No rule failed, ${s.eligibility.unknown} unknown open`}{s.eligibility.review_stale ? " (review was stale)" : ""}.
                      <ul>{s.eligibility.conditions.map((c, n) => <li key={n}>{c.verdict === "met" ? "Met" : c.verdict === "not_met" ? "Not met" : "Unknown"}: {c.requirement} {c.passage_verified ? "" : "(passage not verified) "}<span className="quiet">{c.evidence ? `Evidence: ${c.evidence}.` : "No evidence on file."}</span></li>)}</ul></dd>
                    <dt>Strategic fit</dt><dd>{s.strategic_fit?.score ?? "Not scored"}{s.strategic_fit?.score != null ? " of 100" : ""}{s.strategic_fit && !s.strategic_fit.applied ? ", not applied: an eligibility rule was not met" : ""}.</dd>
                    <dt>Staff readiness</dt><dd>{s.staff_readiness?.level ? s.staff_readiness.level.replace("_", " ") : "Not assessed"}{s.staff_readiness?.plan ? `. Plan at the time: ${s.staff_readiness.plan.over} tasks in over-capacity weeks, ${s.staff_readiness.plan.unowned} without an owner` : ""}.</dd>
                    <dt>Match</dt>
                    <dd>{!s.match || s.match.status === "no_match_required" ? "No match required." : s.match.status === "pending_clarification"
                      ? <>Pending clarification. {pct(s.match.percent_bp)} on {usd(s.match.grant_cents)}: {s.match.readings.map((r) => `${usd(r.match_cents)} if measured on ${r.basis === "grant_amount" ? "the grant amount" : "total project cost"}`).join(", or ")}.</>
                      : <>{usd(s.match.readings[0]!.match_cents)} on a total project cost of {usd(s.match.readings[0]!.total_cents)}. Source: {s.match.basis_note}.</>}</dd>
                    {s.unknowns.length > 0 && <><dt>Open unknowns</dt><dd>{s.unknowns.map((u) => u.topic).join(", ")}.</dd></>}
                  </dl>
                </li>); })}
            </ol>)}
        </section>
        <section aria-labelledby="o-h">
          <h2 id="o-h">Organization profile</h2>
          {org.data.profile ? <dl className="facts-dl">{PROFILE.map(([k, label]) => <div key={k}><dt>{label}</dt><dd>{org.data!.profile![k]}</dd></div>)}</dl> : <p className="quiet">No profile yet.</p>}
          <h2>Evidence records</h2>
          <ul className="evidence">{org.data.evidence.map((e) => <li key={e.id}><span className="illus">{e.id} · {e.kind}</span><b>{e.title}</b><span className="small">{e.body}</span></li>)}</ul>
        </section>
        <section aria-labelledby="a-h">
          <h2 id="a-h">Activity</h2>
          <ol className="log">{log.data.events.map((e) => <li key={e.id}><span className="quiet">{fmtStamp(e.at)}</span> {e.actor_name} {ACTION[e.action] ?? e.action} <span className="quiet">{e.action.startsWith("demo.") ? "" : e.subject.slice(0, 24)}</span></li>)}</ol>
          <h2>Review runs</h2>
          <p className="small">{use.data.live_available ? "Live review is on for this workspace." : `Live review is off in the sample. ${session!.recorded_label}: reviews here replay a committed recording through the same checks a live result gets.`} Paid calls from this workspace: {use.data.calls.runs}.</p>
          {!use.data.jobs.length ? <p className="quiet small">No review has been run in this workspace.</p>
            : <ul className="log">{use.data.jobs.map((j) => <li key={j.id}><span className="quiet">{fmtStamp(j.created_at)}</span> {j.mode} review of {(JSON.parse(j.input) as { external_id: string }).external_id}: {j.status}{j.error ? ` (${j.error})` : ""}</li>)}</ul>}
        </section>
      </div>
    </div>
  );
}

export function NotFound() {
  return (
    <div className="wrap"><div className="state">
      <p className="illus">404</p>
      <h1 tabIndex={-1}>There is no page at this address</h1>
      <p>The link may be old, or the address may have a typo.</p>
      <p><Link to="/">Go to the overview</Link> or <Link to="/season">open the sample season</Link>.</p>
    </div></div>
  );
}
