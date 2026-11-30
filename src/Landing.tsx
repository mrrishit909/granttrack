// Overview: one funding notice sitting on the ten-week calendar it produces. Static, computed in the browser from the
// same fixture and the same rules the Worker uses. Nothing is created and no request is made until the visitor opens the sample.
import fixture from "../fixtures/synthetic-case.json";
import { buildPlan, type Lane } from "../worker/rules";
import { fmtDate, pct } from "./api";
import { Link } from "./main";
import { Agenda, CalendarGrid } from "./Planner";

const notice = fixture.opportunities.find((o) => o.external_id === fixture.ids.riverbend && o.version === 2)!;
const funder = fixture.funders.find((f) => f.id === notice.funder_id)!;
const lanes: Lane[] = fixture.members.filter((m) => m.weekly_hours != null).map((m) => ({ id: m.id, name: m.display_name, title: m.title, weekly_hours: m.weekly_hours!, hours_exceptions: m.hours_exceptions as Record<string, number> }));
const plan = buildPlan({ deadline: notice.deadline_date, confirmed: notice.deadline_status === "confirmed", baseline: notice.deadline_date, today: fixture.workspace.today_date,
  tasks: fixture.tasks.filter((t) => t.external_id === notice.external_id), lanes });

export function Landing() {
  return (
    <section className="wrap" aria-labelledby="l-h">
      <div className="lead">
        <figure className="notice" aria-label="Sample funding notice">
          <p className="illus">Funding notice (fictional sample)</p>
          <p className="notice-title">{notice.title}</p>
          <dl>
            <dt>Funder</dt><dd>{funder.name}</dd>
            <dt>Grant</dt><dd>{notice.award_text}</dd>
            <dt>Closes</dt><dd><span className="dl-tag confirmed">{fmtDate(notice.deadline_date, true)}</span> <span className="status">Confirmed</span>, date only</dd>
            <dt>Match</dt><dd>{pct(notice.match_percent_bp)}, basis not stated</dd>
          </dl>
        </figure>
        <div className="say">
          <h1 id="l-h" tabIndex={-1}>One funding window, set into the ten weeks your two people actually have.</h1>
          <p>Below is the Riverbend deadline worked back through {fixture.workspace.name}'s season: who carries what, which weeks are full, and what still has no owner.</p>
          <Link className="go" to="/season">Move the deadline and see what shifts</Link>
          <p className="small"><Link to="/walkthrough">Or take the two-minute walkthrough, no sample to start</Link></p>
        </div>
      </div>
      <div className="land-cal cal-wrap compact" role="region" aria-label="Sample ten-week calendar" tabIndex={0}>
        <CalendarGrid plan={plan} lanes={lanes} weekNotes={fixture.workspace.week_notes} funder="Riverbend" />
      </div>
      <div className="land-agenda agenda">
        <p className="ag-dl confirmed">{fmtDate(plan.deadline, true)}: funder deadline<span>Confirmed, date only. {plan.counts.total} dated steps worked back from it, {plan.counts.unowned} with no owner.</span></p>
        <h2 className="sr">The first dates in the plan</h2>
        <Agenda plan={plan} lanes={lanes} limit={6} />
        <p className="small quiet">First six dates of {plan.counts.total + 1}. The full agenda is in the sample season.</p>
      </div>

      <div className="facts">
        <div><h2>Pursue or pass, before drafting</h2><p>Each eligibility rule sits beside the evidence you hold. A rule that is not met ends the review: a high fit score cannot outvote it.</p></div>
        <div><h2>Match, read both ways</h2><p>20% of total project cost and 20% of the grant are different sums. When guidance does not say which, both stay on screen until the funder answers.</p></div>
        <div><h2>Dates that say what they are</h2><p>Confirmed dates carry a solid border and the word. Tentative dates carry a dashed border and the word. A date-only deadline is never given a time.</p></div>
      </div>
      <p className="foot illus">Planned price, not yet on sale: $49 per month per team, one opportunity free. <Link to="/pricing">See the price hypothesis and the pilot offer</Link>. Lanternworks, Riverbend and Three Counties are invented for this sample.</p>
    </section>
  );
}
