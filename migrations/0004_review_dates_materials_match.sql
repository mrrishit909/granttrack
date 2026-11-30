-- Round 4: what the review extracts beyond conditions (deadlines and required materials, each with its quote and what
-- code made of it), why a quote was not verified, the profile field a condition was judged against, the question that
-- goes with an unknown, and match percentages of 100 or more of the grant (a 1:1 match).

ALTER TABLE reviews ADD COLUMN deadlines TEXT NOT NULL DEFAULT '[]';   -- JSON: quote, date as written, kind, and the date code parsed or why it refused
ALTER TABLE reviews ADD COLUMN materials TEXT NOT NULL DEFAULT '[]';   -- JSON: item, quote, span status
ALTER TABLE reviews ADD COLUMN match_span_note TEXT;
ALTER TABLE conditions ADD COLUMN span_note TEXT;                       -- for example "appears 2 times, section needed"
ALTER TABLE conditions ADD COLUMN profile_field TEXT;                   -- the organization profile field that contradicts the condition, when one does
ALTER TABLE conditions ADD COLUMN question TEXT;                        -- the question for the funder that goes with an unknown

-- pursuits is rebuilt only to widen one CHECK: match_percent_bp may now reach 50000 (500 percent of the grant).
-- Whether a percentage is possible for a given basis is decided in code (a share of total project cost must be under 100 percent).
CREATE TABLE pursuits_new (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  external_id TEXT NOT NULL,
  owner_id TEXT,
  grant_requested_cents INTEGER NOT NULL CHECK (grant_requested_cents >= 0),
  match_percent_bp INTEGER NOT NULL DEFAULT 0 CHECK (match_percent_bp >= 0 AND match_percent_bp <= 50000),
  match_basis TEXT NOT NULL DEFAULT 'unconfirmed' CHECK (match_basis IN ('unconfirmed','none','total_project_cost','grant_amount')),
  match_basis_note TEXT,
  fit_score INTEGER CHECK (fit_score IS NULL OR (fit_score >= 0 AND fit_score <= 100)), fit_note TEXT,
  readiness TEXT CHECK (readiness IS NULL OR readiness IN ('ready','stretched','not_ready')), readiness_note TEXT,
  decision TEXT NOT NULL DEFAULT 'undecided' CHECK (decision IN ('undecided','pursue','pass')),
  plan_deadline_date TEXT NOT NULL CHECK (length(plan_deadline_date) = 10 AND plan_deadline_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  plan_deadline_confirmed INTEGER NOT NULL DEFAULT 0,
  plan_baseline_date TEXT NOT NULL CHECK (length(plan_baseline_date) = 10 AND plan_baseline_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  plan_source_version INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (workspace_id, external_id),
  CHECK (match_basis <> 'total_project_cost' OR match_percent_bp < 10000)
);
INSERT INTO pursuits_new SELECT workspace_id, external_id, owner_id, grant_requested_cents, match_percent_bp, match_basis, match_basis_note, fit_score, fit_note, readiness, readiness_note,
  decision, plan_deadline_date, plan_deadline_confirmed, plan_baseline_date, plan_source_version, version FROM pursuits;
DROP TABLE pursuits;
ALTER TABLE pursuits_new RENAME TO pursuits;
