// The pilot path: sign in with an invite code, bring your own evidence records, paste one funding notice.
// The public sample never shows these forms and never makes a paid call.
import { useState, type FormEvent } from "react";
import fixture from "../fixtures/synthetic-case.json";
import { ApiError, api, isDateOnly, useApi, type Feed } from "./api";
import { Link, navigate, useApp } from "./main";

/* ---------- which saved opportunity a screen works on ---------- */
// The sample always works on Riverbend. A pilot works on the notice named in the URL, or its first saved one.
export function usePrimary(urlId?: string | null) {
  const { session } = useApp(), pilot = session!.workspace.kind === "pilot";
  const feed = useApi<Feed>("/api/opportunities");
  const saved = feed.data?.opportunities.filter((o) => o.saved) ?? [];
  const id = !pilot ? fixture.ids.riverbend : (saved.find((o) => o.external_id === urlId) ?? saved[0])?.external_id ?? null;
  return { pilot, feed, saved, id, ready: !pilot || !!feed.data };
}
export function NoNotice({ what }: { what: string }) {
  return <div className="wrap page"><h1 tabIndex={-1}>{what}</h1><div className="empty first"><p><strong>No funding notice yet.</strong> Paste one notice's guidance text to review eligibility, plan back from its deadline and export the checklist.</p><p><Link className="go" to="/notices">Paste a funding notice</Link></p></div></div>;
}

/* ---------- sign in ---------- */
export function Login() {
  const { reload } = useApp();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const send = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true); setMsg("");
    try {
      await api("/api/login", "POST", { workspace_id: String(f.get("workspace_id") ?? ""), invite_code: String(f.get("invite_code") ?? "") });
      await reload();
      navigate("/organization");
    } catch (err) { setMsg((err as ApiError).status === 400 ? "Enter the workspace ID and the invite code you were sent." : (err as ApiError).message); setBusy(false); }
  };
  return (
    <div className="wrap page">
      <p className="illus">Pilot workspaces are by invitation.</p>
      <h1 tabIndex={-1}>Sign in to your pilot workspace</h1>
      <p>Use the workspace ID and invite code you were sent. There is no password and no sign-up. To look around without an account, <Link to="/season">open the sample</Link>.</p>
      {/* Both values travel in the request body only: never in the address bar, never in a log. */}
      <form className="profile" onSubmit={(e) => void send(e)}>
        <label>Workspace ID<input name="workspace_id" type="text" required maxLength={64} autoComplete="username" autoCapitalize="none" spellCheck={false} /></label>
        <label>Invite code<input name="invite_code" type="password" required minLength={8} maxLength={128} autoComplete="current-password" /></label>
        <button type="submit" className="btn" disabled={busy}>{busy ? "Signing in" : "Sign in"}</button>
        <p className="flag" role="alert">{msg}</p>
      </form>
      <p className="small quiet">No invite? <Link to="/pricing">Ask about the pilot</Link>.</p>
    </div>
  );
}

