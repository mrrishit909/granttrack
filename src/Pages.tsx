// Secondary screens: notices with sources and the guidance viewer, the materials checklist with its printable export, records, 404.
import { useEffect, useState, type ReactNode } from "react";
import fixture from "../fixtures/synthetic-case.json";
import { ApiError, Word, api, fmtDate, fmtStamp, pct, usd, useApi, type DecisionSnapshot, type ExportSnapshot, type Feed, type MaterialsView, type OpportunityView, type PlanView, type Source } from "./api";
import { ConfirmDelete, Failure, Link, navigate, useApp } from "./main";
import { Exports, OppColumn } from "./Season";
import { AddEvidence, NoNotice, PasteNotice, usePrimary } from "./Pilot";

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
  const { session, say, canEdit, readOnlyWhy } = useApp();
  const pilot = session!.workspace.kind === "pilot";
  const feed = useApi<Feed>("/api/opportunities");
  // The sample opens on Riverbend. A pilot opens on the notice in the URL, or its first one, or nothing yet.
  const id = url.searchParams.get("id") ?? (pilot ? feed.data?.opportunities[0]?.external_id ?? null : A), gv = url.searchParams.get("v");
  const opp = useApi<OpportunityView>(id ? `/api/opportunities/${encodeURIComponent(id)}${gv ? `?guidance_version=${encodeURIComponent(gv)}` : ""}` : null);
  const [msg, setMsg] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [feedMsg, setFeedMsg] = useState("");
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
  const act = async (external: string, what: "save" | "dismiss" | "restore", title: string) => {
    setBusy(true);
    let m: string;
    try {
      feed.set(await api<Feed>(`/api/opportunities/${external}/${what}`, "POST"));
      m = what === "save" ? `${title} saved. It can now be reviewed and planned.` : what === "dismiss" ? `${title} dismissed. It stays in the list below and can be restored.` : `${title} restored to the feed.`;
      if (external === id) await opp.reload();
    } catch (e) { m = (e as ApiError).message; }
    setFeedMsg(m); say(m); setBusy(false);
  };
  const v = opp.data;
  const shown = feed.data.opportunities.filter((o) => !o.dismissed), gone = feed.data.opportunities.filter((o) => o.dismissed);
  return (
    <div className="wrap page">
      <h1 tabIndex={-1}>{pilot ? "Funding notices" : "Notices and sources"}</h1>
      {pilot && (
        <section aria-labelledby="paste-h" className="paste-sec">
          <h2 id="paste-h">Paste a funding notice</h2>
          {/* Open until the first notice is stored; after that it folds away so the notice being read comes first. */}
          <details className="adder" open={feed.data.opportunities.length === 0} key={feed.data.opportunities.length}>
            <summary>{feed.data.opportunities.length ? "Paste another notice" : "Notice details and guidance text"}</summary>
            <PasteNotice onDone={(newId) => { void feed.reload(); navigate(`/notices?id=${newId}`); }} />
          </details>
        </section>)}
      <div className="panes">
      <div className="pane-list">
      {!pilot && <section aria-labelledby="src-h">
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
      </section>}

      <section aria-labelledby="feed-h">
        <h2 id="feed-h">Funding feed</h2>
        <p className="small" role="status" data-feed-msg>{feedMsg}</p>
        {!shown.length ? <p className="quiet">{pilot ? "No notices yet. Paste one above." : "Nothing in the feed. Check a source for updates, or restore a dismissed notice below."}</p> : (
          <ul className="feed">
            {shown.map((o) => (
              <li key={o.external_id} className={o.external_id === id ? "on" : undefined} data-feed={o.external_id}>
                <p className="illus">{o.funder_name} · {o.external_id}</p>
                <h3>{o.title}</h3>
                <p className="small">{o.award_text ? `${o.award_text}. ` : ""}Closes {o.deadline_date ? fmtDate(o.deadline_date, true) : "not stated"} <Status s={o.deadline_status} /> <span className="quiet">{o.deadline_note}</span></p>
                <p className="small quiet">Notice v{o.version}{o.amendment_label ? ` (${o.amendment_label})` : ""}, {o.version_count} version{o.version_count === 1 ? "" : "s"} kept. {o.saved ? <><strong>Saved.</strong> {o.reviewed_version == null ? "Not reviewed." : o.reviewed_version === o.version ? "Eligibility reviewed." : `Review is stale: made on v${o.reviewed_version}.`} Decision: {o.decision}.</> : "Not saved."}</p>
                <p className="feed-acts">
                  <Link to={`/notices?id=${o.external_id}`} aria-current={o.external_id === id ? "page" : undefined}>Read the guidance<span className="sr"> for {o.title}</span></Link>
                  {!o.saved && <>
                    <button type="button" className="btn" disabled={busy || !canEdit} onClick={() => void act(o.external_id, "save", o.title)}>Save<span className="sr"> {o.title}</span></button>
                    <button type="button" className="btn" disabled={busy || !canEdit} onClick={() => void act(o.external_id, "dismiss", o.title)}>Dismiss<span className="sr"> {o.title}</span></button>
                  </>}
                </p>
              </li>))}
          </ul>)}
        {gone.length > 0 && <>
          <h3 className="sub">Dismissed</h3>
          <ul className="dismissed">{gone.map((o) => <li key={o.external_id} data-dismissed={o.external_id}>{o.title}, {o.funder_name} <button type="button" className="btn" disabled={busy || !canEdit} onClick={() => void act(o.external_id, "restore", o.title)}>Restore<span className="sr"> {o.title}</span></button></li>)}</ul>
        </>}
      </section>
      </div>

      <div className="pane-detail">
      <section aria-labelledby="g-h" className="guidance">
        <h2 id="g-h">Guidance</h2>
        {opp.error ? <div role="alert"><p>{opp.error.message}</p><button type="button" className="btn" onClick={() => void opp.reload()}>Try again</button></div>
          : !id ? <p className="quiet">The guidance you paste appears here, cut into numbered sections.</p>
          : !v ? <p className="loading" aria-busy="true">Loading the guidance</p> : <>
            <p className="illus">{v.current.funder_name}</p>
            <h3>{v.current.title}</h3>
            <label className="pick">Version <select value={v.sections_version} onChange={(e) => navigate(`/notices?id=${id}&v=${e.target.value}`)}>
              {v.versions.map((x) => <option key={x.version} value={x.version}>v{x.version}{x.amendment_label ? `, ${x.amendment_label}` : ", original"}{x.posted_date ? `, posted ${fmtDate(x.posted_date, true)}` : ""}{x.is_current ? " (current)" : " (superseded)"}</option>)}
            </select></label>
            {v.sections_version !== v.current.version && <p className="small why">You are reading a superseded version. It is kept so earlier reviews and decisions still point at what was read.</p>}
            <p className="small quiet">{v.review && v.review.version === v.sections_version ? "Marked sentences are the passages the eligibility review quoted, checked by code against this text. A quote that is not in the text is never marked. A mark shows the sentence is here, not that it supports the verdict." : "No review was made on this version, so nothing is marked."}</p>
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

      {v && (
        <section aria-labelledby="rv-h" className="review">
          <h2 id="rv-h">Eligibility review</h2>
          {v.pursuit ? <div className="opp solo" data-opp={v.id}><OppColumn key={v.id} v={v as Parameters<typeof OppColumn>[0]["v"]} set={opp.set as never} reload={async () => { await Promise.all([opp.reload(), feed.reload()]); }} after={() => void feed.reload()} /></div>
            : <div className="empty"><p><strong>Not saved yet.</strong> Save this opportunity from the feed to review its eligibility against your evidence and record a decision.</p></div>}
        </section>)}
      </div>
      </div>
    </div>
  );
}

