// The funding-season planner: week columns with person lanes on wide screens, a chronological agenda on a phone.
// One renderer serves the static landing sample and the live workspace. Status is always a border style AND a word.
import type { CSSProperties } from "react";
import { addDays, dayDiff, fmtDate } from "./api";
import { laneCapacity, loadOf, type Lane, type Plan, type PlanItem } from "../worker/rules";

const Word = { confirmed: "Confirmed", tentative: "Tentative" } as const;
export type Live = { dir: number; ghostLane: string | null; setGhostLane: (k: string | null) => void; peek: string | null; setPeek: (id: string | null) => void; onOpen: (id: string) => void };
const UNOWNED = "none";

export const movedWords = (i: PlanItem) => { const n = dayDiff(i.date, i.was!); return `Moved ${Math.abs(n)} day${Math.abs(n) === 1 ? "" : "s"} ${n < 0 ? "earlier" : "later"}`; };

function Chip({ i, live, agenda, rank, owner }: { i: PlanItem; live?: Live; agenda?: boolean; rank?: number; owner?: string }) {
  const moved = i.was !== null;
  const cls = `chip ${i.status}${live && moved && live.dir ? " arrive" : ""}`;
  const style = { [live ? "--from" : "--i"]: live ? `${live.dir > 0 ? "-" : ""}28px` : rank ?? 0 } as CSSProperties;
  const body = <>
    <span className="chip-date">{fmtDate(i.date)}{moved && !agenda && <s> was {fmtDate(i.was!)}</s>}</span>
    <span>
      <span className="chip-title">{i.title}</span>
      {/* Agenda: the old position is spelled out, not only struck through. */}
      {moved && agenda && <span className="moved">{movedWords(i)}, from {fmtDate(i.was!)}</span>}
      <span className="chip-meta">{agenda && <>{owner ?? "Unassigned"} · </>}<span className="status">{Word[i.status]}</span> <span className="hrs"><span className="dot">· </span>{i.hours} h{i.fixed ? ", fixed date" : ""}</span></span>
      {(live || agenda ? i.flags : i.flags.filter((f) => f === "No owner")).map((f) => <span className="flag" key={f}>{f}</span>)}
    </span>
  </>;
  if (!live) return <div className={cls} style={style}>{body}</div>;
  // Keyed by the deadline so a move remounts the chip and the slide runs once from its old side.
  return <button type="button" className={cls} style={style} data-id={i.id} onClick={() => live.onOpen(i.id)}
    onMouseEnter={() => live.setPeek(i.id)} onMouseLeave={() => live.setPeek(null)} onFocus={() => live.setPeek(i.id)} onBlur={() => live.setPeek(null)}>{body}</button>;
}

