-- Fork: session replay. Recordings themselves live in object storage; only what's needed to find them is here.
-- Numbered from 0100 so upstream's next migrations never share a file name with the fork's.

-- One row per site that opened the setting. No row = off.
CREATE TABLE replay_settings (
  site_id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL DEFAULT 0,
  sample INTEGER NOT NULL DEFAULT 10,          -- percent of visits
  consent TEXT NOT NULL DEFAULT 'europe',      -- who must agree first: 'europe' | 'everyone' | 'nobody'
  mask_text INTEGER NOT NULL DEFAULT 1,        -- form fields are always masked, whatever this says
  exclude TEXT NOT NULL DEFAULT '',            -- one path per line, * at the end matches the rest
  updated_at INTEGER NOT NULL
);

-- One row per recorded visit.
CREATE TABLE replays (
  site_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  visitor_id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL,
  bytes INTEGER NOT NULL,
  PRIMARY KEY (site_id, session_id)
) WITHOUT ROWID;
CREATE INDEX replays_visitor ON replays (site_id, visitor_id, started_at);
CREATE INDEX replays_started ON replays (started_at);

-- The stored pieces of a visit. part = "<page start ms>-<sequence>", so sorting it gives playback order.
CREATE TABLE replay_parts (
  site_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  part TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (site_id, session_id, part)
) WITHOUT ROWID;
CREATE INDEX replay_parts_at ON replay_parts (at);
