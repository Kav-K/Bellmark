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
