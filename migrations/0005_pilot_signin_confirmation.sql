-- Pilot sign-in and a person's confirmation of a condition whose sentence limits or excludes.

-- Fixed-window counters for public endpoints (sign-in).
CREATE TABLE rate_limits (
  key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,   -- unix seconds
  count INTEGER NOT NULL
);

ALTER TABLE conditions ADD COLUMN restricts TEXT;            -- JSON array of the limiting words found in the verified quote ("only", "unless"), or null
ALTER TABLE conditions ADD COLUMN confirmed_verdict TEXT CHECK (confirmed_verdict IS NULL OR confirmed_verdict IN ('met','not_met'));
ALTER TABLE conditions ADD COLUMN confirmed_by TEXT;
ALTER TABLE conditions ADD COLUMN confirmed_at TEXT;