/* ---------- paste one funding notice ---------- */
export const MAX_GUIDANCE = 60_000;
export function PasteNotice({ onDone }: { onDone: (id: string) => void }) {
  const { say, canEdit, readOnlyWhy } = useApp();
  const [f, setF] = useState({ title: "", funder: "", award_text: "", grant: "", deadline: "", confirmed: false, guidance: "" });
  const [busy, setBusy] = useState(false);
  const [bad, setBad] = useState("");
  const send = async () => {
    const cents = Math.round(Number(f.grant) * 100);
    if (f.title.trim().length < 2 || f.funder.trim().length < 2) return setBad("Give the notice a title and name the funder.");
    if (f.grant === "" || !(cents >= 0)) return setBad("Enter the amount you would request, in dollars. Use 0 if you do not know yet.");
    if (f.deadline && !isDateOnly(f.deadline)) return setBad("Enter the deadline as a date, or leave it empty.");
    if (f.guidance.trim().length < 200) return setBad("Paste the guidance text. A sentence or two is not enough to review.");
    if (f.guidance.length > MAX_GUIDANCE) return setBad(`The text is ${f.guidance.length.toLocaleString("en-US")} characters; the limit is ${MAX_GUIDANCE.toLocaleString("en-US")}. Paste the eligibility, match, dates and submission sections.`);
    setBusy(true); setBad("");
    try {
      const r = await api<{ id: string; sections: number }>("/api/opportunities", "POST", { title: f.title.trim(), funder: f.funder.trim(), award_text: f.award_text.trim() || null, grant_requested_cents: cents,
        deadline_date: f.deadline || null, deadline_confirmed: !!f.deadline && f.confirmed, guidance: f.guidance });
      say(`Notice stored in ${r.sections} sections. Nothing has been sent to a model yet.`);
      onDone(r.id);
    } catch (e) { const m = (e as ApiError).status === 413 ? "The pasted text is too large to send. Paste fewer sections." : (e as ApiError).message; setBad(m); say(m); setBusy(false); }
  };
  return (
    <form className="profile paste" aria-label="Paste a funding notice" onSubmit={(e) => { e.preventDefault(); void send(); }}>
      <label>Notice title<input type="text" maxLength={200} value={f.title} disabled={!canEdit} onChange={(e) => setF({ ...f, title: e.target.value })} /></label>
      <label>Funder<input type="text" maxLength={200} value={f.funder} disabled={!canEdit} onChange={(e) => setF({ ...f, funder: e.target.value })} /></label>
      <label>Award as the notice describes it (optional)<input type="text" maxLength={200} placeholder="Up to $50,000 over 12 months" value={f.award_text} disabled={!canEdit} onChange={(e) => setF({ ...f, award_text: e.target.value })} /></label>
      <label>Amount you would request (USD)<input type="number" min={0} step={1000} inputMode="numeric" value={f.grant} disabled={!canEdit} onChange={(e) => setF({ ...f, grant: e.target.value })} /></label>
      <label>Application deadline, date only (optional)<input type="date" value={f.deadline} disabled={!canEdit} onChange={(e) => setF({ ...f, deadline: e.target.value })} /></label>
      <label className="check"><input type="checkbox" checked={f.confirmed} disabled={!canEdit || !f.deadline} onChange={(e) => setF({ ...f, confirmed: e.target.checked })} /> <span>The funder has published this date. Leave unticked if it is an estimate: it will be marked Tentative.</span></label>
      <label>Guidance text<textarea rows={12} value={f.guidance} disabled={!canEdit} onChange={(e) => setF({ ...f, guidance: e.target.value })} /></label>
      <p className="small quiet">{f.guidance.length.toLocaleString("en-US")} of {MAX_GUIDANCE.toLocaleString("en-US")} characters. Paste the text as it is, with a blank line between sections. It is stored in your workspace and nothing is sent to a model until you run a review.</p>
      {bad && <p className="flag" role="alert">{bad}</p>}
      {!canEdit && <p className="small why">{readOnlyWhy}</p>}
      <button type="submit" className="btn" disabled={busy || !canEdit}>{busy ? "Storing the notice" : "Store this notice"}</button>
    </form>
  );
}

/* ---------- evidence records ---------- */
export function AddEvidence({ onDone }: { onDone: () => void }) {
  const { say, canEdit } = useApp();
  const [f, setF] = useState({ kind: "legal", title: "", body: "" });
  const [bad, setBad] = useState("");
  const send = async () => {
    if (f.title.trim().length < 2 || f.body.trim().length < 2) return setBad("Give the record a title and say what it shows.");
    try { await api("/api/evidence", "POST", { kind: f.kind, title: f.title.trim(), body: f.body.trim() }); setF({ kind: f.kind, title: "", body: "" }); setBad(""); say("Evidence record added."); onDone(); }
    catch (e) { setBad((e as ApiError).message); }
  };
  return (
    <form className="profile" aria-label="Add an evidence record" onSubmit={(e) => { e.preventDefault(); void send(); }}>
      <label>Kind<select value={f.kind} disabled={!canEdit} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="legal">Legal</option><option value="program">Program</option><option value="finance">Finance</option><option value="other">Other</option></select></label>
      <label>Title<input type="text" maxLength={200} placeholder="IRS determination letter, 2014" value={f.title} disabled={!canEdit} onChange={(e) => setF({ ...f, title: e.target.value })} /></label>
      <label>What it shows, in a sentence or two<textarea rows={3} maxLength={4000} value={f.body} disabled={!canEdit} onChange={(e) => setF({ ...f, body: e.target.value })} /></label>
      <p className="small quiet">Write what the document says, not the document itself. The review reads this text; it cannot open a file.</p>
      {bad && <p className="flag" role="alert">{bad}</p>}
      <button type="submit" className="btn" disabled={!canEdit}>Add record</button>
    </form>
  );
}
