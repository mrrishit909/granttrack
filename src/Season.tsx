// The sample season: the deadline control, the planner, and below it the desk where the pursue or pass decision is made.
import { useEffect, useRef, useState } from "react";
import fixture from "../fixtures/synthetic-case.json";
import { ApiError, Word, addDays, api, dayDiff, fmtDate, fmtStamp, isDateOnly, newKey, pct, usd, useApi, useMedia, type ExportRow, type Feed, type Job, type OpportunityView, type PlanView } from "./api";
import { ConfirmDelete, Failure, Link, navigate, useApp } from "./main";
import { NoNotice, usePrimary } from "./Pilot";
import { Agenda, CalendarGrid, Outside, movedWords, type Live } from "./Planner";

const B = fixture.ids.three_counties;
type Opp = OpportunityView & { analysis_mode: "recorded" | "live" };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function Season({ url }: { url: URL }) {
  const { session, say, canEdit, readOnlyWhy } = useApp();
  // The sample works on Riverbend beside Three Counties. A pilot works on one of its own notices.
  const { pilot, feed, saved, id: primary, ready } = usePrimary(url.searchParams.get("id"));
  const plan = useApi<PlanView>(primary ? `/api/pursuits/${primary}/plan` : null);
  const a = useApi<Opp>(primary ? `/api/opportunities/${primary}` : null), b = useApi<Opp>(pilot ? null : `/api/opportunities/${B}`);
  const phone = useMedia("(max-width:767px)");
  const [picked, setView] = useState<"calendar" | "agenda" | null>(null);
  const view = picked ?? (phone ? "agenda" : "calendar");
  const [dir, setDir] = useState(0);
  const me = session!.members.find((m) => m.id === session!.member.id);
  const [ghostLane, setGhostLane] = useState<string | null>(me?.plans_work ? me.id : null);
  const [peek, setPeek] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [err, setErr] = useState("");
  const [note, setNote] = useState("");
  const [quiet, setQuiet] = useState(false);
  const [dlgMsg, setDlgMsg] = useState("");
  const busy = useRef(false);

  if (feed.error && !feed.data && pilot) return <Failure error={feed.error} retry={feed.reload} />;
  if (ready && !primary) return <NoNotice what="Season" />;
  if (plan.error && !plan.data) return <Failure error={plan.error} retry={plan.reload} />;
  const p = plan.data;
  if (!p) return <div className="wrap"><p className="state loading" aria-busy="true">Loading the season</p></div>;
  const pl = p.plan, st = pl.confirmed ? "confirmed" : "tentative", c = pl.counts;
  const src = feed.data?.sources.find((s) => s.source === "synthetic");

  // One request at a time. aria-disabled, not disabled, so the pressed button keeps focus across the re-render.
  const guarded = async (f: () => Promise<void>) => {
    if (busy.current) return;
    if (!canEdit) { setErr(readOnlyWhy!); say(readOnlyWhy!); return; }
    busy.current = true;
    try { await f(); setErr(""); }
    catch (e) { const m = (e as ApiError).message; setErr(m); say(m); if ((e as ApiError).status === 409) void plan.reload(); }
    finally { busy.current = false; }
  };
  const move = (date: string, confirmed?: boolean) => guarded(async () => {
    const r = await api<{ plan: PlanView }>(`/api/pursuits/${primary}/deadline`, "PUT", { version: p.pursuit_version, date, confirmed });
    setDir(Math.sign(dayDiff(date, pl.deadline)));
    setTimeout(() => setDir(0), 400);
    plan.set(r.plan);
    say(r.plan.sentence);
    void a.reload();
  });
  const check = () => guarded(async () => {
    const r = await api<{ imported: { external_id: string; version: number; amendment_label: string | null }[] }>("/api/sources/synthetic/refresh", "POST");
    const m = r.imported.length ? `${r.imported.length} new notice version imported: ${r.imported.map((i) => `${i.amendment_label ?? "version " + i.version}`).join(", ")}. Reviews made on the earlier version are now marked stale.`
      : "No new versions. The snapshot is up to date.";
    setNote(m); setQuiet(false); say(m);
    await Promise.all([plan.reload(), a.reload(), b.reload(), feed.reload()]);
  });
  const assign = (id: string, member: string | null) => guarded(async () => {
    try {
      const r = await api<{ plan: PlanView }>(`/api/tasks/${id}/owner`, "PUT", { version: p.task_versions[id], member_id: member });
      plan.set(r.plan);
      const m = `Owner set to ${member ? p.lanes.find((l) => l.id === member)?.name : "no owner"}. Logged.`;
      setDlgMsg(m); say(m);
    } catch (e) { setDlgMsg((e as ApiError).message); throw e; }
  });
  const edit = (id: string, body: object) => guarded(async () => {
    try {
      const r = await api<{ plan: PlanView }>(`/api/tasks/${id}`, "PATCH", { version: p.task_versions[id], ...body });
      plan.set(r.plan);
      setDlgMsg("Task saved. Logged."); say(`Task saved. ${r.plan.sentence}`);
    } catch (e) { setDlgMsg((e as ApiError).message); throw e; }
  });
  const addTask = (body: object, done: () => void) => guarded(async () => {
    const r = await api<{ plan: PlanView }>(`/api/pursuits/${primary}/tasks`, "POST", body);
    plan.set(r.plan); done();
    const m = `Task added. ${r.plan.plan.counts.total} tasks in the plan.`;
    setNote(m); setQuiet(false); say(m);
  });
  const removeTask = (id: string) => guarded(async () => {
    try {
      const r = await api<{ plan: PlanView }>(`/api/tasks/${id}?version=${p.task_versions[id]}`, "DELETE");
      setOpen(null); setDlgMsg("");
      plan.set(r.plan);
      const m = `Task deleted. ${r.plan.plan.counts.total} tasks in the plan. Logged.`;
      setNote(m); setQuiet(false); say(m);
      requestAnimationFrame(() => document.querySelector<HTMLElement>("main h1")?.focus());   // the chip is gone, so focus goes to the page heading
    } catch (e) { setDlgMsg((e as ApiError).message); throw e; }
  });
  const closeTask = () => {
    const id = open;
    setOpen(null); setDlgMsg("");
    // Focus returns to the task that opened the sheet, even though the plan re-rendered and the chip may have changed lanes.
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`button[data-id="${id}"]`)?.focus());
  };
  const live: Live = { dir, ghostLane, setGhostLane, peek, setPeek, onOpen: (id) => { setDlgMsg(""); setOpen(id); } };
  const off = !canEdit;

  return (
    <div className="wrap">
      <div className="band">
        <div className="what">
          <p className="illus long">{session!.workspace.name}{pilot ? "" : ", Harlow County"}</p>
          <h1 tabIndex={-1}>{pilot ? p.funder : "Riverbend"}: {p.title.replace(/, 2027 cycle$/, "")}</h1>
          {pilot && saved.length > 1 && <label className="pick small">Notice <select value={primary!} onChange={(e) => navigate(`/season?id=${e.target.value}`)}>{saved.map((o) => <option key={o.external_id} value={o.external_id}>{o.title}</option>)}</select></label>}
          <p className="small quiet">{usd(p.grant_requested_cents)} requested. Notice v{p.opp_version}{p.amendment_label ? <>, {p.amendment_label}<span className="long">, posted {fmtDate(p.posted_date!, true)}</span></> : ""}. {session!.workspace.today_is_sample ? "Sample today" : "Today"}: {fmtDate(pl.today, true)}.{!pilot && <> <button type="button" className="linkbtn" onClick={() => void check()}>Check for updates</button></>}</p>
          {/* One line for source state and import results. It can be dismissed; the next check brings it back. */}
          {!quiet && (note || src) && (
            <p className="small statusline" data-status>
              <span role="status">{note || <>Snapshot synced {fmtDate(src!.last_ok_at!.slice(0, 10), true)}, {src!.age_days === 0 ? "today" : `${src!.age_days} days ago`}.</>}</span>
              <button type="button" className="dismiss" onClick={() => setQuiet(true)}>Dismiss<span className="sr"> this notice</span></button>
            </p>)}
        </div>
        <fieldset className="dl">
          <legend>
            <span className="long">Funder deadline: </span><span className={`dl-now ${st}`}>{fmtDate(pl.deadline, true)}</span> <span className="status">{Word[st]}</span>
            <span className="long quiet small">, date only (no time published)</span>
          </legend>
          <div className={`dl-extra${more ? " open" : ""}`} id="dl-extra">
            <label>Date <input type="date" value={pl.deadline} min={p.range.min} max={p.range.max} disabled={off} onChange={(e) => { if (isDateOnly(e.target.value) && e.target.value !== pl.deadline) void move(e.target.value); }} /></label>
            <label><input type="checkbox" checked={pl.confirmed} disabled={off} onChange={(e) => void move(pl.deadline, e.target.checked)} /> <span className="long">Funder confirmed this date in writing</span><span className="short">Funder confirmed</span></label>
            <button type="button" className="btn short-only" aria-disabled={off} onClick={() => void move(p.published.date)}>Back to published date</button>
          </div>
          <div className="dl-row">
            {([[-7, "7 days earlier", "-7 d"], [-1, "1 day earlier", "-1 d"], [1, "1 day later", "+1 d"], [7, "7 days later", "+7 d"]] as const).map(([n, long, short]) => (
              <button type="button" className="btn" key={n} aria-disabled={off} onClick={() => void move(addDays(pl.deadline, n))}><span className="long">{long}</span><span className="short">{short}<span className="sr">, {long}</span></span></button>))}
            <button type="button" className="btn long-only" aria-disabled={off} onClick={() => void move(p.published.date)}>Back to published date</button>
            <button type="button" className="btn short-only" aria-expanded={more} aria-controls="dl-extra" onClick={() => setMore(!more)}>{more ? "Less" : "More"}</button>
          </div>
          <p className="sum">
            <span><b>{c.moved}</b>moved</span><span><b>{c.fixed}</b>fixed<span className="long">, stayed</span></span>
            <span className={c.past ? "bad" : undefined}><b>{c.past}</b><span className="long">in the </span>past</span>
            <span className={c.over ? "bad" : undefined}><b>{c.over}</b>over<span className="long"> capacity</span></span>
            {c.after > 0 && <span className="bad"><b>{c.after}</b>after deadline</span>}
          </p>
          {off && <p className="small why">{readOnlyWhy}</p>}
          {err && <p className="flag" role="alert">{err}</p>}
        </fieldset>
      </div>

      {p.amendment && (
        <div className="amend" data-amendment>
          <p><strong>{p.amendment.label}</strong>, posted {fmtDate(p.amendment.posted_date!, true)}, moves the funder deadline to <span className={`dl-now ${p.amendment.confirmed ? "confirmed" : "tentative"}`}>{fmtDate(p.amendment.deadline_date, true)}</span> <span className="status">{p.amendment.confirmed ? "Confirmed" : "Tentative"}</span>. Your plan still works back from {fmtDate(pl.deadline, true)}.</p>
          <button type="button" className="btn" aria-disabled={off} onClick={() => void move(p.amendment!.deadline_date)}>Use the amended date</button>
        </div>
      )}

      <div className="tools">
        <h2>Workback<span className="long">, {fmtDate(pl.view_start).slice(4)} to {fmtDate(addDays(pl.view_start, 69), true).slice(4)}</span></h2>
        <span className="legend" aria-hidden="true"><span className="confirmed">Confirmed</span><span className="tentative">Tentative</span></span>
        <button type="button" className="btn" aria-pressed={view === "calendar"} onClick={() => { setView("calendar"); say("Calendar view."); }}>Calendar</button>
        <button type="button" className="btn" aria-pressed={view === "agenda"} onClick={() => { setView("agenda"); say("Agenda view."); }}>Agenda</button>
      </div>
      {pl.deadline !== pl.baseline && <p className="small quiet cmp">Compared with the plan first built for {fmtDate(pl.baseline, true)}.{view === "calendar" ? " Old positions show for one lane at a time, or for the task you point at or focus." : ""}</p>}
      {view === "calendar" ? (
        <div>
          <div className="cal-wrap" role="region" aria-label="Ten-week calendar" tabIndex={0}><CalendarGrid plan={pl} lanes={p.lanes} weekNotes={p.week_notes} funder={pilot ? p.funder : "Riverbend"} live={live} /></div>
          <Outside plan={pl} live={live} />
        </div>
      ) : <div className="agenda"><Agenda plan={pl} lanes={p.lanes} live={live} /></div>}
      <p className="small remind">
        {p.reminders.length ? <>Reminders ({p.time_zone}, the workspace time zone): {p.reminders.map((r) => `${fmtDate(r.date)} at ${r.local_time}`).join(", ")}.</>
          : pl.confirmed ? "No reminders left before this deadline." : "No reminders while the deadline is tentative. Reminders are set only from a confirmed date."}
      </p>

      <TaskDialog p={p} id={open} msg={dlgMsg} off={off} why={readOnlyWhy} onClose={closeTask} onAssign={(m) => void assign(open!, m)} onSave={(body) => void edit(open!, body)} onDelete={() => void removeTask(open!)} />
      <AddTask p={p} off={off} add={(body, done) => void addTask(body, done)} />

      <div className="desk">
        <div className="elig">
          <h2>{pilot ? "Eligibility" : "Eligibility, two opportunities"}</h2>
          <p className="illus">{pilot ? "" : "Guidance is fictional. "}Eligibility, strategic fit and staff readiness are kept apart: fit is never applied over a rule that is not met.</p>
          {(pilot ? [a] : [a, b]).map((o, n) => (
            <div className="opp" key={n} data-opp={n ? B : primary!}>
              {o.data ? <OppColumn v={o.data} set={o.set} reload={o.reload} after={() => void plan.reload()} />
                : o.error ? <div role="alert"><p>{o.error.message}</p><button type="button" className="btn" onClick={() => void o.reload()}>Try again</button></div>
                : <p className="loading" aria-busy="true">Loading the notice</p>}
            </div>))}
        </div>
        <div className="side">
          {a.data?.match && a.data.pursuit && <MatchPanel key={`${a.data.review?.version}-${a.data.pursuit.match_basis}`} v={a.data} set={a.set} after={() => void plan.reload()} />}
          <div className="export">
            <h2>Export</h2>
            <Exports externalId={primary!} />
          </div>
        </div>
      </div>
      {!pilot && <p className="foot illus">Capacity hours, tasks and both funders are sample data.</p>}
    </div>
  );
}

