// App shell: tiny history router, session, live region. No router or state library.
import { StrictMode, createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type MouseEvent, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { ApiError, api, useApi, useMedia, type SessionInfo } from "./api";
import { Landing } from "./Landing";
import { Season } from "./Season";
import { Checklist, NotFound, Notices, Organization, PrintChecklist, Records } from "./Pages";
import { Pricing } from "./Pricing";
import { Walkthrough } from "./Walkthrough";
import { Login } from "./Pilot";

/* ---------- routing ---------- */
const listen = (f: () => void) => { addEventListener("popstate", f); return () => removeEventListener("popstate", f); };
export const useUrl = () => new URL(useSyncExternalStore(listen, () => location.pathname + location.search), location.origin);
export function navigate(to: string, replace = false) {
  if (to === location.pathname + location.search) return;
  history[replace ? "replaceState" : "pushState"](null, "", to);
  dispatchEvent(new PopStateEvent("popstate"));
}
export function Link({ to, children, ...rest }: { to: string; children: ReactNode; className?: string; "aria-current"?: "page" }) {
  const go = (e: MouseEvent) => { if (e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; e.preventDefault(); navigate(to); };
  return <a href={to} onClick={go} {...rest}>{children}</a>;
}

/* ---------- session and announcements ---------- */
type Ctx = { session: SessionInfo | null; loading: boolean; error: ApiError | null; reload: () => Promise<void>; start: () => Promise<boolean>; say: (msg: string) => void; canEdit: boolean; readOnlyWhy: string | null };
const AppCtx = createContext<Ctx>(null as never);
export const useApp = () => useContext(AppCtx);

const NAV = [["/", "Overview"], ["/season", "Season"], ["/notices", "Notices"], ["/checklist", "Checklist"], ["/records", "Records"], ["/organization", "Profile"]] as const;
const TITLES: Record<string, string> = { "/": "GrantTrack: one funding window in the weeks your team has", "/season": "Sample season, Riverbend · GrantTrack", "/notices": "Notices and sources · GrantTrack",
  "/checklist": "Materials checklist · GrantTrack", "/records": "Decision records · GrantTrack", "/organization": "Organization profile · GrantTrack", "/pricing": "Pricing (hypothesis, not on sale) · GrantTrack", "/walkthrough": "Walkthrough: what moves when the deadline does · GrantTrack", "/login": "Sign in to a pilot workspace · GrantTrack" };

function App() {
  const url = useUrl(), path = url.pathname;
  const s = useApi<SessionInfo>("/api/session");
  const [live, setLive] = useState("");
  const [busy, setBusy] = useState(false);
  const [topMsg, setTopMsg] = useState("");
  const phone = useMedia("(max-width:767px)");
  const say = useCallback((msg: string) => { setLive(""); requestAnimationFrame(() => setLive(msg)); }, []);
  const session = s.error?.status === 401 ? null : s.data;
  const start = useCallback(async () => {
    try { await api("/api/demo/start", "POST", {}); await s.reload(); return true; }
    catch (e) { say((e as ApiError).message); return false; }
  }, [s.reload, say]);
  const canEdit = !!session && session.member.role !== "reader";
  const ctx: Ctx = { session, loading: s.loading, error: s.error?.status === 401 ? null : s.error, reload: s.reload, start, say, canEdit,
    readOnlyWhy: session && !canEdit ? `${session.member.display_name} has the reader role, which can read but not change this workspace.` : null };

  const isPrint = path.startsWith("/checklist/print/");
  const known = path in TITLES || isPrint;
  const first = useRef(true);
  useEffect(() => {
    document.title = TITLES[path] ?? (isPrint ? "Printable checklist · GrantTrack" : "Page not found · GrantTrack");
    document.body.dataset.view = path === "/season" ? "season" : "";
    if (first.current) { first.current = false; return; }
    scrollTo(0, 0);
    document.querySelector<HTMLElement>("main h1")?.focus({ preventScroll: true });
  }, [path, isPrint]);

  const act = async (what: "reset" | "actor", member?: string) => {
    setBusy(true);
    try {
      if (what === "reset") await api("/api/demo/reset", "POST");
      else await api("/api/demo/actor", "POST", { member_id: member });
      // Every screen reloads its own data from the restored workspace.
      location.reload();
    } catch (e) { setTopMsg((e as ApiError).message); say((e as ApiError).message); setBusy(false); }
  };

  const pilot = session?.workspace.kind === "pilot";
  const signOut = async () => { setBusy(true); try { await api("/api/logout", "POST"); } finally { location.assign("/"); } };
  const controls = session && (pilot ? <>
    <span className="small">Signed in as {session.member.display_name}</span>
    <button className="btn" disabled={busy} onClick={() => void signOut()}>Sign out</button>
  </> : <>
    <label><span>Acting as</span>
      <select value={session.member.id} disabled={busy} onChange={(e) => void act("actor", e.target.value)}>
        {session.members.map((m) => <option key={m.id} value={m.id}>{m.display_name} ({m.role})</option>)}
      </select>
    </label>
    <button className="btn" disabled={busy} onClick={() => void act("reset")}>Reset sample</button>
    {topMsg && <span role="alert" className="flag">{topMsg}</span>}
  </>);

  return (
    <AppCtx.Provider value={ctx}>
      <a className="skip" href="#main">Skip to content</a>
      <header className="top">
        <div className="wrap">
          <Link className="brand" to="/">GrantTrack</Link>
          <nav aria-label="Main">
            {NAV.map(([to, label]) => <Link key={to} to={to} aria-current={path === to ? "page" : undefined}>{label}</Link>)}
          </nav>
          {!pilot && <span className="org illus">Sample data. Every name and figure is fictional.</span>}
        </div>
      </header>
      {session && path !== "/" && path !== "/pricing" && path !== "/walkthrough" && path !== "/login" && known && !isPrint && (
        <div className="sample">
          <div className="wrap">
            <span className="illus" data-band>{pilot ? <><b>Pilot workspace.</b> {session.live.available ? `Live review is available (${session.live.model}). Each review is a paid call.` : session.live.message}</>
              : <><b>Sample workspace.</b> {session.recorded_label}.</>}</span>
            {/* Phone: one line. The actor switch and reset sit behind a menu so the agenda starts higher. */}
            {phone ? <details className="menu"><summary>{pilot ? "Account" : "Sample"}</summary><div className="who">{controls}</div></details> : <span className="who">{controls}</span>}
          </div>
        </div>
      )}
      <main id="main">
        {path === "/" ? <Landing />
          : path === "/season" ? <Gate><Season url={url} /></Gate>
          : path === "/notices" ? <Gate><Notices url={url} /></Gate>
          : path === "/checklist" ? <Gate><Checklist url={url} /></Gate>
          : path === "/records" ? <Gate><Records /></Gate>
          : path === "/organization" ? <Gate><Organization /></Gate>
          : path === "/pricing" ? <Pricing />
          : path === "/walkthrough" ? <Walkthrough />
          : path === "/login" ? <Login />
          : isPrint ? <Gate><PrintChecklist id={path.slice("/checklist/print/".length)} /></Gate>
          : <NotFound />}
      </main>
      {!isPrint && <footer className="site-foot"><div className="wrap">
        <span className="illus">{pilot ? "GrantTrack pilot workspace. What you enter here is yours and is not shown to anyone else." : "GrantTrack sample. Every organization, person, funder and figure shown is fictional."}</span>
        <span className="foot-links"><Link to="/walkthrough">Two-minute walkthrough</Link><Link to="/pricing">Pricing and pilot</Link></span>
      </div></footer>}
      <p className="sr" role="status" aria-live="polite" id="live">{live}</p>
    </AppCtx.Provider>
  );
}

// Workspace screens need a session. Without one the visitor gets a single explicit start control: nothing is created on page load.
function Gate({ children }: { children: ReactNode }) {
  const { session, loading, error, reload, start } = useApp();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  if (session) return <>{children}</>;
  if (loading) return <div className="wrap"><p className="state loading" aria-busy="true">Loading the workspace</p></div>;
  if (error) return <Failure error={error} retry={reload} />;
  return (
    <div className="wrap"><div className="state">
      <p className="illus">Sample workspace</p>
      <h1 tabIndex={-1}>Open the sample season</h1>
      <p>You get your own disposable copy of a fictional youth arts nonprofit, two funding notices and a ten-week plan. No sign-up. It is removed after 24 hours and you can reset it at any time.</p>
      <button className="btn" disabled={busy} onClick={async () => { setBusy(true); setMsg(""); if (!(await start())) { setMsg("The sample could not be started. Try again."); setBusy(false); } }}>
        {busy ? "Starting the sample" : "Start the sample"}
      </button>
      <p className="flag" role="alert">{msg}</p>
      <p className="small quiet">Invited to a pilot? <Link to="/login">Sign in to your workspace</Link>.</p>
    </div></div>
  );
}

// Deleting takes two presses: the first asks, the second does it. No modal, and the keyboard path is the same as the pointer path.
export function ConfirmDelete({ what, off, onDelete }: { what: string; off: boolean; onDelete: () => void }) {
  const [asking, setAsking] = useState(false);
  if (!asking) return <button type="button" className="btn del" disabled={off} onClick={() => setAsking(true)}>Delete {what}</button>;
  return <span className="confirm" role="group" aria-label={`Delete ${what}?`}>Delete this {what}? <button type="button" className="btn del" onClick={() => { setAsking(false); onDelete(); }}>Yes, delete</button> <button type="button" className="btn" onClick={() => setAsking(false)}>Keep</button></span>;
}

export function Failure({ error, retry }: { error: ApiError; retry: () => unknown }) {
  return (
    <div className="wrap"><div className="state err" role="alert">
      <h2>This did not load</h2>
      <p>{error.message}</p>
      <button className="btn" onClick={() => void retry()}>Try again</button>
    </div></div>
  );
}

createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