export function CalendarGrid({ plan, lanes, weekNotes, funder, live }: { plan: Plan; lanes: Lane[]; weekNotes: Record<string, string>; funder: string; live?: Live }) {
  const n = plan.weeks.length, st = plan.confirmed ? "confirmed" : "tentative", moved = plan.deadline !== plan.baseline;
  const at = (d: string) => Math.min(100, Math.max(0, ((dayDiff(d, plan.view_start) + 1) / (n * 7)) * 100));
  const side = (p: number): CSSProperties => (p > 30 ? { right: `${100 - p}%` } : { left: `${p}%` });
  const p = at(plan.deadline), dlWeek = dayDiff(plan.deadline, plan.view_start) >= 0 ? Math.floor(dayDiff(plan.deadline, plan.view_start) / 7) : -1;
  const todayWeek = Math.floor(dayDiff(plan.today, plan.view_start) / 7);
  const rows: { key: string; id: string | null; name: string; title: string; lane?: Lane }[] = [...lanes.map((l) => ({ key: l.id, id: l.id, name: l.name, title: l.title, lane: l })),
    { key: UNOWNED, id: null, name: "No owner yet", title: "Assign before work starts" }];
  const ranks = new Map([...plan.items].reverse().map((i, r) => [i.id, r]));
  return (
    <table className="cal">
      <caption className="sr">Ten weeks from {fmtDate(plan.view_start, true)}. One row per person, one column per week. Funder deadline {fmtDate(plan.deadline, true)}, {Word[st]}.</caption>
      <thead><tr>
        <th scope="col"><span className="sr">Person</span></th>
        {plan.weeks.map((w) => (
          <th scope="col" key={w.start} className={w.index === dlWeek ? "dlw" : undefined}>
            <span className="quiet">Week of</span><b>{fmtDate(w.start).slice(4)}</b>
            {w.index === todayWeek && <span className="today">Today {fmtDate(plan.today)}</span>}
            {weekNotes[w.start] && <span className="note">{weekNotes[w.start]}</span>}
          </th>))}
      </tr></thead>
      <tbody>
        <tr>
          <th scope="row"><b>Funding window</b>{funder}</th>
          <td colSpan={n}><div className="win">
            <span className="win-open">Open for applications</span>
            <span className="win-bar" style={{ width: `${p}%` }} />
            <span key={plan.deadline} className={`win-dl ${st}${live && moved && live.dir ? " arrive" : ""}`} style={{ ...side(p), "--from": `${live && live.dir > 0 ? "-" : ""}28px` } as CSSProperties}>Deadline {fmtDate(plan.deadline, true)} · {Word[st]}</span>
            {moved && <span className="win-ghost" style={side(at(plan.baseline))}>Was {fmtDate(plan.baseline)}</span>}
          </div></td>
        </tr>
        {rows.map((r) => {
          const mine = plan.items.filter((i) => i.owner_id === r.id);
          const showAll = live?.ghostLane === r.key;
          return (
            <tr key={r.key}>
              <th scope="row">
                <b>{r.name}</b>{r.title}
                {live && moved && mine.some((i) => i.was !== null) && (
                  <button type="button" className="lane-btn" aria-pressed={showAll} onClick={() => live.setGhostLane(showAll ? null : r.key)}>Old positions</button>)}
              </th>
              {plan.weeks.map((w) => {
                const ld = r.lane ? loadOf(plan, r.lane.id, w.start) : 0, cap = r.lane ? laneCapacity(r.lane, w.start) : 0, over = !!r.lane && ld > cap;
                // Ghosts: only for the lane the reader asked about, or the one task under the pointer or focus. Never the whole table at once.
                const ghosts = live ? mine.filter((i) => i.was !== null && i.was_week === w.index && i.week !== w.index && (showAll || live.peek === i.id)) : [];
                return (
                  <td key={w.start} className={`${w.index === dlWeek ? "dlw " : ""}${over ? "over" : ""}`}>
                    <span className="cap">{r.lane ? `${ld} of ${cap} h${over ? ", over capacity" : ""}` : ""}</span>
                    {mine.filter((i) => i.week === w.index).map((i) => <Chip key={`${i.id}-${plan.deadline}`} i={i} live={live} rank={ranks.get(i.id)} />)}
                    {ghosts.map((i) => <div className="ghost" aria-hidden="true" key={i.id}>Was here: {i.title}</div>)}
                  </td>);
              })}
            </tr>);
        })}
      </tbody>
    </table>
  );
}

export function Outside({ plan, live }: { plan: Plan; live: Live }) {
  const out = plan.items.filter((i) => i.week < 0 || i.week >= plan.weeks.length);
  if (!out.length) return null;
  return <div className="outside"><p className="small"><strong>{out.length} outside these ten weeks</strong></p><ul>{out.map((i) => <li key={i.id}><Chip i={i} live={live} /></li>)}</ul></div>;
}

export function Agenda({ plan, lanes, live, limit }: { plan: Plan; lanes: Lane[]; live?: Live; limit?: number }) {
  const names = new Map(lanes.map((l) => [l.id, l.name])), st = plan.confirmed ? "confirmed" : "tentative";
  type Row = { d: string; k: number; key: string; el: React.ReactNode };
  let rows: Row[] = plan.items.map((i) => ({ d: i.date, k: 1, key: i.id, el: <Chip i={i} live={live} agenda owner={i.owner_id ? names.get(i.owner_id) : undefined} /> }));
  rows.push({ d: plan.deadline, k: 0, key: "deadline", el: <div className={`ag-dl ${st}`}>{fmtDate(plan.deadline, true)}: funder deadline<span>{Word[st]}. Date only, no time published.</span></div> });
  if (plan.deadline !== plan.baseline) rows.push({ d: plan.baseline, k: 0, key: "was", el: <div className="ag-ghost">The deadline was here: {fmtDate(plan.baseline, true)}</div> });
  rows.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : a.k - b.k));
  if (limit) rows = rows.filter((r) => r.d >= plan.today).slice(0, limit);
  const groups = new Map<string, Row[]>();
  for (const r of rows) { const w = addDays(plan.view_start, Math.floor(dayDiff(r.d, plan.view_start) / 7) * 7); groups.set(w, [...(groups.get(w) ?? []), r]); }
  return <>{[...groups].map(([w, rs]) => (
    <section key={w} aria-label={`Week of ${fmtDate(w).slice(4)}`}>
      <h3>Week of {fmtDate(w).slice(4)}</h3>
      <ol>{rs.map((r) => <li key={`${r.key}-${plan.deadline}`}>{r.el}</li>)}</ol>
    </section>))}</>;
}