/* ---------- task sheet: a modal dialog, a bottom sheet on a phone ---------- */

type TaskItem = PlanView["plan"]["items"][number];
// Hours and schedule. A task either follows the deadline by an offset or sits on a fixed date; switching is an explicit choice.
function TaskForm({ i, off, onSave }: { i: TaskItem; off: boolean; onSave: (body: object) => void }) {
  const [hours, setHours] = useState(String(i.hours));
  const [kind, setKind] = useState(i.fixed ? "fixed" : "offset");
  const [offset, setOffset] = useState(String(i.offset_days ?? 7));
  const [date, setDate] = useState(i.date);
  const [status, setStatus] = useState<string>(i.fixed ? i.status : "confirmed");
  const [bad, setBad] = useState("");
  const save = () => {
    const h = Number(hours), o = Number(offset), body: Record<string, unknown> = {};
    if (!Number.isInteger(h) || h < 1 || h > 80) return setBad("Hours is a whole number from 1 to 80.");
    if (kind === "offset" && (offset === "" || !Number.isInteger(o) || o < -60 || o > 365)) return setBad("Days before the deadline is a whole number. Use a negative number for after the deadline.");
    if (kind === "fixed" && !isDateOnly(date)) return setBad("Choose a date.");
    if (h !== i.hours) body.hours = h;
    if (kind === "offset" && (i.fixed || o !== i.offset_days)) body.schedule = { kind, offset_days: o };
    if (kind === "fixed" && (!i.fixed || date !== i.date || status !== i.status)) body.schedule = { kind, fixed_date: date, fixed_status: status };
    setBad("");
    if (Object.keys(body).length) onSave(body); else setBad("Nothing has changed.");
  };
  return (
    <div className="task-form">
      <label htmlFor="task-hours">Hours</label>
      <input id="task-hours" type="number" min={1} max={80} step={1} inputMode="numeric" value={hours} disabled={off} onChange={(e) => setHours(e.target.value)} />
      <label htmlFor="task-kind">Schedule</label>
      <select id="task-kind" value={kind} disabled={off} onChange={(e) => setKind(e.target.value)}>
        <option value="offset">Follows the funder deadline</option>
        <option value="fixed">Fixed date, does not move</option>
      </select>
      {kind === "offset" ? <>
        <label htmlFor="task-offset">Days before the deadline</label>
        <input id="task-offset" type="number" min={-60} max={365} step={1} inputMode="numeric" value={offset} disabled={off} onChange={(e) => setOffset(e.target.value)} />
      </> : <>
        <label htmlFor="task-date">Date</label>
        <input id="task-date" type="date" value={date} disabled={off} onChange={(e) => setDate(e.target.value)} />
        <label htmlFor="task-status">This date is</label>
        <select id="task-status" value={status} disabled={off} onChange={(e) => setStatus(e.target.value)}><option value="confirmed">Confirmed</option><option value="tentative">Tentative</option></select>
      </>}
      {bad && <p className="flag" role="alert">{bad}</p>}
      <button type="button" className="btn" disabled={off} onClick={save}>Save task</button>
    </div>
  );
}

