-- Scheduler state. Identity, drafts and reminder bodies are sealed before insertion.
-- Existing databases keep their data. Use an explicit migration for future changes.

-- Last verified public Discord event key, sealed with the existing storage key.
CREATE TABLE IF NOT EXISTS gateway_identity (
  app TEXT PRIMARY KEY,
  verification TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS members (
  uid TEXT PRIMARY KEY,
  identity TEXT NOT NULL,
  zone TEXT,
  installed INTEGER DEFAULT 0,
  enabled INTEGER DEFAULT 1,
  follow INTEGER DEFAULT 2,
  callDelay INTEGER DEFAULT 5,
  created INTEGER,
  seen INTEGER,
  dmState TEXT DEFAULT 'unknown'
);

-- Owner actions use a random, installation-specific handle. A stale tab
-- cannot act on a later installation. No Discord names are stored here.
CREATE TABLE IF NOT EXISTS account_access (
  uid TEXT PRIMARY KEY REFERENCES members(uid) ON DELETE CASCADE,
  handle TEXT NOT NULL UNIQUE,
  version INTEGER NOT NULL DEFAULT 1,
  suspended INTEGER NOT NULL DEFAULT 0 CHECK(suspended IN (0,1)),
  changed INTEGER,
  via TEXT
);
CREATE INDEX IF NOT EXISTS suspended_accounts ON account_access(suspended,uid);
CREATE INDEX IF NOT EXISTS by_join ON members(created DESC,uid);
INSERT OR IGNORE INTO account_access(uid,handle)
  SELECT uid, lower(hex(randomblob(16))) FROM members
  WHERE NOT EXISTS (SELECT 1 FROM account_access a WHERE a.uid=members.uid);
CREATE TRIGGER IF NOT EXISTS assign_account_handle AFTER INSERT ON members
BEGIN
  INSERT INTO account_access(uid,handle) VALUES(NEW.uid,lower(hex(randomblob(16))));
END;

-- Only the opt-out is stored. Delete it with the account.
CREATE TABLE IF NOT EXISTS manual_time_help (
 uid TEXT PRIMARY KEY REFERENCES members ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS reminders (
  id TEXT PRIMARY KEY,
  uid TEXT NOT NULL REFERENCES members ON DELETE CASCADE,
  body TEXT NOT NULL,
  version INTEGER NOT NULL,
  created INTEGER NOT NULL,
  due INTEGER NOT NULL,
  anchor INTEGER NOT NULL,
  zone TEXT NOT NULL,
  rule TEXT NOT NULL,
  next INTEGER,
  important INTEGER NOT NULL,
  escalate INTEGER NOT NULL,
  phone INTEGER NOT NULL,
  erase INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS by_user ON reminders(uid,due);

CREATE INDEX IF NOT EXISTS by_next ON reminders(next);

CREATE INDEX IF NOT EXISTS by_erase ON reminders(erase);

-- Explicit consent and one small encrypted window per user. No transcript archive.
CREATE TABLE IF NOT EXISTS chat_settings(
 uid TEXT PRIMARY KEY REFERENCES members(uid) ON DELETE CASCADE,
 epoch TEXT NOT NULL,
 memory TEXT,
 pending TEXT REFERENCES drafts(id) ON DELETE SET NULL,
 expires INTEGER
);
CREATE INDEX IF NOT EXISTS chat_turn ON chat_settings(epoch);
CREATE INDEX IF NOT EXISTS chat_expiry ON chat_settings(expires);
-- Purge any outstanding conversation-specific drafts when consent is removed.
CREATE TRIGGER IF NOT EXISTS chat_exit AFTER DELETE ON chat_settings
BEGIN
  DELETE FROM drafts WHERE uid=OLD.uid AND id=OLD.pending;
END;

-- One short-lived encrypted predecessor per active reminder, never a trash bin.
CREATE TABLE IF NOT EXISTS recent_edits (
  rid TEXT PRIMARY KEY REFERENCES reminders(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  batch TEXT,
  prior TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS edit_expiry ON recent_edits(expires);
CREATE INDEX IF NOT EXISTS edit_batch ON recent_edits(batch) WHERE batch IS NOT NULL;

-- A removed reminder has no live schedule or delivery jobs. Only the owner
-- can recover its encrypted snapshot until the deadline.
CREATE TABLE IF NOT EXISTS recent_closed (
  rid TEXT PRIMARY KEY,
  uid TEXT NOT NULL REFERENCES members(uid) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('done','cancel','series','skip','complete')),
  expires INTEGER NOT NULL,
  batch TEXT,
  prior TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS closed_expiry ON recent_closed(expires);
CREATE INDEX IF NOT EXISTS closed_owner ON recent_closed(uid,expires);
CREATE INDEX IF NOT EXISTS closed_batch ON recent_closed(batch) WHERE batch IS NOT NULL;

CREATE TABLE IF NOT EXISTS queue (
  job TEXT PRIMARY KEY,
  rid TEXT NOT NULL REFERENCES reminders ON DELETE CASCADE,
  version INTEGER NOT NULL,
  kind TEXT NOT NULL,
  at INTEGER NOT NULL,
  ready INTEGER NOT NULL,
  tries INTEGER DEFAULT 0,
  state TEXT NOT NULL,
  lease INTEGER,
  UNIQUE(rid,version,kind)
);

CREATE INDEX IF NOT EXISTS due_queue ON queue(state,ready);
-- Scan the live head of a lane, without sorting the entire waiting cohort on every send.
CREATE INDEX IF NOT EXISTS due_discord ON queue(ready,(kind='dm') DESC,(kind='nudge'))
 WHERE state='waiting' AND kind IN ('dm','again1','again2','nudge');
CREATE INDEX IF NOT EXISTS due_carrier ON queue(kind,at) WHERE state='waiting';

-- System-browser login produces a one-use code tied to the requesting
-- app's PKCE verifier. Neither the verifier nor a Discord token is stored.
CREATE TABLE IF NOT EXISTS device_grants (
 digest TEXT PRIMARY KEY,
 uid TEXT NOT NULL REFERENCES members(uid) ON DELETE CASCADE,
 access TEXT NOT NULL,
 platform TEXT NOT NULL,
 challenge TEXT NOT NULL,
 expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS device_grants_expiry ON device_grants(expires);
CREATE TABLE IF NOT EXISTS devices (
 id TEXT PRIMARY KEY,
 uid TEXT NOT NULL REFERENCES members(uid) ON DELETE CASCADE,
 digest TEXT NOT NULL UNIQUE,
 platform TEXT NOT NULL CHECK(platform IN ('ios','android')),
 access TEXT NOT NULL,
 created INTEGER NOT NULL,
 seen INTEGER NOT NULL,
 expires INTEGER NOT NULL,
 address TEXT, -- encrypted provider token
 endpoint TEXT UNIQUE, -- keyed digest for deduplication
 environment TEXT,
 enabledAt INTEGER,
 previews INTEGER NOT NULL DEFAULT 0,
 revision INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS devices_by_owner ON devices(uid,expires);
CREATE INDEX IF NOT EXISTS stale_devices ON devices(expires);
CREATE TRIGGER IF NOT EXISTS revoke_device_access AFTER UPDATE OF version ON account_access
BEGIN
 DELETE FROM device_grants WHERE uid=NEW.uid;
 DELETE FROM devices WHERE uid=NEW.uid;
END;

-- Independent, per-device attempts. A Discord outage must not hold push
-- back, and a push retry must never replay the paid channels.
CREATE TABLE IF NOT EXISTS push_jobs (
 job TEXT PRIMARY KEY,
 source TEXT NOT NULL,
 rid TEXT NOT NULL REFERENCES reminders(id) ON DELETE CASCADE,
 version INTEGER NOT NULL,
 device TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL,
 followup INTEGER NOT NULL DEFAULT 0,
 at INTEGER NOT NULL,
 ready INTEGER NOT NULL,
 state TEXT NOT NULL,
 tries INTEGER NOT NULL DEFAULT 0,
 UNIQUE(device,source)
);
CREATE INDEX IF NOT EXISTS push_due ON push_jobs(state,ready);
CREATE INDEX IF NOT EXISTS push_in_flight ON push_jobs(device) WHERE state='working';
CREATE INDEX IF NOT EXISTS push_by_date ON push_jobs(at);
CREATE INDEX IF NOT EXISTS push_by_item ON push_jobs(rid);
CREATE INDEX IF NOT EXISTS push_sources ON queue(at) WHERE kind='dm';
CREATE TRIGGER IF NOT EXISTS cancel_old_alerts AFTER UPDATE OF version ON reminders
BEGIN
 DELETE FROM push_jobs WHERE rid=NEW.id AND version<>NEW.version;
END;

-- Short-lived delivery receipts survive an edit or Done. Removing an
-- account erases its receipts. Never insert content, identity or a provider SID.
CREATE TABLE IF NOT EXISTS delivery_log (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  uid TEXT NOT NULL REFERENCES members(uid) ON DELETE CASCADE,
  job TEXT UNIQUE NOT NULL,
  kind TEXT NOT NULL,
  due INTEGER NOT NULL,
  at INTEGER NOT NULL,
  tries INTEGER NOT NULL,
  state TEXT NOT NULL,
  outcome TEXT NOT NULL,
  changed INTEGER NOT NULL,
  reviewed INTEGER,
  poll INTEGER
);
CREATE INDEX IF NOT EXISTS log_age ON delivery_log(at);
CREATE INDEX IF NOT EXISTS log_member ON delivery_log(uid);
CREATE INDEX IF NOT EXISTS log_failures ON delivery_log(outcome,reviewed,seq);
CREATE INDEX IF NOT EXISTS log_poll ON delivery_log(poll) WHERE poll IS NOT NULL;

CREATE TABLE IF NOT EXISTS drafts (
  id TEXT PRIMARY KEY,
  uid TEXT REFERENCES members ON DELETE CASCADE,
  body TEXT NOT NULL,
  expires INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS drafts_user ON drafts(uid,expires);

CREATE TABLE IF NOT EXISTS hits (
  uid TEXT NOT NULL,
  kind TEXT NOT NULL,
  at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS quotas ON hits(uid,kind,at);

CREATE TABLE IF NOT EXISTS counts (
  day INTEGER,
  name TEXT,
  n INTEGER,
  PRIMARY KEY(day,name)
);

CREATE TABLE IF NOT EXISTS handled (
  tag TEXT PRIMARY KEY,
  expire INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS erase_phone (
  uid TEXT PRIMARY KEY,
  requested INTEGER
);

-- No profile or message body. Resolve an install received before the first DM.
-- A short negative marker prevents reordered events from undoing removal.
CREATE TABLE IF NOT EXISTS dm_installs (
  uid TEXT PRIMARY KEY,
  at INTEGER NOT NULL,
  usable INTEGER NOT NULL CHECK(usable IN (0,1)),
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS dm_install_expiry ON dm_installs(expires);

CREATE TABLE IF NOT EXISTS grants (
  uid TEXT PRIMARY KEY REFERENCES members(uid) ON DELETE CASCADE,
  at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS policy (
  k INTEGER PRIMARY KEY,
  rev INTEGER,
  config TEXT,
  changed INTEGER,
  via TEXT
);

CREATE TABLE IF NOT EXISTS revisions (
  rev INTEGER PRIMARY KEY,
  via TEXT,
  at INTEGER,
  touched TEXT
);

-- The original call_wait admission list now covers SMS too.
-- Recipient spacing is separate so it cannot block unrelated recipients.
CREATE TABLE IF NOT EXISTS recipient_wait (
  job TEXT PRIMARY KEY REFERENCES queue(job) ON DELETE CASCADE,
  until INTEGER NOT NULL
);
-- A new version, Done or removal drops its place automatically.
CREATE TABLE IF NOT EXISTS call_wait (
  job TEXT PRIMARY KEY REFERENCES queue(job) ON DELETE CASCADE,
  joined INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ready_voice ON queue(at) WHERE kind='call' AND state='waiting';

-- One row per opt-in. A date is claimed before sending so restarts never repeat a digest.
CREATE TABLE IF NOT EXISTS morning (
 uid TEXT PRIMARY KEY REFERENCES members(uid) ON DELETE CASCADE,
 hour INTEGER, sentDay TEXT, checked INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS morning_due ON morning(checked) WHERE hour IS NOT NULL;

-- Only the hash of the subscription credential is retained. The revision
-- guards against a stale browser tab revoking a replacement link.
CREATE TABLE IF NOT EXISTS calendar_feeds(
 uid TEXT PRIMARY KEY REFERENCES members(uid) ON DELETE CASCADE,
 digest TEXT NOT NULL UNIQUE,
 revision TEXT NOT NULL,
 titles INTEGER NOT NULL CHECK(titles IN (0,1)),
 created INTEGER NOT NULL
);
