-- Round 2: the reminder time zone as a workspace setting, optimistic concurrency on checklist items and match lines,
-- dismissed feed items, and the private pilot-interest list.

ALTER TABLE org_profile ADD COLUMN time_zone TEXT NOT NULL DEFAULT 'UTC';   -- IANA zone; reminders are derived in it
ALTER TABLE materials ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE match_lines ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

CREATE TABLE dismissals (                               -- a feed item the team decided not to look at; reversible
  workspace_id TEXT NOT NULL, external_id TEXT NOT NULL,
  dismissed_by TEXT NOT NULL, dismissed_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, external_id)
);

CREATE TABLE pilot_interest (                           -- private: written by the pricing page, never served by any route
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL, email TEXT NOT NULL, organisation TEXT NOT NULL, note TEXT,
  consent INTEGER NOT NULL CHECK (consent = 1)
);
CREATE INDEX pilot_interest_at ON pilot_interest (at);
CREATE INDEX pilot_interest_email ON pilot_interest (email, at);