/* ---------- materials checklist ---------- */

export function Checklist({ url }: { url: URL }) {
  const { session, say, canEdit, readOnlyWhy } = useApp();
  const { id: primary, ready } = usePrimary(url.searchParams.get("id"));
  const m = useApi<MaterialsView>(primary ? `/api/pursuits/${primary}/materials` : null);
  const [msg, setMsg] = useState("");
  if (ready && !primary) return <NoNotice what="Materials checklist" />;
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
  const edit = async (row: MaterialsView["materials"][number], body: object, done: string) => {
    let text: string;
    try { const r = await api<{ materials: MaterialsView }>(`/api/materials/${row.id}`, "PATCH", { version: row.version, ...body }); m.set(r.materials); text = done; }
    catch (e) { text = (e as ApiError).message; await m.reload(); }
    setMsg(text); say(text);
  };
  const change = async (path: string, method: string, body: object | undefined, done: string) => {
    let text: string;
    try { const r = await api<{ materials: MaterialsView }>(path, method, body); m.set(r.materials); text = done; }
    catch (e) { text = (e as ApiError).message; await m.reload(); }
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
      {!d.materials.length ? <p className="quiet">No materials are listed yet. The eligibility review lists the documents the guidance asks for; add the ones you need to track below.</p> : (
        <table className="list">
          <thead><tr><th scope="col">Material</th><th scope="col">Status</th><th scope="col">Owner</th><th scope="col">Due</th></tr></thead>
          <tbody>
            {d.materials.map((r) => (
              <tr key={r.id} data-material={r.id}>
                <th scope="row"><span className="illus">{r.kind}</span>{r.title}{r.evidence && <span className="small quiet">On file: {r.evidence}</span>}
                  <Rename key={r.version} title={r.title} off={!canEdit} save={(title) => void edit(r, { title }, `Renamed to "${title}". Logged.`)}
                    remove={() => void change(`/api/materials/${r.id}?version=${r.version}`, "DELETE", undefined, `${r.title}: deleted from the checklist. Logged.`)} /></th>
                <td data-label="Status">
                  <select className={r.status === "in_hand" ? "confirmed" : "tentative"} aria-label={`Status of ${r.title}`} value={r.status} disabled={!canEdit} onChange={(e) => void edit(r, { status: e.target.value }, `${r.title}: status set to ${STATUS[e.target.value]}. Logged.`)}>
                    {Object.entries(STATUS).map(([k, w]) => <option key={k} value={k}>{w}</option>)}
                  </select>
                </td>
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
      <AddMaterial externalId={primary!} off={!canEdit} add={(body, done) => void change(`/api/pursuits/${primary}/materials`, "POST", body, `${(body as { title: string }).title}: added to the checklist.`).then(done)} />
      <section aria-labelledby="ex-h" className="export">
        <h2 id="ex-h">Export</h2>
        <Exports externalId={primary!} />
      </section>
    </div>
  );
}

const STATUS: Record<string, string> = { missing: "Missing", requested: "Requested", drafting: "Drafting", in_hand: "In hand" };
function AddMaterial({ externalId, off, add }: { externalId: string; off: boolean; add: (body: object, done: () => void) => void }) {
  const plan = useApi<PlanView>(`/api/pursuits/${externalId}/plan`);
  const [title, setTitle] = useState(""), [kind, setKind] = useState("attachment"), [task, setTask] = useState("");
  const [bad, setBad] = useState("");
  const submit = () => {
    if (title.trim().length < 2) return setBad("Name the item.");
    if (!task) return setBad("Choose the workback task that produces it. Its owner and date become the item's.");
    setBad("");
    add({ title: title.trim(), kind, task_id: task }, () => { setTitle(""); setTask(""); });
  };
  return (
    <details className="adder" data-add="material">
      <summary>Add a checklist item</summary>
      <div className="adder-form">
        <label>Item <input type="text" maxLength={200} value={title} disabled={off} onChange={(e) => setTitle(e.target.value)} /></label>
        <label>Kind <select value={kind} disabled={off} onChange={(e) => setKind(e.target.value)}>{["attachment", "letter", "budget", "budget evidence", "narrative", "form"].map((k) => <option key={k}>{k}</option>)}</select></label>
        <label>Produced by task <select value={task} disabled={off || !plan.data} onChange={(e) => setTask(e.target.value)}>
          <option value="">{plan.data ? "Choose a task" : "Loading tasks"}</option>
          {plan.data?.plan.items.map((i) => <option key={i.id} value={i.id}>{fmtDate(i.date)}: {i.title.slice(0, 70)}</option>)}
        </select></label>
        <button type="button" className="btn" disabled={off} onClick={submit}>Add item</button>
      </div>
      {bad && <p className="flag" role="alert">{bad}</p>}
    </details>
  );
}

function Rename({ title, off, save, remove }: { title: string; off: boolean; save: (t: string) => void; remove: () => void }) {
  const [t, setT] = useState(title);
  return (
    <details className="rename">
      <summary>Rename or delete<span className="sr"> {title}</span></summary>
      <label>Name <input type="text" maxLength={200} value={t} disabled={off} onChange={(e) => setT(e.target.value)} /></label>
      <button type="button" className="btn" disabled={off || t.trim().length < 2 || t.trim() === title} onClick={() => save(t.trim())}>Save name</button>{" "}
      <ConfirmDelete what="item" off={off} onDelete={remove} />
    </details>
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

/* ---------- records: decision cards, activity, review runs ---------- */

type Decisions = { decisions: { id: string; external_id: string; opp_version: number; current_version: number; stale: boolean; decision: string; decided_at: string; snapshot: DecisionSnapshot }[] };
type Audit = { events: { id: number; at: string; action: string; subject: string; actor_name: string }[] };
type Usage = { analysis_mode: string; live_available: boolean; jobs: { id: string; kind: string; status: string; mode: string; error: string | null; created_at: string; input: string }[]; calls: { runs: number } };
const ACTION: Record<string, string> = { "demo.start": "opened the sample", "demo.reset": "reset the sample", "demo.actor": "switched actor", "deadline.move": "moved the deadline for", "task.assign": "changed the owner of", "task.update": "edited task", "task.create": "added task", "task.delete": "deleted task", "material.create": "added checklist item", "material.delete": "deleted checklist item", "match_line.create": "added match line", "match_line.delete": "deleted match line",
  "material.update": "edited checklist item", "match_line.update": "edited match line", "org.update": "edited the organization profile", "opportunity.save": "saved", "opportunity.dismiss": "dismissed", "opportunity.restore": "restored",
  "decision.record": "recorded a decision on", "pursuit.update": "changed reviewer inputs for", "source.refresh": "checked for updates from", "source.refresh_failed": "tried a refresh that failed from", "job.create": "started a review, run", "job.cancel": "cancelled run", "export.create": "created export" };
const ELIG: Record<string, string> = { conflict: "Not eligible", clear: "Every rule met", not_reviewed: "Not reviewed", unresolved: "No rule failed" };
const day = (iso: string) => new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" }).format(new Date(iso));

export function Records() {
  const { session } = useApp();
  const dec = useApi<Decisions>("/api/decisions"), log = useApi<Audit>("/api/audit"), use = useApi<Usage>("/api/usage");
  const firstErr = dec.error ?? log.error ?? use.error;
  if (firstErr && !(dec.data && log.data && use.data)) return <Failure error={firstErr} retry={() => Promise.all([dec.reload(), log.reload(), use.reload()])} />;
  if (!dec.data || !log.data || !use.data) return <Loading what="records" />;
  return (
    <div className="wrap page">
      <h1 tabIndex={-1}>Decision records</h1>
      <p>Each record is a snapshot taken when the decision was made: the rules with their evidence, then strategic fit and staff readiness as separate judgments. A record is never edited. A change of mind is a new record.</p>
      {!dec.data.decisions.length ? (
        <div className="empty first">
          <p><strong>No decisions recorded yet.</strong> A decision starts with the eligibility review: it sets each rule in the guidance beside the evidence you hold. Three Counties has not been reviewed.</p>
          <p><Link className="go" to="/season">Go to the eligibility review</Link></p>
        </div>
      ) : (
        <ol className="cards">
          {dec.data.decisions.map((d) => { const s = d.snapshot; return (
            <li key={d.id} className={`card ${d.decision}`} data-record={d.id}>
              <header>
                <p className="card-date">{day(s.decided_at)}</p>
                <h2><span className={`verdict ${d.decision === "pursue" ? "v-met" : d.decision === "pass" ? "v-not" : "v-unknown"}`}>{d.decision[0]!.toUpperCase() + d.decision.slice(1)}</span> {s.opportunity.title}</h2>
                <p className="small">Decided by <strong>{s.decided_by}</strong>, {fmtStamp(s.decided_at)}. {s.opportunity.funder}. Made against notice v{s.opportunity.version}{s.opportunity.amendment_label ? ` (${s.opportunity.amendment_label})` : ""}. Record {d.id.slice(0, 8)}.</p>
                {d.stale && <p className="stale-note" data-stale-record><strong>Stale.</strong> The notice is now v{d.current_version}. This record still shows what was known at v{d.opp_version}; review the current version and record a new decision.</p>}
                {s.review?.label && <p className="recorded">{s.review.label}</p>}
                {s.reason && <p className="small">Reason given: {s.reason}</p>}
              </header>
              <div className="assess">
                <section aria-label="Eligibility">
                  <h3>Eligibility</h3>
                  <p><strong>{ELIG[s.eligibility.state]}</strong>{s.eligibility.state === "unresolved" ? `, ${s.eligibility.unknown} unknown open` : ""}{s.eligibility.review_stale ? " (the review was already stale)" : ""}.</p>
                  <ul>{s.eligibility.conditions.map((c, n) => <li key={n}><span className={`verdict ${c.verdict === "met" ? "v-met" : c.verdict === "not_met" ? "v-not" : "v-unknown"}`}>{c.verdict === "met" ? "Met" : c.verdict === "not_met" ? "Not met" : "Unknown"}</span> {c.requirement} {c.passage_verified ? "" : "(passage not verified) "}<span className="quiet">{c.evidence ? `Evidence: ${c.evidence}.` : "No evidence on file."}</span></li>)}</ul>
                </section>
                <section aria-label="Strategic fit">
                  <h3>Strategic fit</h3>
                  <p><strong>{s.strategic_fit?.score != null ? `${s.strategic_fit.score} of 100` : "Not scored"}</strong>{s.strategic_fit && !s.strategic_fit.applied ? ", not applied: an eligibility rule was not met" : ""}.</p>
                  {s.strategic_fit?.note && <p className="small quiet">{s.strategic_fit.note}</p>}
                </section>
                <section aria-label="Staff readiness">
                  <h3>Staff readiness</h3>
                  <p><strong>{s.staff_readiness?.level ? s.staff_readiness.level[0]!.toUpperCase() + s.staff_readiness.level.slice(1).replace("_", " ") : "Not assessed"}</strong>.</p>
                  {s.staff_readiness?.note && <p className="small quiet">{s.staff_readiness.note}</p>}
                  {s.staff_readiness?.plan && s.staff_readiness.plan.total > 0 && <p className="small quiet">Plan at the time: {s.staff_readiness.plan.over} tasks in over-capacity weeks, {s.staff_readiness.plan.unowned} without an owner.</p>}
                </section>
              </div>
              <dl className="card-foot">
                <div><dt>Match</dt>
                  <dd>{!s.match || s.match.status === "no_match_required" ? "No match required." : s.match.status === "pending_clarification"
                    ? <>Pending clarification. {pct(s.match.percent_bp)} on {usd(s.match.grant_cents)}: {s.match.readings.map((r) => `${usd(r.match_cents)} if measured on ${r.basis === "grant_amount" ? "the grant amount" : "total project cost"}`).join(", or ")}.</>
                    : <>{usd(s.match.readings[0]!.match_cents)} on a total project cost of {usd(s.match.readings[0]!.total_cents)}. Source: {s.match.basis_note}.</>}</dd></div>
                <div><dt>Open unknowns</dt><dd>{s.unknowns.length ? <ul>{s.unknowns.map((u) => <li key={u.topic}><strong>{u.topic}.</strong> {u.why}</li>)}</ul> : "None."}</dd></div>
                {s.deadline && <div><dt>Deadline then</dt><dd>{fmtDate(s.deadline.date, true)} <Status s={s.deadline.status as "confirmed" | "tentative"} /></dd></div>}
              </dl>
            </li>); })}
        </ol>)}
      <div className="cols">
        <section aria-labelledby="a-h">
          <h2 id="a-h">Activity</h2>
          <ol className="log">{log.data.events.map((e) => <li key={e.id}><span className="quiet">{fmtStamp(e.at)}</span> {e.actor_name} {ACTION[e.action] ?? e.action} <span className="quiet">{e.action.startsWith("demo.") || e.action === "org.update" ? "" : e.subject.slice(0, 24)}</span></li>)}</ol>
        </section>
        <section aria-labelledby="u-h">
          <h2 id="u-h">Review runs</h2>
          <p className="small">{session!.workspace.kind === "pilot" ? (session!.live.available ? `Live review is available (${session!.live.model}).` : session!.live.message)
            : `Live review is off in the sample. ${session!.recorded_label}: reviews here replay a committed recording through the same checks a live result gets.`} Paid calls from this workspace: {use.data.calls.runs}.</p>
          {!use.data.jobs.length ? <p className="quiet small">No review has been run in this workspace.</p>
            : <ul className="log">{use.data.jobs.map((j) => <li key={j.id}><span className="quiet">{fmtStamp(j.created_at)}</span> {j.mode} review of {(JSON.parse(j.input) as { external_id: string }).external_id}: {j.status}{j.error ? ` (${j.error})` : ""}</li>)}</ul>}
        </section>
      </div>
    </div>
  );
}

/* ---------- organization: the profile the review reads, the reminder time zone, evidence records ---------- */

type Profile = { legal_name: string; entity_type: string | null; principal_office: string | null; service_area: string | null; ages_served: string | null; staff: string | null; summary: string | null; time_zone: string; version: number };
type Org = { profile: Profile | null; evidence: { id: string; kind: string; title: string; body: string }[] };
const FIELDS: [keyof Profile, string][] = [["legal_name", "Legal name"], ["entity_type", "Entity type"], ["principal_office", "Principal office"], ["service_area", "Where it works"], ["ages_served", "Ages served"], ["staff", "Staff"], ["summary", "Summary"]];
const ZONES = ["America/New_York", "America/Chicago", "America/Denver", "America/Phoenix", "America/Los_Angeles", "America/Anchorage", "Pacific/Honolulu", "UTC"];

export function Organization() {
  const { session, say, canEdit, readOnlyWhy, reload } = useApp();
  const pilot = session!.workspace.kind === "pilot";
  const org = useApi<Org>("/api/org");
  const removeEvidence = async (id: string, title: string) => {
    try { await api(`/api/evidence/${id}`, "DELETE"); await org.reload(); say(`${title}: deleted. Logged.`); } catch (e) { setBad((e as ApiError).message); }
  };
  const [form, setForm] = useState<Profile | null>(null);
  const [msg, setMsg] = useState("");
  const [bad, setBad] = useState("");
  useEffect(() => { if (org.data?.profile) setForm(org.data.profile); }, [org.data]);
  if (org.error && !org.data) return <Failure error={org.error} retry={org.reload} />;
  if (!org.data) return <Loading what="the organization" />;
  const cur = org.data.profile;
  if (!cur || !form) return <div className="wrap page"><h1 tabIndex={-1}>Organization profile</h1><div className="empty first"><p><strong>No profile yet.</strong> The eligibility review needs one to compare against the guidance.</p></div></div>;
  const dirty = (Object.keys(form) as (keyof Profile)[]).filter((k) => k !== "version" && (form[k] ?? "") !== (cur[k] ?? ""));
  const save = async () => {
    try {
      const r = await api<{ profile: Profile }>("/api/org", "PATCH", { version: cur.version, ...Object.fromEntries(dirty.map((k) => [k, form[k]])) });
      org.set({ ...org.data!, profile: r.profile });
      const m = `Profile saved${dirty.includes("time_zone") ? `. Reminders now fall at 09:00 in ${r.profile.time_zone}` : ""}. Logged.`;
      setMsg(m); setBad(""); say(m);
      if (dirty.includes("time_zone")) void reload();
    } catch (e) { setBad((e as ApiError).message); setMsg(""); say((e as ApiError).message); if ((e as ApiError).status === 409) void org.reload(); }
  };
  return (
    <div className="wrap page">
      <h1 tabIndex={-1}>Organization profile</h1>
      <p>The eligibility review compares each funder rule with this profile and the evidence records below. Keep it to what you can show on paper.</p>
      <div className="cols">
        <section aria-labelledby="p-h">
          <h2 id="p-h">Profile</h2>
          <form className="profile" onSubmit={(e) => { e.preventDefault(); void save(); }}>
            {FIELDS.map(([k, label]) => (
              <label key={k}>{label}<input type="text" maxLength={k === "summary" ? 500 : 200} value={(form[k] as string | null) ?? ""} disabled={!canEdit} onChange={(e) => setForm({ ...form, [k]: e.target.value })} /></label>))}
            <label>Time zone for reminders
              <select value={form.time_zone} disabled={!canEdit} onChange={(e) => setForm({ ...form, time_zone: e.target.value })}>
                {[...new Set([cur.time_zone, ...ZONES])].map((z) => <option key={z} value={z}>{z}</option>)}
              </select>
            </label>
            <p className="small quiet">Reminders are set only from confirmed deadlines, at 09:00 in this zone, seven days and one day before. A deadline itself is a date and has no time.</p>
            <button type="submit" className="btn" disabled={!canEdit || !dirty.length || form.legal_name.trim().length < 2}>Save profile</button>
            {!canEdit ? <p className="small why">{readOnlyWhy}</p> : !dirty.length ? <p className="small why">Nothing has changed.</p> : null}
            <p className="small" role="status" data-msg>{msg}</p>
            {bad && <p className="flag" role="alert">{bad}</p>}
          </form>
        </section>
        <section aria-labelledby="e-h">
          <h2 id="e-h">Evidence records</h2>
          <p className="small quiet">Reusable across opportunities. A rule counts as met only when one of these records shows it.</p>
          {!org.data.evidence.length ? <p className="quiet">No evidence records yet.{pilot ? " Add the documents you already hold: a determination letter, your latest return, an audit, a lease. A rule can only be shown as met against one of these." : ""}</p>
            : <ul className="evidence">{org.data.evidence.map((e) => <li key={e.id} data-evidence={e.id}><span className="illus">{e.id} · {e.kind}</span><b>{e.title}</b><span className="small">{e.body}</span>
                {pilot && <ConfirmDelete what="record" off={!canEdit} onDelete={() => void removeEvidence(e.id, e.title)} />}</li>)}</ul>}
          {pilot && <><h3 className="sub">Add an evidence record</h3><AddEvidence onDone={() => void org.reload()} /></>}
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