function TaskDialog({ p, id, msg, off, why, onClose, onAssign, onSave, onDelete }: { p: PlanView; id: string | null; msg: string; off: boolean; why: string | null; onClose: () => void; onAssign: (member: string | null) => void; onSave: (body: object) => void; onDelete: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const d = ref.current!; if (id && !d.open) d.showModal(); if (!id && d.open) d.close(); }, [id]);
  const i = p.plan.items.find((x) => x.id === id);
  return (
    <dialog ref={ref} aria-labelledby="task-title" onClose={() => { if (id) onClose(); }}>
      {i && <>
        <p className="illus">{i.fixed ? "Fixed date, does not move with the deadline" : i.offset_days! >= 0 ? `${i.offset_days} days before the funder deadline` : `${-i.offset_days!} days after the funder deadline`}</p>
        <h2 id="task-title">{i.title}</h2>
        <dl>
          <dt>Date</dt><dd>{fmtDate(i.date, true)}, <span className="status">{Word[i.status]}</span>{i.was && <span className="moved">{movedWords(i)}, from {fmtDate(i.was, true)}</span>}</dd>
          <dt>Effort</dt><dd>{i.hours} h (estimate)</dd>
          {i.flags.length > 0 && <><dt>Flags</dt><dd>{i.flags.map((f) => <span className="flag" key={f}>{f}</span>)}</dd></>}
        </dl>
        <label htmlFor="task-owner">Owner</label>
        <select id="task-owner" value={i.owner_id ?? ""} disabled={off} onChange={(e) => onAssign(e.target.value || null)}>
          <option value="">No owner</option>
          {p.lanes.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
        <TaskForm key={`${i.id}-${p.task_versions[i.id]}`} i={i} off={off} onSave={onSave} />
        {off && <p className="small why">{why}</p>}
        <p className="small dlg-msg" role="status">{msg}</p>
        <p className="dlg-acts"><button type="button" className="btn" onClick={() => ref.current?.close()}>Close</button> <ConfirmDelete key={i.id} what="task" off={off} onDelete={onDelete} /></p>
      </>}
    </dialog>
  );
}

