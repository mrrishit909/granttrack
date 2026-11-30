// Pricing as a hypothesis, said plainly, and a real pilot-interest form. The form writes to a private table; nothing reads it back.
import { useState } from "react";
import { ApiError, api } from "./api";
import { Link } from "./main";

export function Pricing() {
  const [f, setF] = useState({ email: "", organisation: "", note: "", consent: false });
  const [state, setState] = useState<"idle" | "sending" | "sent">("idle");
  const [bad, setBad] = useState("");
  const send = async () => {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email.trim())) return setBad("Enter an email address we can reply to.");
    if (f.organisation.trim().length < 2) return setBad("Enter your organization's name.");
    if (!f.consent) return setBad("Tick the consent box so we may store these details.");
    setState("sending"); setBad("");
    try { await api("/api/pilot-interest", "POST", { email: f.email, organisation: f.organisation, note: f.note || undefined, consent: true }); setState("sent"); }
    catch (e) { setBad((e as ApiError).message); setState("idle"); }
  };
  return (
    <div className="wrap page pricing">
      <p className="illus">A price hypothesis. Nothing here is on sale and no payment is taken.</p>
      <h1 tabIndex={-1}>What GrantTrack is planned to cost</h1>
      <p>We have not sold this to anyone yet. These are the numbers we intend to test with small development teams, written down so you can tell us where they are wrong.</p>
      <div className="plans">
        <section aria-labelledby="pf">
          <h2 id="pf">One opportunity</h2>
          <p className="price">$0</p>
          <ul>
            <li>One saved opportunity at a time</li>
            <li>Eligibility review against your evidence, match read both ways, pursue or pass record</li>
            <li>Workback calendar for two people</li>
            <li>Checklist and calendar export</li>
          </ul>
        </section>
        <section aria-labelledby="pt">
          <h2 id="pt">Team season</h2>
          <p className="price">$49 <span>per month, per team, not per seat</span></p>
          <ul>
            <li>Up to 12 saved opportunities open at once, with every notice version kept</li>
            <li>Up to 5 people, each with weekly capacity</li>
            <li>Up to 40 eligibility reviews a month</li>
            <li>Decision records and exports kept for as long as you subscribe</li>
          </ul>
        </section>
        <section aria-labelledby="pu">
          <h2 id="pu">When you would move up</h2>
          <ul>
            <li>You are weighing a second opportunity while the first is still open</li>
            <li>A funder amends a notice and you need the earlier version and your earlier review side by side</li>
            <li>A third person starts carrying application work</li>
          </ul>
          <p className="small quiet">For comparison, public list prices read on 29 Nov 2026: Grantable Starter $50 a month, Instrumentl from $299 a month. Both do different jobs (drafting, discovery).</p>
        </section>
      </div>

      <section aria-labelledby="pp" className="pilot">
        <h2 id="pp">Pilot offer</h2>
        <p>Three months of Team season at no charge for the first ten organizations, in exchange for two 30-minute conversations about one real funding decision. No card. You can leave with your exports at any point.</p>
        {state === "sent" ? (
          <div className="empty first" role="status" data-sent><p><strong>Thank you. Your details are stored.</strong> We will reply by email. Nothing else will be sent to that address.</p><p><Link to="/season">Open the sample season meanwhile</Link></p></div>
        ) : (
          <form className="profile" noValidate onSubmit={(e) => { e.preventDefault(); void send(); }}>
            <label>Email<input type="email" autoComplete="email" maxLength={200} value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
            <label>Organization<input type="text" autoComplete="organization" maxLength={200} value={f.organisation} onChange={(e) => setF({ ...f, organisation: e.target.value })} /></label>
            <label>Anything we should know (optional)<input type="text" maxLength={500} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} /></label>
            <label className="check"><input type="checkbox" checked={f.consent} onChange={(e) => setF({ ...f, consent: e.target.checked })} /> <span>I agree that GrantTrack may store these details to contact me about the pilot. They are kept privately and used for nothing else.</span></label>
            {bad && <p className="flag" role="alert">{bad}</p>}
            <button type="submit" className="btn" disabled={state === "sending"}>{state === "sending" ? "Sending" : "Ask about the pilot"}</button>
          </form>)}
      </section>
    </div>
  );
}
