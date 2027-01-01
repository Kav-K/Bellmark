'use strict'

// A calendar client can read only UTC event times, and (by separate
// consent) the owner's notes. Never include jump links or delivery data.
const { setImmediate: yieldLoop } = require('node:timers/promises')
const { DAY, HOUR, MIN, ORIGIN } = require('../shared/constants')
const { id, hash } = require('../shared/crypto')
const { check, dict, validId } = require('../shared/validation')
const { nextAfter } = require('../reminders/time')

const calendarPath = /^\/calendar\/([A-Za-z0-9_-]{43})\.ics$/
function profile(p, uid) {
  const r = p.one('SELECT revision,titles,created FROM calendar_feeds WHERE uid=?', uid)
  return r ? { ...r, titles: !!r.titles } : null
}
function configure(p, uid, body) {
  dict(body, ['action', 'revision', 'titles', 'confirm'])
  p.access.guard(uid)
  check(
    body.confirm === true && ['create', 'rotate', 'revoke'].includes(body.action),
    'Confirm the calendar change.',
  )
  return p.tx(() => {
    const old = profile(p, uid)
    check(
      body.action === 'create'
        ? !old
        : old && validId(body.revision) && body.revision === old.revision,
      'This link changed. Refresh before editing it.',
      409,
    )
    if (body.action === 'revoke') {
      p.run('DELETE FROM calendar_feeds WHERE uid=?', uid)
      p.inc('calendar_revoked')
      return { subscription: null }
    }
    check(
      p.member(uid).installed && typeof body.titles === 'boolean',
      'Choose how to share your calendar.',
    )
    check(
      p.hit(uid, 'calendar-keys', 12, HOUR),
      'Please wait before replacing the calendar again.',
      429,
    )
    const token = id(32)
    p.run(
      'INSERT INTO calendar_feeds VALUES(?,?,?,?,?) ON CONFLICT(uid) DO UPDATE SET digest=excluded.digest,revision=excluded.revision,titles=excluded.titles,created=excluded.created',
      uid,
      hash(token),
      id(),
      +body.titles,
      p.clock(),
    )
    p.inc('calendar_' + body.action)
    return { subscription: profile(p, uid), url: ORIGIN + '/calendar/' + token + '.ics' }
  })
}
function escapeText(value) {
  return String(value)
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/[;,]/g, (x) => '\\' + x)
    .replace(/[\x00-\x1f\x7f]/g, '')
}
// RFC 5545 section 3.1 counts encoded octets, including continuation spaces.
function fold(line) {
  if (Buffer.byteLength(line) <= 75) return line
  let out = '',
    used = 0
  for (const ch of line) {
    const n = Buffer.byteLength(ch)
    if (used + n > 75) {
      out += '\r\n '
      used = 1
    }
    out += ch
    used += n
  }
  return out
}
const utc = (ms) =>
  new Date(ms)
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '')
function identify(p, digest) {
  const row = p.one(
    'SELECT f.uid,f.titles,f.revision,f.created FROM calendar_feeds f JOIN account_access a ON f.uid=a.uid JOIN members m ON m.uid=f.uid WHERE f.digest=? AND a.suspended=0 AND m.installed=1',
    digest,
  )
  check(row, 'No calendar found.', 404)
  return row
}
// Materialize actual occurrences rather than guessing how another client's
// recurrence engine would handle snoozes, DST and completion-based rules.
// Round-robin expansion always gives every series its next event.
async function serialize(p, feed, rows, now) {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Bellmark//Reminders//EN',
    'CALSCALE:GREGORIAN',
    'X-WR-CALNAME:Bellmark',
    'X-PUBLISHED-TTL:PT1H',
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
  ]
  const series = rows.map((r) => {
    const summary = feed.titles ? p.details(r).note : 'Reminder'
    let at = r.due
    if (at < now - DAY) at = r.next == null ? null : nextAfter(r, now - 1)
    return { r, at, line: fold('SUMMARY:' + escapeText(summary)) }
  })
  let count = 0,
    bytes = 0
  const stamp = utc(now)
  const until = now + 93 * DAY
  for (let i = 0; i < 360; i++) {
    let added = 0
    for (const s of series) {
      const { r, at, line } = s
      if (at == null || (i && at > until)) continue
      const uid = hash(feed.revision + '/' + r.id + '/' + (r.rule === 'once' ? 'single' : at))
      const event = [
        'BEGIN:VEVENT',
        'UID:' + uid + '@remind.kaveenk.com',
        'DTSTAMP:' + stamp,
        'SEQUENCE:' + r.version,
        'DTSTART:' + utc(at),
        'DTEND:' + utc(at + 10 * MIN),
        line,
        'CLASS:PRIVATE',
        'TRANSP:TRANSPARENT',
        'END:VEVENT',
      ].join('\r\n')
      lines.push(event)
      added++
      count++
      bytes += Buffer.byteLength(event)
      if (count % 32 === 0) await yieldLoop()
      s.at = r.next == null ? null : nextAfter(r, at)
    }
    if (!added || count >= 4500 || bytes > 2800000) break
  }
  lines.push('END:VCALENDAR', '')
  return Buffer.from(lines.join('\r\n'), 'utf8')
}
function calendarService(p) {
  let inFlight = 0
  const read = (uid) =>
    p.all('SELECT * FROM reminders WHERE uid=? AND erase>? ORDER BY due,id', uid, p.clock())
  const etag = (feed, rows, now) =>
    'W/"' +
    hash(
      JSON.stringify([
        feed.revision,
        Math.floor(now / HOUR),
        rows.map((x) => [x.id, x.version, x.due]),
      ]),
    ) +
    '"'
  return async (req, res, token) => {
    check(['GET', 'HEAD'].includes(req.method), 'Read only.', 405)
    const digest = hash(token),
      feed = identify(p, digest),
      now = p.clock()
    check(p.hit(feed.uid, 'calendar-read', 120, HOUR), 'Please wait to refresh.', 429)
    const rows = read(feed.uid),
      tag = etag(feed, rows, now)
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8')
    res.setHeader('Content-Disposition', 'inline; filename="Bellmark.ics"')
    res.setHeader('ETag', tag)
    if (req.headers['if-none-match'] === tag) {
      res.statusCode = 304
      return res.end()
    }
    if (req.method === 'HEAD') return res.end()
    check(inFlight < 4, 'Calendar busy.', 503)
    inFlight++
    try {
      const raw = await serialize(p, feed, rows, now)
      const current = identify(p, digest)
      check(
        current.revision === feed.revision && etag(current, read(feed.uid), now) === tag,
        'Calendar changed. Try again.',
        503,
      )
      res.setHeader('Content-Length', raw.length)
      res.end(raw)
    } finally {
      inFlight--
    }
  }
}
module.exports = { profile, configure, calendarPath, calendarService, escapeText, fold }