function AddTask({ p, off, add }: { p: PlanView; off: boolean; add: (body: object, done: () => void) => void }) {
  const [title, setTitle] = useState(""), [hours, setHours] = useState("1"), [owner, setOwner] = useState(""), [offset, setOffset] = useState("7");
  const [bad, setBad] = useState("");
  const submit = () => {
    const h = Number(hours), o = Number(offset);
    if (title.trim().length < 2) return setBad("Give the task a name.");
    if (!Number.isInteger(h) || h < 1 || h > 80 || offset === "" || !Number.isInteger(o) || o < -60 || o > 365) return setBad("Hours is 1 to 80. Days before the deadline is a whole number.");
    setBad("");
    add({ title: title.trim(), hours: h, owner_id: owner || null, schedule: { kind: "offset", offset_days: o } }, () => setTitle(""));
  };
  return (
    <details className="adder" data-add="task">
      <summary>Add a task</summary>
      <div className="adder-form">
        <label>Task <input type="text" maxLength={200} value={title} disabled={off} onChange={(e) => setTitle(e.target.value)} /></label>
        <label>Hours <input type="number" min={1} max={80} inputMode="numeric" value={hours} disabled={off} onChange={(e) => setHours(e.target.value)} /></label>
        <label>Days before the deadline <input type="number" min={-60} max={365} inputMode="numeric" value={offset} disabled={off} onChange={(e) => setOffset(e.target.value)} /></label>
        <label>Owner <select value={owner} disabled={off} onChange={(e) => setOwner(e.target.value)}><option value="">No owner</option>{p.lanes.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></label>
        <button type="button" className="btn" disabled={off} onClick={submit}>Add task</button>
      </div>
      {bad && <p className="flag" role="alert">{bad}</p>}
    </details>
  );
}

/* ---------- one opportunity: rules beside evidence, then three separate judgments, then the decision ---------- */

const DATE_WORD = { confirmed: "Confirmed", tentative: "Tentative", superseded: "Superseded", conflicting: "Conflicting" } as const;
const KIND: Record<string, string> = { entity_type: "Entity type", geography: "Geography", population: "Who is served", match: "Match", other: "Other rule" };
const VERDICT = { met: ["Met", "v-met"], not_met: ["Not met", "v-not"], unknown: ["Unknown", "v-unknown"] } as const;

export function OppColumn({ v, set, reload, after }: { v: Opp; set: (d: Opp) => void; reload: () => Promise<void>; after: () => void }) {
  const { session, say, canEdit, readOnlyWhy, reload: reloadSession } = useApp();
  const cur = v.current, rv = v.review, id = v.id;
  const liveMode = v.analysis_mode === "live", live = session!.live, canRun = liveMode ? live.available : v.recorded_available;
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [bad, setBad] = useState("");
  const [choice, setChoice] = useState(v.pursuit?.decision ?? "undecided");
  const [fit, setFit] = useState(String(v.fit?.score ?? ""));
  const conflict = v.eligibility.state === "conflict";
  const tell = (m: string) => { setMsg(m); setBad(""); say(m); };
  // A refused or failed live run may mean the live state changed (cap reached, switched off): read it again so the reason on screen is current.
  const failed = (e: unknown) => { const m = (e as ApiError).message; setBad(m); setMsg(""); say(m); if ((e as ApiError).status === 409) void reload(); if (liveMode) void reloadSession(); };
  const confirm = async (conditionId: string, verdict: "met" | "not_met" | null) => {
    try { const r = await api<{ opportunity: Opp }>(`/api/conditions/${conditionId}/confirm`, "POST", { verdict }); set({ ...r.opportunity, analysis_mode: v.analysis_mode });
      tell(verdict ? `Confirmed as ${verdict === "met" ? "met" : "not met"} by ${session!.member.display_name}. Logged.` : "Confirmation removed. Logged."); after(); }
    catch (e) { failed(e); }
  };
  const toChecklist = async () => {
    try { const r = await api<{ added: number }>(`/api/pursuits/${id}/materials/from-review`, "POST");
      tell(r.added ? `${r.added} item${r.added === 1 ? "" : "s"} added to the checklist under "Gather required attachments". Logged.` : "Every verified item is already on the checklist."); after(); }
    catch (e) { failed(e); }
  };

  const finish = async (job: Job) => {
    while (job.status === "queued" || job.status === "running") { await sleep(400); job = (await api<{ job: Job }>(`/api/jobs/${job.id}`)).job; }
    if (job.status !== "reviewable") throw new ApiError(0, job.error ?? "failed", job.next_action ?? `The review was ${job.status}. Nothing was stored. You can run it again.`);
    const r = JSON.parse(job.result!) as { conditions: number; not_met: number; unknown: number; unverified: number };
    await reload();
    tell(`${job.mode === "recorded" ? "Recorded review" : "Live review"} finished: ${r.conditions} conditions, ${r.not_met} not met, ${r.unknown} unknown, ${r.unverified} with a passage that could not be verified.`);
  };
  const run = async () => {
    if (busy) return;
    setBusy(true); setBad(""); setMsg("Review running");
    try { await finish((await api<{ job: Job }>(`/api/opportunities/${id}/versions/${cur.version}/review`, "POST", { idempotency_key: newKey() })).job); }
    catch (e) { failed(e); } finally { setBusy(false); }
  };
  // A refresh in the middle of a run picks the job up again instead of starting another.
  const inflight = v.jobs.find((j) => j.status === "queued" || j.status === "running");
  useEffect(() => {
    if (!inflight || busy) return;
    setBusy(true); setMsg("Review running");
    finish(inflight).catch(failed).finally(() => setBusy(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inflight?.id]);

  const patch = async (body: object, done: string) => {
    try { const r = await api<{ opportunity: Opp }>(`/api/pursuits/${id}`, "PATCH", { version: v.pursuit!.version, ...body }); set({ ...r.opportunity, analysis_mode: v.analysis_mode }); tell(done); after(); }
    catch (e) { failed(e); }
  };
  const saveFit = () => {
    const n = Number(fit);
    if (fit === String(v.fit?.score ?? "")) return;
    if (fit === "" || !Number.isInteger(n) || n < 0 || n > 100) { setBad("Strategic fit is a whole number from 0 to 100."); setFit(String(v.fit?.score ?? "")); return; }
    void patch({ fit_score: n }, conflict ? `Strategic fit saved as ${n} of 100. It is still not applied: an eligibility rule is not met.` : `Strategic fit saved as ${n} of 100.`);
  };
  const decide = async (decision: string) => {
    try {
      const r = await api<{ id: string; opportunity: Opp }>(`/api/pursuits/${id}/decision`, "POST", { idempotency_key: newKey(), version: v.pursuit!.version, decision });
      set({ ...r.opportunity, analysis_mode: v.analysis_mode });
      tell(`Decision recorded: ${decision}. ${r.opportunity.match?.status === "pending_clarification" ? "The match basis stays pending clarification. " : ""}The record is kept unchanged in Records.`);
      after();
    } catch (e) { failed(e); }
  };
  const runLabel = liveMode ? "Run the live eligibility review" : "Run the recorded eligibility review";
  const options = conflict ? ["undecided", "pass"] : ["undecided", "pursue", "pass"];
  const last = v.decisions[0];

  return <>
    <p className="illus">{cur.funder_name}</p>
    <h3>{cur.title}</h3>
    <p className="small">{cur.award_text ? `${cur.award_text}. ` : ""}Deadline <span className={`dl-now ${cur.deadline_status}`}>{cur.deadline_date ? fmtDate(cur.deadline_date, true) : "not stated"}</span> <span className="status">{Word[cur.deadline_status]}</span>. <span className="quiet">{cur.deadline_note}</span></p>
    <p className="small quiet">Notice v{cur.version}{cur.amendment_label ? ` (${cur.amendment_label})` : ""}. <Link to={`/notices?id=${id}`}>Read the guidance</Link></p>

    {!rv ? (
      <div className="empty">
        <p><strong>No eligibility review yet.</strong> The review reads the full guidance against your organization profile and evidence records.</p>
        {liveMode ? <>
            <button type="button" className="btn" disabled={busy || !canEdit || !canRun} onClick={() => void run()}>{busy ? "Review running" : runLabel}</button>
            <p className="small why" data-live>{canRun ? `This sends the guidance, your profile and your evidence records to ${live.model} once. It is a paid call, metered against the product's spending cap.` : live.message}</p>
          </> : canRun ? <button type="button" className="btn" disabled={busy || !canEdit} onClick={() => void run()}>{busy ? "Review running" : runLabel}</button>
          : <p className="small why">No recorded example exists for this version, and live review is not available in the sample.</p>}
        {!canEdit && <p className="small why">{readOnlyWhy}</p>}
      </div>
    ) : <>
      {rv.recorded ? <p className="recorded">{session!.recorded_label}</p> : <p className="recorded" data-live-label>Live review · {rv.model} · prompt {rv.prompt_version}</p>}
      <p className="small quiet" data-caveat>"Verified" means the quoted sentence is in the guidance, word for word. It does not mean the sentence supports the verdict beside it: read each one.</p>
      {rv.deadline_check && !rv.stale && rv.deadline_check.state !== "none" && !rv.deadline_check.agrees && (
        <p className="flag" data-deadline-check>{rv.deadline_check.state === "one" ? `The guidance gives the application deadline as ${fmtDate(rv.deadline_check.date!, true)}; the notice lists ${cur.deadline_date ? fmtDate(cur.deadline_date, true) : "none"}. Confirm which is right.`
          : rv.deadline_check.state === "conflicting" ? "The guidance gives more than one application deadline. Confirm with the funder before planning to either."
          : "The guidance states an application deadline that could not be read as a date. Confirm it by hand."}</p>)}
      {rv.stale && (
        <div className="stale" data-stale>
          <p><strong>Stale.</strong> Reviewed against notice v{rv.version}. The notice is now v{cur.version}{cur.amendment_label ? ` (${cur.amendment_label})` : ""}. Pursue cannot be recorded until v{cur.version} is reviewed.</p>
          {(liveMode || canRun) && <button type="button" className="btn" disabled={busy || !canEdit || !canRun} onClick={() => void run()}>{busy ? "Review running" : `Review notice v${cur.version}`}</button>}
          {liveMode && !canRun && <p className="small why">{live.message}</p>}
        </div>
      )}
      {v.conditions.map((c) => (
        <div className="rule" key={c.id} data-kind={c.kind}>
          <strong>{KIND[c.kind]}</strong> <span className={`verdict ${VERDICT[c.verdict][1]}`}>{VERDICT[c.verdict][0]}</span>
          {!c.span && <span className="flag">Not verified: {c.span_status === "ambiguous" ? `this sentence ${c.span_note ?? "appears more than once"}` : "this sentence was not found in the guidance"}, so it is not counted{c.downgraded ? ` (the review proposed "${VERDICT[c.assessment][0]}")` : ""}.</span>}
          {c.span && c.downgraded && <span className="flag">Kept as unknown: nothing on file {c.assessment === "met" ? "shows" : "contradicts"} it (the review proposed "{VERDICT[c.assessment][0]}").</span>}
          <q>{c.quote}</q>
          <span className="quiet">Your evidence: {c.evidence ? `${c.evidence.title}. ${c.evidence.body}` : "none on file."}{c.profile_field ? ` Profile field: ${c.profile_field.replace(/_/g, " ")}.` : ""} {c.rationale}</span>
          {c.question && <span className="ask">Ask the funder: {c.question}</span>}
          {c.restricts.length > 0 && (
            <span className="restrict" data-restricts>
              <strong>This sentence limits or excludes</strong> ({c.restricts.join(", ")}). Read it against your own situation.{" "}
              {c.needs_confirmation ? <>The review read it as met; it is shown as Unknown until a person confirms.{" "}
                  <button type="button" className="btn" disabled={!canEdit} onClick={() => void confirm(c.id, "met")}>Confirm met</button>{" "}
                  <button type="button" className="btn" disabled={!canEdit} onClick={() => void confirm(c.id, "not_met")}>It excludes us</button></>
                : c.confirmed ? <>Confirmed as {c.confirmed.verdict === "met" ? "met" : "not met"} by {c.confirmed.by}, {fmtStamp(c.confirmed.at!)}. <button type="button" className="linkbtn" disabled={!canEdit} onClick={() => void confirm(c.id, null)}>Undo</button></> : null}
            </span>)}
        </div>))}
      {(rv.unknowns.length > 0 || rv.questions.length > 0) && (
        <details className="open-items">
          <summary>{rv.unknowns.length} unknown{rv.unknowns.length === 1 ? "" : "s"}, {rv.questions.length} question{rv.questions.length === 1 ? "" : "s"} for the funder</summary>
          <ul>{rv.unknowns.map((u) => <li key={u.topic}><strong>{u.topic}.</strong> {u.why}</li>)}</ul>
          <ol>{rv.questions.map((q) => <li key={q}>{q}</li>)}</ol>
        </details>)}
      <p className="small" data-match-read><strong>Match, as the guidance states it:</strong> {rv.match_read.basis === "not_stated" ? `not stated in the guidance${rv.match_read.claimed !== "ambiguous" ? ` (the review said "${rv.match_read.claimed.replace(/_/g, " ")}" without a sentence that could be verified)` : ""}. Unresolved.`
        : rv.match_read.basis === "none" ? <>no match required. <q>{rv.match_read.quote}</q></> : rv.match_read.basis === "ambiguous" ? <>{rv.match_read.percent_text}, basis not named. <q>{rv.match_read.quote}</q></> : <>{rv.match_read.percent_text} of {rv.match_read.basis === "grant_amount" ? "the grant amount" : "total project cost"}. <q>{rv.match_read.quote}</q></>}</p>
      {(rv.deadlines.length > 0 || rv.required_materials.length > 0) && (
        <details className="open-items" data-found>
          <summary>{rv.deadlines.length} date{rv.deadlines.length === 1 ? "" : "s"} and {rv.required_materials.length} required material{rv.required_materials.length === 1 ? "" : "s"} found in the guidance</summary>
          <ul>{rv.deadlines.map((d, n) => (
            <li key={n} data-date={d.date ?? "refused"}><strong>{d.label}:</strong> written as <q>{d.date_as_written}</q>{d.time_as_written ? <>, time as published <q>{d.time_as_written}</q></> : ""}.{" "}
              {d.date ? <>Stored as <span className={`tag ${d.status === "confirmed" ? "confirmed" : d.status === "tentative" ? "tentative" : "was"}`}>{fmtDate(d.date, true)} {DATE_WORD[d.status]}</span>
                  {d.status === "superseded" ? ". A later statement in the guidance replaces this date. It is not the current deadline." : d.status === "conflicting" ? <span className="flag">The guidance gives more than one application deadline. Confirm with the funder.</span>
                    : d.kind === "date_only" ? ", date only." : d.time_as_written ? ". The time is kept as text and is not part of the date." : ", estimated."}</>
                : d.candidates.length ? <span className="flag">Needs confirmation: {d.candidates.map((x) => fmtDate(x, true)).join(" or ")}. No date stored.</span>
                : <span className="flag">No date stored: {d.refused}.</span>}</li>))}</ul>
          <ul>{rv.required_materials.map((r, n) => <li key={n} data-on-file={r.on_file}>{r.item}{!r.verified ? <span className="flag">Not verified: {r.note}.</span> : r.on_file ? <span className="quiet"> On file: {r.evidence_title ?? r.evidence_id}.</span> : <span className="quiet"> Not on file.</span>}</li>)}</ul>
          {v.pursuit && rv.required_materials.some((r) => r.verified) && (
            <button type="button" className="btn" disabled={!canEdit} onClick={() => void toChecklist()}>Add the verified materials to the checklist</button>)}
        </details>)}
    </>}

    {v.pursuit && <>
      <dl className="three">
        <dt>Eligibility</dt>
        <dd data-eligibility>{conflict ? <span className="flag">Not eligible: {v.conditions.filter((c) => c.verdict === "not_met").map((c) => KIND[c.kind]!.toLowerCase()).join(", ")} rule not met.</span>
          : v.eligibility.state === "not_reviewed" ? "Not reviewed." : v.eligibility.state === "clear" ? "Every rule met." : `No rule failed. ${v.eligibility.unknown} unknown still open.`}</dd>
        <dt><label htmlFor={`fit-${id}`}>Strategic fit</label></dt>
        <dd data-fit>
          <input id={`fit-${id}`} className="num" type="number" min={0} max={100} step={1} inputMode="numeric" value={fit} disabled={!canEdit} onChange={(e) => setFit(e.target.value)} onBlur={saveFit}
            onKeyDown={(e) => { if (e.key === "Enter") saveFit(); }} /> of 100.{" "}
          {conflict ? <><s>{v.fit!.score} of 100</s> is not applied. A fit score cannot override an eligibility rule.</> : <span className="quiet">{v.fit!.note}</span>}
        </dd>
        <dt><label htmlFor={`ready-${id}`}>Staff readiness</label></dt>
        <dd>
          <select id={`ready-${id}`} value={v.readiness!.level ?? ""} disabled={!canEdit} onChange={(e) => void patch({ readiness: e.target.value || null }, "Staff readiness saved.")}>
            <option value="">Not assessed</option><option value="ready">Ready</option><option value="stretched">Stretched</option><option value="not_ready">Not ready</option>
          </select> <span className="quiet">{v.readiness!.note}</span>
        </dd>
      </dl>
      <fieldset className="decide">
        <legend>Decision</legend>
        {options.map((o) => (
          <label key={o}><input type="radio" name={`dec-${id}`} value={o} checked={choice === o} disabled={!canEdit || (o === "pursue" && !!v.pursue_blocked)} onChange={() => setChoice(o as typeof choice)} /> {o[0]!.toUpperCase() + o.slice(1)}</label>))}
        <button type="button" className="btn" disabled={!canEdit || (choice === "pursue" && !!v.pursue_blocked)} onClick={() => void decide(choice)}>Record decision</button>
        {conflict ? <p className="small why">Pursue is not offered: an eligibility rule is not met.</p>
          : v.pursue_blocked ? <p className="small why">Pursue is not available yet. {v.pursue_blocked.message}</p> : null}
        {!canEdit && <p className="small why">{readOnlyWhy}</p>}
        {last && <p className="small" data-last>Last recorded: <strong>{last.decision}</strong> by {last.decided_by}, {fmtStamp(last.decided_at)}, on notice v{last.opp_version}. <Link to="/records">Open the record</Link></p>}
      </fieldset>
    </>}
    <p className="small opp-msg" role="status">{msg}</p>
    {bad && <div role="alert"><p className="flag">{bad}</p>{!rv && canRun && <button type="button" className="btn" onClick={() => void run()}>Try again</button>}</div>}
  </>;
}

/* ---------- match: arithmetic by code, from inputs a reviewer confirmed ---------- */

const BASIS = { total_project_cost: "total project cost", grant_amount: "the grant amount" } as const;
const LINE = { counted: "Counted", pending: "Awaiting confirmation", excluded: "Excluded" } as const;

function MatchPanel({ v, set, after }: { v: Opp; set: (d: Opp) => void; after: () => void }) {
  const { say, canEdit, readOnlyWhy } = useApp();
  const m = v.match!, pu = v.pursuit!, rv = v.review, read = rv?.match_read;
  // What the current review read in the guidance, offered as a starting point. Only the reviewer's Save confirms it.
  const suggested = rv && !rv.stale && read?.verified && (read.basis === "total_project_cost" || read.basis === "grant_amount") ? read.basis : null;
  const [grant, setGrant] = useState(String(pu.grant_requested_cents / 100));
  const [percent, setPercent] = useState(String(pu.match_percent_bp / 100));
  const [basis, setBasis] = useState<string>(pu.match_basis !== "unconfirmed" ? pu.match_basis : suggested ?? "unconfirmed");
  const [note, setNote] = useState(pu.match_basis_note ?? (suggested ? `Guidance v${rv!.version}, section ${read!.section_no}` : ""));
  const [msg, setMsg] = useState("");
  const [bad, setBad] = useState("");
  // Saves run one after another, each with the version the previous response returned, so tabbing quickly between the two fields cannot collide with itself.
  const ver = useRef(pu.version), queue = useRef(Promise.resolve()), sent = useRef({ g: pu.grant_requested_cents, bp: pu.match_percent_bp });
  useEffect(() => { ver.current = pu.version; }, [pu.version]);
  const patch = (body: object, done: string) => (queue.current = queue.current.then(async () => {
    try {
      const r = await api<{ opportunity: Opp }>(`/api/pursuits/${v.id}`, "PATCH", { version: ver.current, ...body });
      ver.current = r.opportunity.pursuit!.version;
      set({ ...r.opportunity, analysis_mode: v.analysis_mode }); setMsg(done); setBad(""); say(done); after();
    } catch (e) { setBad((e as ApiError).message); say((e as ApiError).message); }
  }));
  const saveInputs = () => {
    const g = Math.round(Number(grant) * 100), bp = Math.round(Number(percent) * 100);
    if (g === sent.current.g && bp === sent.current.bp) return;
    if (grant === "" || percent === "" || !(g >= 0) || !(bp >= 0 && bp <= 50_000)) { setBad("Enter a grant of 0 or more and a match from 0 to 500%."); return; }
    sent.current = { g, bp };
    void patch({ grant_requested_cents: g, match_percent_bp: bp }, "Match inputs saved and recalculated.");
  };
  const saveBasis = () => {
    const confirming = basis === "total_project_cost" || basis === "grant_amount";
    if (confirming && note.trim().length < 3) { setBad("Say where the funder's answer came from before confirming the basis."); return; }
    void patch(confirming ? { match_basis: basis, match_basis_note: note.trim() } : { match_basis: basis },
      confirming ? `Basis confirmed: ${pct(pu.match_percent_bp)} of ${BASIS[basis]}.` : "Basis set back to not confirmed. Both readings are shown.");
  };
  const lineCall = async (path: string, method: string, body: object | undefined, done: string) => {
    try { const r = await api<{ opportunity: Opp }>(path, method, body); set({ ...r.opportunity, analysis_mode: v.analysis_mode }); setMsg(done); setBad(""); say(done); }
    catch (e) { setBad((e as ApiError).message); say((e as ApiError).message); }
  };
  const patchLine = (id: string, version: number, body: object, done: string) => lineCall(`/api/match-lines/${id}`, "PATCH", { version, ...body }, done);
  const pending = m.status === "pending_clarification";
  return (
    <form className="match" onSubmit={(e) => e.preventDefault()} data-match={m.status}>
      <h2>{pending ? "Match, both readings" : "Match"}</h2>
      {read?.quote && read.verified && <p className="small">Guidance v{rv!.version} says <q>{read.quote}</q>{rv!.stale ? `. That review is stale: the notice is now v${v.current.version}.` : read.basis === "ambiguous" ? " and does not name the basis." : "."}</p>}
      {read && !read.verified && <p className="small">The match rule is not stated in the guidance in a sentence that could be verified. Unresolved.</p>}
      {!m.total_reading_possible && m.status !== "no_match_required" && <p className="small">At {pct(m.percent_bp)} the match cannot be a share of total project cost, so only the grant-amount reading exists.</p>}
      <p className="small"><strong data-match-status>{pending ? "Pending clarification" : m.status === "determined" ? `Basis confirmed: ${BASIS[m.basis as keyof typeof BASIS]}` : "No match required"}</strong>{pending ? " from the funder. Neither figure is final." : pu.match_basis_note ? `. Source: ${pu.match_basis_note}.` : "."}</p>
      <label htmlFor="mG">Grant requested (USD)</label>
      <input id="mG" type="number" min={0} step={1000} inputMode="numeric" value={grant} disabled={!canEdit} onChange={(e) => setGrant(e.target.value)} onBlur={saveInputs} onKeyDown={(e) => { if (e.key === "Enter") saveInputs(); }} />
      <label htmlFor="mP">Match required (%)</label>
      <input id="mP" type="number" min={0} max={500} step={1} inputMode="numeric" value={percent} disabled={!canEdit} onChange={(e) => setPercent(e.target.value)} onBlur={saveInputs} onKeyDown={(e) => { if (e.key === "Enter") saveInputs(); }} />
      <p className="small quiet">Whole cents, calculated by code from the two figures above. Assumes no other funding sources.</p>
      <div aria-live="polite">
        {m.readings.map((r, n) => (
          <div className={`reading ${pending ? "tentative" : "confirmed"}`} key={r.basis} data-reading={r.basis}>
            <h3>{pending ? `Reading ${"AB"[n]}: ` : ""}{pct(m.percent_bp)} of {BASIS[r.basis]}</h3>
            <dl>
              <dt>Total project cost</dt><dd>{usd(r.total_cents)}</dd>
              <dt>Match you must raise</dt><dd>{usd(r.match_cents)}</dd>
              <dt>Still to find after counted lines</dt><dd>{usd(r.shortfall_cents)}</dd>
            </dl>
          </div>))}
        {pending && <p className="small"><span className="status">Tentative</span>: the readings differ by {usd(m.difference_cents)}.</p>}
      </div>

      <label htmlFor="mB">Basis the funder confirmed</label>
      <select id="mB" value={basis} disabled={!canEdit} onChange={(e) => setBasis(e.target.value)}>
        <option value="unconfirmed">Not confirmed, show both readings</option>
        <option value="total_project_cost">Percent of total project cost</option>
        <option value="grant_amount">Percent of the grant amount</option>
      </select>
      <label htmlFor="mN">Where the answer came from</label>
      <input id="mN" type="text" maxLength={200} value={note} disabled={!canEdit || basis === "unconfirmed"} onChange={(e) => setNote(e.target.value)} />
      <button type="button" className="btn" disabled={!canEdit || basis === pu.match_basis} onClick={saveBasis}>Save basis</button>
      {basis === pu.match_basis && canEdit && <p className="small why">{pending ? "Choose a basis only when the funder has answered in writing." : "This basis is saved."}</p>}
      {!canEdit && <p className="small why">{readOnlyWhy}</p>}
      <p className="small" role="status">{msg}</p>
      {bad && <p className="flag" role="alert">{bad}</p>}

      <h3 className="lines-h">Match sources, checked against 2 CFR 200.306(b)</h3>
      <ul className="lines">
        {m.lines.map((l) => (
          <li key={l.id} data-line={l.state} data-line-id={l.id}>
            <span className="line-top"><span>{l.label}</span><b>{usd(l.amount_cents)}</b></span>
            <span className={`verdict ${l.state === "counted" ? "v-met" : l.state === "excluded" ? "v-not" : "v-unknown"}`}>{LINE[l.state]}</span>{" "}
            <span className="quiet">{l.reasons.join(". ")}{l.reasons.length ? ". " : ""}{(l as LineRow).note}</span>
            <LineEditor key={(l as LineRow).version} l={l as LineRow} off={!canEdit} save={(body, done) => void patchLine(l.id, (l as LineRow).version, body, done)} remove={() => void lineCall(`/api/match-lines/${l.id}?version=${(l as LineRow).version}`, "DELETE", undefined, `${l.label}: deleted. Logged.`)} />
          </li>))}
      </ul>
      <p className="small">Counted {usd(m.counted_cents)}. Awaiting confirmation {usd(m.pending_cents)}. Excluded {usd(m.excluded_cents)}.</p>
      <AddLine off={!canEdit} add={(body, done) => void lineCall(`/api/pursuits/${v.id}/match-lines`, "POST", body, "Match source added. It is not counted until its three checks are confirmed.").then(done)} />
    </form>
  );
}

type LineRow = NonNullable<Opp["match"]>["lines"][number] & { version: number; note: string | null };
const TRI = [["", "Not confirmed yet"], ["yes", "Yes"], ["no", "No"]] as const;
const toTri = (v: boolean | null) => (v == null ? "" : v ? "yes" : "no"), fromTri = (s: string) => (s === "" ? null : s === "yes");
const CHECKS = [["verifiable", "Verifiable from our records"], ["not_other_federal", "Not counted on another federal award"], ["non_federal_source", "Not paid from federal funds"]] as const;

function AddLine({ off, add }: { off: boolean; add: (body: object, done: () => void) => void }) {
  const [label, setLabel] = useState(""), [amount, setAmount] = useState(""), [kind, setKind] = useState("cash");
  const [bad, setBad] = useState("");
  const submit = () => {
    const cents = Math.round(Number(amount) * 100);
    if (label.trim().length < 2 || amount === "" || !(cents >= 0)) return setBad("Name the source and enter an amount of 0 or more.");
    setBad("");
    add({ label: label.trim(), amount_cents: cents, source_kind: kind }, () => { setLabel(""); setAmount(""); });
  };
  return (
    <details className="adder" data-add="line">
      <summary>Add a match source</summary>
      <label htmlFor="nl-label">Source</label><input id="nl-label" type="text" maxLength={200} value={label} disabled={off} onChange={(e) => setLabel(e.target.value)} />
      <label htmlFor="nl-amount">Amount (USD)</label><input id="nl-amount" type="number" min={0} step={100} inputMode="numeric" value={amount} disabled={off} onChange={(e) => setAmount(e.target.value)} />
      <label htmlFor="nl-kind">Kind</label><select id="nl-kind" value={kind} disabled={off} onChange={(e) => setKind(e.target.value)}><option value="cash">Cash</option><option value="in_kind">In-kind</option></select>
      {bad && <p className="flag" role="alert">{bad}</p>}
      <button type="button" className="btn" disabled={off} onClick={submit}>Add source</button>
    </details>
  );
}

function LineEditor({ l, off, save, remove }: { l: LineRow; off: boolean; save: (body: object, done: string) => void; remove: () => void }) {
  const [amount, setAmount] = useState(String(l.amount_cents / 100));
  const [checks, setChecks] = useState({ verifiable: toTri(l.verifiable), not_other_federal: toTri(l.not_other_federal), non_federal_source: toTri(l.non_federal_source) });
  const [bad, setBad] = useState("");
  const submit = () => {
    const cents = Math.round(Number(amount) * 100);
    if (amount === "" || !(cents >= 0)) return setBad("Enter an amount of 0 or more.");
    setBad("");
    save({ amount_cents: cents, verifiable: fromTri(checks.verifiable), not_other_federal: fromTri(checks.not_other_federal), non_federal_source: fromTri(checks.non_federal_source) }, `${l.label}: saved and recounted.`);
  };
  return (
    <details className="line-edit">
      <summary>Edit amount and checks<span className="sr"> for {l.label}</span></summary>
      <label htmlFor={`amt-${l.id}`}>Amount (USD)</label>
      <input id={`amt-${l.id}`} type="number" min={0} step={100} inputMode="numeric" value={amount} disabled={off} onChange={(e) => setAmount(e.target.value)} />
      {CHECKS.map(([k, label]) => (
        <span key={k}>
          <label htmlFor={`${k}-${l.id}`}>{label}</label>
          <select id={`${k}-${l.id}`} value={checks[k]} disabled={off} onChange={(e) => setChecks({ ...checks, [k]: e.target.value })}>{TRI.map(([val, t]) => <option key={val} value={val}>{t}</option>)}</select>
        </span>))}
      {bad && <p className="flag" role="alert">{bad}</p>}
      <button type="button" className="btn" disabled={off} onClick={submit}>Save line</button>
      <ConfirmDelete what="line" off={off} onDelete={remove} />
    </details>
  );
}

/* ---------- export: an immutable snapshot, downloadable as ICS and CSV, printable ---------- */

export function Exports({ externalId }: { externalId: string }) {
  const { say, canEdit, readOnlyWhy } = useApp();
  const list = useApi<{ exports: ExportRow[] }>("/api/exports");
  const [busy, setBusy] = useState(false);
  const [bad, setBad] = useState("");
  const create = async () => {
    setBusy(true); setBad("");
    try {
      await api("/api/exports", "POST", { idempotency_key: newKey(), external_id: externalId });
      await list.reload();
      say("Export created from the plan as it stands now. Later changes will not alter it.");
    } catch (e) { setBad((e as ApiError).message); say((e as ApiError).message); } finally { setBusy(false); }
  };
  return (
    <div className="exports">
      <p className="small">A snapshot of the checklist and the calendar as they stand now. All-day events only: no times are added to date-only deadlines.</p>
      <p><button type="button" className="btn" disabled={busy || !canEdit} onClick={() => void create()}>{busy ? "Creating the export" : "Create export"}</button></p>
      {!canEdit && <p className="small why">{readOnlyWhy}</p>}
      {bad && <p className="flag" role="alert">{bad}</p>}
      {list.error ? <div role="alert"><p>{list.error.message}</p><button type="button" className="btn" onClick={() => void list.reload()}>Try again</button></div>
        : !list.data ? <p className="loading" aria-busy="true">Loading exports</p>
        : !list.data.exports.length ? <p className="small quiet">No exports yet.</p>
        : <ul className="export-list">{list.data.exports.map((e) => (
          <li key={e.id} data-export={e.id}>
            <span>{fmtStamp(e.created_at)} by {e.created_by}. Deadline <span className={`dl-now ${e.deadline.status}`}>{fmtDate(e.deadline.date, true)}</span> <span className="status">{Word[e.deadline.status]}</span>. {e.summary.materials} materials, {e.summary.without_owner} without an owner, {e.summary.events} all-day events.</span>
            <span className="export-links">
              <a href={`/api/exports/${e.id}/ics`} download>Download calendar (.ics)</a>
              <a href={`/api/exports/${e.id}/csv`} download>Download checklist (.csv)</a>
              <Link to={`/checklist/print/${e.id}`}>Open printable checklist</Link>
            </span>
          </li>))}</ul>}
    </div>
  );
}
