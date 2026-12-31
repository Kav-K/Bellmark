-- Phone broker state. This database has its own key and never stores Discord IDs or notes.
-- Existing databases keep their data. Use an explicit migration for future changes.

CREATE TABLE IF NOT EXISTS people (
  ref TEXT PRIMARY KEY,
  ph TEXT UNIQUE,
  num TEXT,
  verified INTEGER,
  until INTEGER,
  sms INTEGER,
  calls INTEGER,
  urgent INTEGER,
  zone TEXT,
  updated INTEGER
);

CREATE TABLE IF NOT EXISTS codes (
  ref TEXT PRIMARY KEY,
  ph TEXT,
  num TEXT,
  mac TEXT,
  expires INTEGER,
  tries INTEGER,
  requested INTEGER,
  challenge TEXT
);

CREATE INDEX IF NOT EXISTS otp_phone ON codes(ph);

CREATE TABLE IF NOT EXISTS consent (
  seq INTEGER PRIMARY KEY,
  ph TEXT,
  ref TEXT,
  at INTEGER,
  event TEXT,
  policy TEXT,
  expires INTEGER
);

CREATE INDEX IF NOT EXISTS consent_profile ON consent(ref, seq);

CREATE TABLE IF NOT EXISTS spend (
  job TEXT PRIMARY KEY,
  kind TEXT,
  ref TEXT,
  ph TEXT,
  ip TEXT,
  at INTEGER,
  held INTEGER,
  price INTEGER,
  sid TEXT,
  state TEXT,
  checks INTEGER,
  next INTEGER,
  why INTEGER
);

CREATE TABLE IF NOT EXISTS delivery_details (
  job TEXT PRIMARY KEY REFERENCES spend(job) ON DELETE CASCADE,
  channel TEXT NOT NULL,
  sample INTEGER NOT NULL,
  status TEXT
);

CREATE INDEX IF NOT EXISTS spend_ref ON spend(ref,at);

CREATE INDEX IF NOT EXISTS spend_num ON spend(ph,at);

CREATE INDEX IF NOT EXISTS spend_checks ON spend(next);

CREATE TABLE IF NOT EXISTS billing (
  job TEXT PRIMARY KEY,
  resource TEXT,
  segments INTEGER,
  revision INTEGER DEFAULT 1,
  reported INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS safe (
  k INTEGER PRIMARY KEY,
  reason TEXT
);

CREATE TABLE IF NOT EXISTS suppressed (
  ph TEXT PRIMARY KEY,
  at INTEGER
);

-- Store slot indices, never the caller IDs. A held slot and its spending
-- reservation commit together, even across restarts.
CREATE TABLE IF NOT EXISTS voice_routes (
  job TEXT PRIMARY KEY REFERENCES spend(job) ON DELETE CASCADE,
  slot INTEGER NOT NULL CHECK (slot IN (0,1)),
  busy_until INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS busy_voice ON voice_routes(busy_until);
CREATE TABLE IF NOT EXISTS voice_gate (
  k INTEGER PRIMARY KEY CHECK (k=1),
  last_slot INTEGER NOT NULL,
  next_start INTEGER NOT NULL,
  refusals INTEGER NOT NULL
);
INSERT OR IGNORE INTO voice_gate VALUES(1,-1,0,0);

-- Consent belongs to a particular verified contact and a particular signup.
-- Removing/replacing that contact also invalidates pending confirmations.
CREATE TABLE IF NOT EXISTS text_signups (
  ref TEXT PRIMARY KEY REFERENCES people(ref) ON DELETE CASCADE,
  job TEXT UNIQUE NOT NULL REFERENCES spend(job),
  requested INTEGER NOT NULL,
  enabled INTEGER,
  zone TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS text_stops (
  ph TEXT PRIMARY KEY,
  at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS confirmations (
  job TEXT PRIMARY KEY REFERENCES spend(job) ON DELETE CASCADE
);

-- An optional detail grant belongs only to the current text enrollment.
-- A new opt-in or number starts without access to the user's notes.
CREATE TABLE IF NOT EXISTS text_formats (
  ref TEXT PRIMARY KEY REFERENCES text_signups(ref) ON DELETE CASCADE,
  grant_id TEXT NOT NULL,
  granted INTEGER NOT NULL,
  policy TEXT NOT NULL
);

-- Busy-line patience belongs to this enrollment and is off by default.
CREATE TABLE IF NOT EXISTS extended_call_wait (
  ref TEXT PRIMARY KEY REFERENCES people(ref) ON DELETE CASCADE,
  granted INTEGER NOT NULL
);

-- Aggregate evidence of continuous line pressure. No contact or job IDs.
CREATE TABLE IF NOT EXISTS voice_backlog (
  k INTEGER PRIMARY KEY CHECK (k=1),
  started INTEGER NOT NULL,
  observed INTEGER NOT NULL
);
