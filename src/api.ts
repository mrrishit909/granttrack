// Fetch wrapper, a small data hook and shared types. Types come from the Worker so the two cannot drift.
// Dates are formatted by worker/rules.ts from 'YYYY-MM-DD' strings: no Date object is ever built from a deadline here.
import { useCallback, useEffect, useRef, useState } from "react";
export type { PlanView, OpportunityView, ExportSnapshot, DecisionSnapshot, Job } from "../worker/domain";
export { addDays, dayDiff, fmtDate, isDateOnly, usd } from "../worker/rules";

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

export async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { method, credentials: "same-origin", headers: body === undefined ? undefined : { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch { throw new ApiError(0, "offline", "The server could not be reached. Check your connection and try again."); }
  const data = await res.json().catch(() => null) as { error?: { code?: string; message?: string } } | null;
  if (!res.ok) throw new ApiError(res.status, data?.error?.code ?? "error", data?.error?.message ?? `Request failed (${res.status}).`);
  return data as T;
}

export type Loaded<T> = { data: T | null; error: ApiError | null; loading: boolean; reload: () => Promise<void>; set: (d: T) => void };

// path null means "do not load". A reload keeps the previous data on screen while it runs.
export function useApi<T>(path: string | null): Loaded<T> {
  const [st, setSt] = useState<{ path: string | null; data: T | null; error: ApiError | null; loading: boolean }>({ path, data: null, error: null, loading: !!path });
  const want = useRef(path);
  want.current = path;
  const reload = useCallback(async () => {
    if (!path) return;
    try {
      const data = await api<T>(path);
      if (want.current === path) setSt({ path, data, error: null, loading: false });
    } catch (e) {
      if (want.current === path) setSt((s) => ({ ...s, path, error: e as ApiError, loading: false }));
    }
  }, [path]);
  useEffect(() => {
    setSt((s) => (s.path === path ? s : { path, data: null, error: null, loading: !!path }));
    void reload();
  }, [path, reload]);
  const set = useCallback((d: T) => setSt((s) => ({ ...s, data: d, error: null })), []);
  const fresh = st.path === path;
  return { data: fresh ? st.data : null, error: fresh ? st.error : null, loading: fresh ? st.loading : !!path, reload, set };
}

export function useMedia(q: string): boolean {
  const [m, setM] = useState(() => matchMedia(q).matches);
  useEffect(() => { const l = matchMedia(q); const f = () => setM(l.matches); l.addEventListener("change", f); return () => l.removeEventListener("change", f); }, [q]);
  return m;
}

export const newKey = () => (crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join(""));

export type Member = { id: string; display_name: string; title: string; role: "owner" | "reviewer" | "reader"; plans_work: boolean };
export type SessionInfo = { workspace: { id: string; kind: string; name: string; expires_at: string | null; today: string; today_is_sample: boolean; time_zone: string };
  member: { id: string; display_name: string; role: Member["role"] }; members: Member[]; analysis_mode: "recorded" | "live"; recorded_label: string;
  live: { available: boolean; reason: string | null; message: string | null; model: string | null } };
export type Source = { source: string; last_ok_at: string | null; last_attempt_at: string | null; last_error: string | null; state: "fresh" | "stale" | "failed" | "never"; age_days: number | null };
export type FeedItem = { external_id: string; version: number; version_count: number; title: string; funder_name: string; award_text: string | null; amendment_label: string | null; posted_date: string | null;
  deadline_date: string | null; deadline_status: "confirmed" | "tentative"; deadline_note: string | null; eligible_entities: string | null; geography: string | null; decision: string | null; reviewed_version: number | null; saved: boolean; dismissed: boolean };
export type Feed = { today: string; opportunities: FeedItem[]; sources: Source[] };
export type ExportRow = { id: string; external_id: string; opp_version: number; created_at: string; created_by: string; title: string; deadline: { date: string; status: "confirmed" | "tentative" };
  summary: { materials: number; in_hand: number; without_owner: number; events: number; tentative_events: number } };
export type MaterialsView = { external_id: string; title: string; funder: string; deadline: { date: string; confirmed: boolean };
  materials: { id: string; version: number; kind: string; title: string; status: string; status_words: string; evidence: string | null; task_id: string; task_version: number; owner_id: string | null; owner: string | null;
    due_date: string; was_date: string | null; date_status: "confirmed" | "tentative"; flags: string[] }[] };

export const Word = { confirmed: "Confirmed", tentative: "Tentative" } as const;
// When something happened here (a sync, an export, a decision). Never used for a deadline.
export const fmtStamp = (iso: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
export const pct = (bp: number) => `${bp / 100}%`;
