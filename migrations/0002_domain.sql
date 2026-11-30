-- GrantTrack domain. Every row belongs to one workspace.
-- Columns ending in _date hold a calendar day as 'YYYY-MM-DD' and are CHECKed, so a time can never be stored in them.
-- Columns ending in _at are ISO 8601 UTC instants (when something happened here, never a funder deadline).
-- Money is integer cents. Percentages are integer basis points (2000 = 20%).

CREATE TABLE workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('demo','pilot')),  -- demo rows are disposable and resettable
  created_at TEXT NOT NULL,
  expires_at TEXT,                                      -- demo workspaces are swept after this
  today_date TEXT CHECK (today_date IS NULL OR today_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),  -- demo: the sample's fixed "today"; pilot: null = the real date
  week_notes TEXT NOT NULL DEFAULT '{}'                 -- JSON: week start date to a short note ("Office closed")
);

CREATE TABLE members (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL CHECK (role IN ('owner','reviewer','reader')),
  time_zone TEXT NOT NULL DEFAULT 'UTC',                -- IANA zone; reminders are derived in it
  weekly_hours INTEGER,                                 -- hours a week available for grant work; null = not a lane in the planner
  hours_exceptions TEXT NOT NULL DEFAULT '{}',          -- JSON: week start date to hours
  invite_hash TEXT,
  PRIMARY KEY (workspace_id, id)
);

