// A self-guided walkthrough of the signature decision: move one funder deadline and see what it does to two people's weeks,
// then read one match rule both ways. Runs entirely in the browser on the fictional sample: no session, no request, no model call.
import { useState } from "react";
import fixture from "../fixtures/synthetic-case.json";
import { addDays, buildPlan, matchReview, planSentence, type Lane } from "../worker/rules";
import { fmtDate, pct, usd } from "./api";
import { Link } from "./main";
import { Agenda } from "./Planner";

const notice = fixture.opportunities.find((o) => o.external_id === fixture.ids.riverbend && o.version === 2)!;
const lanes: Lane[] = fixture.members.filter((m) => m.weekly_hours != null).map((m) => ({ id: m.id, name: m.display_name, title: m.title, weekly_hours: m.weekly_hours!, hours_exceptions: m.hours_exceptions as Record<string, number> }));
const tasks = fixture.tasks.filter((t) => t.external_id === notice.external_id);
const TODAY = fixture.workspace.today_date, PUBLISHED = notice.deadline_date, MIN = addDays(TODAY, 1), MAX = "2027-02-12";
const BASIS = { total_project_cost: "total project cost", grant_amount: "the grant amount" } as const;

export function Walkthrough() {
  const [deadline, setDeadline] = useState(PUBLISHED);
  const [basis, setBasis] = useState<"unconfirmed" | "total_project_cost" | "grant_amount">("unconfirmed");
  const plan = buildPlan({ deadline, confirmed: deadline === PUBLISHED, baseline: PUBLISHED, today: TODAY, tasks, lanes });
  const c = plan.counts, st = plan.confirmed ? "confirmed" : "tentative";
  const m = matchReview({ grant_cents: 8_000_000, percent_bp: notice.match_percent_bp, basis, lines: [] });
  const move = (n: number) => setDeadline((d) => { const x = addDays(d, n); return x < MIN ? MIN : x > MAX ? MAX : x; });
  return (
    <div className="wrap page walk">
      <p className="illus">Walkthrough on fictional sample data. Nothing is saved and nothing is sent anywhere.</p>
      <h1 tabIndex={-1}>What moves when the funder moves the deadline</h1>
      <p>Lanternworks, a two-person youth arts team, is weighing an $80,000 grant from the Riverbend Community Foundation. The plan below is {c.total} dated steps worked back from the deadline. Sample today is {fmtDate(TODAY, true)}.</p>

      <section aria-labelledby="w1">
        <h2 id="w1">1. Move the deadline</h2>
        <fieldset className="dl walk-dl">
          <legend>Funder deadline: <span className={`dl-now ${st}`}>{fmtDate(deadline, true)}</span> <span className="status">{plan.confirmed ? "Confirmed" : "Tentative"}</span><span className="quiet small">, date only</span></legend>
          <div className="dl-row">
            {([[-7, "7 days earlier"], [-1, "1 day earlier"], [1, "1 day later"], [7, "7 days later"]] as const).map(([n, label]) => <button type="button" className="btn" key={n} onClick={() => move(n)}>{label}</button>)}
            <button type="button" className="btn" onClick={() => setDeadline(PUBLISHED)}>Back to published date</button>
          </div>
          <p className="sum">
            <span><b>{c.moved}</b>moved</span><span><b>{c.fixed}</b>fixed, stayed</span>
            <span className={c.past ? "bad" : undefined}><b>{c.past}</b>in the past</span><span className={c.over ? "bad" : undefined}><b>{c.over}</b>over capacity</span>
            {c.after > 0 && <span className="bad"><b>{c.after}</b>after deadline</span>}
          </p>
          <p className="small" role="status" aria-live="polite" data-sentence>{planSentence(plan)}</p>
        </fieldset>
        <p className="small quiet">Every task is stored as a number of days before the deadline, so one change moves them all. Four dates are fixed (a board meeting, an install, a webinar, payroll) and stay put. A date you moved yourself is Tentative, with a dashed border, until the funder confirms it.</p>
        <div className="agenda walk-agenda" role="region" aria-label="Agenda for the current deadline" tabIndex={0}><Agenda plan={plan} lanes={lanes} /></div>
      </section>

      <section aria-labelledby="w2">
        <h2 id="w2">2. Read the match rule both ways</h2>
        <p>The guidance says <q>A 20% match is required.</q> It does not say 20% of what. Code works out both readings in whole cents; nobody guesses.</p>
        <fieldset className="decide">
          <legend>What has the funder told you?</legend>
          {([["unconfirmed", "Nothing yet"], ["total_project_cost", "20% of total project cost"], ["grant_amount", "20% of the grant amount"]] as const).map(([v, label]) => (
            <label key={v}><input type="radio" name="basis" value={v} checked={basis === v} onChange={() => setBasis(v)} /> {label}</label>))}
        </fieldset>
        <div className="walk-readings" aria-live="polite">
          {m.readings.map((r, n) => (
            <div className={`reading ${m.status === "determined" ? "confirmed" : "tentative"}`} key={r.basis} data-reading={r.basis}>
              <h3>{m.status === "determined" ? "" : `Reading ${"AB"[n]}: `}{pct(m.percent_bp)} of {BASIS[r.basis]}</h3>
              <dl><dt>Total project cost</dt><dd>{usd(r.total_cents)}</dd><dt>Match you must raise</dt><dd>{usd(r.match_cents)}</dd></dl>
            </div>))}
        </div>
        <p className="small" data-match><strong>{m.status === "determined" ? "Basis confirmed." : "Pending clarification."}</strong> {m.status === "determined" ? "One figure, because a person confirmed the basis." : `The readings differ by ${usd(m.difference_cents)}. Both stay on screen until the funder answers.`}</p>
      </section>

      <section aria-labelledby="w3">
        <h2 id="w3">3. Try the whole decision</h2>
        <p>The sample season adds the eligibility review beside your evidence, a second opportunity that fails a geography rule, owners for each task, and the checklist and calendar exports.</p>
        <p><Link className="go" to="/season">Open the sample season</Link></p>
      </section>
    </div>
  );
}