CREATE TABLE org_profile (
  workspace_id TEXT PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  legal_name TEXT NOT NULL, entity_type TEXT, principal_office TEXT, service_area TEXT, ages_served TEXT, staff TEXT, summary TEXT,
  version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE evidence_items (                           -- reusable evidence records
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  id TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (workspace_id, id)
);

CREATE TABLE funders (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  id TEXT NOT NULL, name TEXT NOT NULL, kind TEXT, region TEXT,
  PRIMARY KEY (workspace_id, id)
);

-- An external opportunity is keyed by its external ID plus a version. Earlier versions stay readable.
CREATE TABLE opportunities (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  external_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  funder_id TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('synthetic','grants.gov','simpler.grants.gov','manual')),
  source_url TEXT,
  fetched_at TEXT NOT NULL,
  posted_date TEXT,
  title TEXT NOT NULL,
  amendment_label TEXT, amendment_summary TEXT,
  award_ceiling_cents INTEGER, award_text TEXT,
  eligible_entities TEXT, geography TEXT,
  deadline_date TEXT CHECK (deadline_date IS NULL OR (length(deadline_date) = 10 AND deadline_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')),
  deadline_status TEXT NOT NULL DEFAULT 'tentative' CHECK (deadline_status IN ('confirmed','tentative')),
  deadline_note TEXT,
  deadline_time TEXT,                                   -- 'HH:MM' only when the source publishes one; never invented
  deadline_tz TEXT,                                     -- IANA zone only when the source states one
  match_percent_bp INTEGER,
  match_basis TEXT CHECK (match_basis IN ('total_project_cost','grant_amount','ambiguous','none')),  -- as the source metadata states it
  is_current INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (workspace_id, external_id, version)
);
CREATE INDEX opportunities_current ON opportunities (workspace_id, is_current, deadline_date);

CREATE TABLE guidance_sections (                        -- the full guidance text, stored so quotes can be verified against it
  workspace_id TEXT NOT NULL, external_id TEXT NOT NULL, version INTEGER NOT NULL, section_no INTEGER NOT NULL,
  heading TEXT NOT NULL, text TEXT NOT NULL,
  PRIMARY KEY (workspace_id, external_id, version, section_no)
);

CREATE TABLE refresh_state (                            -- last sync per source: freshness and the failed-refresh state
  workspace_id TEXT NOT NULL, source TEXT NOT NULL,
  last_ok_at TEXT, last_attempt_at TEXT, last_error TEXT,
  PRIMARY KEY (workspace_id, source)
);

-- A saved opportunity with everything the reviewer has confirmed about it.
CREATE TABLE pursuits (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  external_id TEXT NOT NULL,
  owner_id TEXT,
  grant_requested_cents INTEGER NOT NULL CHECK (grant_requested_cents >= 0),
  match_percent_bp INTEGER NOT NULL DEFAULT 0 CHECK (match_percent_bp >= 0 AND match_percent_bp < 10000),
  -- Only a reviewer moves this off 'unconfirmed'. While it is unconfirmed both readings are shown.
  match_basis TEXT NOT NULL DEFAULT 'unconfirmed' CHECK (match_basis IN ('unconfirmed','none','total_project_cost','grant_amount')),
  match_basis_note TEXT,                                -- where the answer came from
  -- Eligibility lives in conditions. Fit and readiness are separate stored judgments and never feed the gate.
  fit_score INTEGER CHECK (fit_score IS NULL OR (fit_score >= 0 AND fit_score <= 100)), fit_note TEXT,
  readiness TEXT CHECK (readiness IS NULL OR readiness IN ('ready','stretched','not_ready')), readiness_note TEXT,
  decision TEXT NOT NULL DEFAULT 'undecided' CHECK (decision IN ('undecided','pursue','pass')),
  plan_deadline_date TEXT NOT NULL CHECK (length(plan_deadline_date) = 10 AND plan_deadline_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  plan_deadline_confirmed INTEGER NOT NULL DEFAULT 0,   -- stored, never inferred
  plan_baseline_date TEXT NOT NULL CHECK (length(plan_baseline_date) = 10 AND plan_baseline_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  plan_source_version INTEGER NOT NULL,                 -- the notice version the plan last took its date from
  version INTEGER NOT NULL DEFAULT 1,                   -- optimistic concurrency
  PRIMARY KEY (workspace_id, external_id)
);

CREATE TABLE tasks (                                    -- milestones: an offset from the deadline, or a fixed date
  workspace_id TEXT NOT NULL, id TEXT NOT NULL, external_id TEXT NOT NULL,
  title TEXT NOT NULL,
  offset_days INTEGER,                                  -- days before the funder deadline; negative = after
  fixed_date TEXT CHECK (fixed_date IS NULL OR (length(fixed_date) = 10 AND fixed_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')),
  fixed_status TEXT CHECK (fixed_status IS NULL OR fixed_status IN ('confirmed','tentative')),
  must_precede_deadline INTEGER NOT NULL DEFAULT 0,
  hours INTEGER NOT NULL DEFAULT 1,
  owner_id TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (workspace_id, id),
  CHECK ((offset_days IS NULL) <> (fixed_date IS NULL)),
  CHECK ((fixed_date IS NULL) = (fixed_status IS NULL))
);
CREATE INDEX tasks_pursuit ON tasks (workspace_id, external_id);

CREATE TABLE materials (                                -- checklist rows: letters, attachments, budget evidence
  workspace_id TEXT NOT NULL, id TEXT NOT NULL, external_id TEXT NOT NULL,
  task_id TEXT NOT NULL,                                -- the workback task that produces it; owner and due date come from the task
  kind TEXT NOT NULL, title TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('missing','requested','drafting','in_hand')),
  evidence_id TEXT,                                     -- the evidence record that satisfies it, when in hand
  PRIMARY KEY (workspace_id, id)
);

CREATE TABLE match_lines (                              -- 2 CFR 200.306(b) checks as fields: 1 yes, 0 no, null not yet confirmed
  workspace_id TEXT NOT NULL, id TEXT NOT NULL, external_id TEXT NOT NULL,
  label TEXT NOT NULL, amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
  source_kind TEXT NOT NULL CHECK (source_kind IN ('cash','in_kind')),
  evidence_id TEXT, note TEXT,
  verifiable INTEGER, not_other_federal INTEGER, non_federal_source INTEGER,
  PRIMARY KEY (workspace_id, id)
);

-- One row per eligibility review run of one notice version. Unknowns and questions are kept as returned.
CREATE TABLE reviews (
  workspace_id TEXT NOT NULL, external_id TEXT NOT NULL, opp_version INTEGER NOT NULL,
  run_id TEXT NOT NULL, model TEXT NOT NULL, prompt_version TEXT NOT NULL, mode TEXT NOT NULL CHECK (mode IN ('live','recorded')),
  created_at TEXT NOT NULL,
  unknowns TEXT NOT NULL, questions TEXT NOT NULL,      -- JSON arrays
  match_percent_text TEXT, match_basis_read TEXT NOT NULL, match_section_no INTEGER, match_quote TEXT,
  match_span_status TEXT NOT NULL,                      -- verified | not_found | ambiguous | empty | none
  PRIMARY KEY (workspace_id, external_id, opp_version)
);

CREATE TABLE conditions (
  workspace_id TEXT NOT NULL, id TEXT NOT NULL,
  external_id TEXT NOT NULL, opp_version INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('entity_type','geography','population','match','other')),
  requirement TEXT NOT NULL,
  section_no INTEGER NOT NULL, quote TEXT NOT NULL,
  span_start INTEGER, span_end INTEGER,                 -- offsets into guidance_sections.text; null when unverified
  span_status TEXT NOT NULL CHECK (span_status IN ('verified','not_found','ambiguous','empty')),
  evidence_id TEXT, rationale TEXT NOT NULL,
  assessment TEXT NOT NULL CHECK (assessment IN ('met','not_met','unknown')),  -- what the model proposed
  verdict TEXT NOT NULL CHECK (verdict IN ('met','not_met','unknown')),        -- what code let it become
  run_id TEXT NOT NULL,
  PRIMARY KEY (workspace_id, id)
);
CREATE INDEX conditions_opp ON conditions (workspace_id, external_id, opp_version);

CREATE TABLE jobs (
  workspace_id TEXT NOT NULL, id TEXT NOT NULL,         -- id is the client idempotency key
  kind TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued','running','reviewable','failed','cancelled')),
  input TEXT NOT NULL, error TEXT, result TEXT,
  mode TEXT NOT NULL CHECK (mode IN ('live','recorded')),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, id)
);
CREATE INDEX jobs_ws_time ON jobs (workspace_id, created_at);

-- Immutable records. A new decision or export is a new row; the triggers refuse any edit.
CREATE TABLE decisions (
  workspace_id TEXT NOT NULL, id TEXT NOT NULL,         -- id is the client idempotency key
  external_id TEXT NOT NULL, opp_version INTEGER NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('undecided','pursue','pass')),
  decided_by TEXT NOT NULL, decided_at TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  PRIMARY KEY (workspace_id, id)
);
CREATE INDEX decisions_ws_time ON decisions (workspace_id, external_id, decided_at);
CREATE TRIGGER decisions_immutable BEFORE UPDATE ON decisions BEGIN SELECT RAISE(ABORT, 'decision records are immutable'); END;

CREATE TABLE exports (
  workspace_id TEXT NOT NULL, id TEXT NOT NULL,
  external_id TEXT NOT NULL, opp_version INTEGER NOT NULL,
  created_by TEXT NOT NULL, created_at TEXT NOT NULL,
  snapshot TEXT NOT NULL,
  PRIMARY KEY (workspace_id, id)
);
CREATE INDEX exports_ws_time ON exports (workspace_id, created_at);
CREATE TRIGGER exports_immutable BEFORE UPDATE ON exports BEGIN SELECT RAISE(ABORT, 'export snapshots are immutable'); END;

CREATE TABLE audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL, at TEXT NOT NULL, actor TEXT NOT NULL,
  action TEXT NOT NULL, subject TEXT NOT NULL, detail TEXT
);
CREATE INDEX audit_ws ON audit_events (workspace_id, id);
