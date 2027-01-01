'use strict'
const { DT, nextAfter } = require('./time')
const { MIN, DAY, ORIGIN } = require('../shared/constants')
const { plain, clip, row, btn, link, response, secure } = require('../discord/components')
const { id } = require('../shared/crypto')
const { card, colors, relative } = require('../discord/embeds')

// The briefing is computed locally. It uses no model, phone service or original chat text.
function morningItems(p, uid, now, zone) {
  const local = DT(now, zone)
  const end = local.plus({ days: 1 }).startOf('day').ts
  const items = []
  const list = p.all(
    'SELECT * FROM reminders WHERE uid=? AND due<? AND erase>? ORDER BY due,id',
    uid,
    end,
    now,
  )
  for (const r of list) {
    const at = r.due
    let occurrence = at,
      later = 0,
      firstLater
    // Summarize an hourly/windowed series once, even if the day is long.
    if (r.rule !== 'once') {
      occurrence = nextAfter(r, Math.max(now - 1, at))
      firstLater = occurrence
      while (occurrence != null && occurrence < end && later < 25) {
        later++
        occurrence = nextAfter(r, occurrence)
      }
    }
    const priorDay = at < local.startOf('day').ts
    const useLater = priorDay && later && r.rule !== 'once'
    items.push({
      at: useLater ? firstLater : at,
      overdue: !useLater && at < now,
      later: useLater ? later - 1 : later,
      note: p.details(r).note,
      important: r.important,
      rule: r.rule,
      id: r.id,
      version: r.version,
    })
  }
  return items.sort((a, b) => Number(b.overdue) - Number(a.overdue) || a.at - b.at)
}
function digest(items, local, index = 0, preview = false) {
  const here = (at) => DT(at, local.zoneName).setLocale('en-US')
  const waiting = items.filter((m) => m.overdue),
    upcoming = items.filter((m) => !m.overdue)
  const pages = Math.max(1, Math.ceil(items.length / 10))
  const page = Math.min(pages - 1, Math.max(0, parseInt(index) || 0))
  // Keep today's priorities visible when yesterday has a long backlog.
  const ordered = [
    ...upcoming.slice(0, Math.max(7, 10 - Math.min(waiting.length, 3))),
    ...waiting,
    ...upcoming.slice(Math.max(7, 10 - Math.min(waiting.length, 3))),
  ]
  const slice = ordered.slice(page * 10, page * 10 + 10).sort((a, b) => a.at - b.at)
  const groups = new Map()
  for (const m of slice) {
    const time = here(m.at)
    const group = m.overdue
      ? 'Still open'
      : time.hour < 12
        ? 'Morning'
        : time.hour < 17
          ? 'Afternoon'
          : 'Evening'
    const clock =
      time.toISODate() !== local.toISODate() ? time.toFormat('LLL d') : time.toFormat('h:mm a')
    const line =
      '`' +
      clock +
      '`  ' +
      (m.important ? '🔔 ' : '') +
      clip(plain(m.note), 96) +
      (m.later ? '  ·  +' + m.later + ' later' : '')
    if (!groups.has(group)) groups.set(group, [])
    groups.get(group).push(line)
  }
  const sections = [...groups].map(([period, lines]) => period + '\n' + lines.join('\n'))
  const more = items.length - (page + 1) * 10
  if (more > 0) sections.push(more + ' more · Open the next page')
  const first = upcoming[0]
  const title = items.length
    ? first
      ? 'Next ' + relative(first.at)
      : 'Nothing else scheduled today'
    : 'You’re all caught up.'
  const count = [
    upcoming.length + ' ahead',
    waiting.length && waiting.length + ' open',
    local.zoneName,
    pages > 1 && 'Page ' + (page + 1) + ' of ' + pages,
  ]
    .filter(Boolean)
    .join('  ·  ')
  const summary = card(
    (preview ? 'Today' : 'Good morning') +
      '  ·  ' +
      local.setLocale('en-US').toFormat('ccc, LLLL d'),
    colors.calendar,
    [title, ...sections].join('\n\n'),
    count,
  )
  const controls = []
  if (slice.length && slice.every((m) => m.id)) {
    controls.push(
      row({
        type: 3,
        custom_id: 'choose',
        placeholder: 'Choose a reminder to manage',
        options: slice.map((m) => ({
          label: clip(m.note, 95),
          value: m.id + ':' + m.version,
          description: (m.overdue ? 'Open · ' : '') + here(m.at).toFormat('ccc, LLL d · h:mm a'),
        })),
      }),
    )
  }
  controls.push(
    row(
      page === 0 && btn('New reminder', 'new', 1),
      page > 0 && btn('Previous', 'today:' + (page - 1)),
      more > 0 && btn('Next', 'today:' + (page + 1), 1),
      btn('Refresh', 'today:' + page),
      btn('My reminders', 'list:0'),
      link('Calendar', ORIGIN + '/app'),
    ),
  )
  return { embeds: [summary], components: controls, allowed_mentions: secure }
}
function today(p, uid, page = 0) {
  const { zone, enabled } = p.member(uid)
  if (!zone) return response('Set a time zone with /setup first.')
  const now = p.clock()
  const b = digest(morningItems(p, uid, now, zone), DT(now, zone), page, true)
  const card = b.embeds[0]
  if (!enabled) card.footer.text = 'Paused  ·  ' + card.footer.text
  return response(card.author.name + '\n' + card.description, b.components, card)
}
// Read each preference immediately before claiming it. A pending Discord request
// can last long enough for other people to change their hour or unsubscribe.
// Select and advance a single indexed row synchronously before the first await.
async function mornings(p, discord, running = () => true) {
  if (!discord.briefing) return
  // Two workers, six sends each per 1.5 s tick. Leave capacity for due reminders.
  // Skip empty days without using the send budget, but bound database work too.
  let sent = 0
  for (let checked = 0; checked < 32 && sent < 6; checked++) {
    if (!running() || !discord.status().connected) return
    const now = p.clock()
    const pref = p.one(
      'SELECT * FROM morning WHERE hour IS NOT NULL AND checked<=? ORDER BY checked,rowid LIMIT 1',
      now,
    )
    if (!pref) return
    const { uid, hour } = pref
    try {
      const m = p.member(uid)
      if (!m.zone || !m.installed || !m.enabled) {
        p.run('UPDATE morning SET checked=? WHERE uid=?', now + 5 * MIN, uid)
        continue
      }
      const local = DT(p.clock(), m.zone),
        day = local.toISODate()
      const start = local.startOf('day').set({ hour })
      const next = start.ts > local.ts ? start.ts : start.plus({ days: 1 }).ts
      p.run('UPDATE morning SET checked=? WHERE uid=?', next, uid)
      if (pref.sentDay === day || local.hour !== hour) continue
      const entries = morningItems(p, uid, local.ts, m.zone)
      if (!entries.length) continue
      const l = p.policy().limits
      if (
        !p.hit(uid, 'dm', l.dm - 1, DAY, false) ||
        !p.hit(uid, 'dm', l.dmburst - 1, 10 * MIN, false)
      ) {
        p.delivery.record({ uid, kind: 'briefing', tries: 0 }, 'limit')
        p.inc('briefing_limited')
        continue
      }
      if (
        !p.run(
          'UPDATE morning SET sentDay=? WHERE uid=? AND hour=? AND sentDay IS NOT ?',
          day,
          uid,
          hour,
          day,
        ).changes
      )
        continue
      p.hit(uid, 'dm', l.dm)
      sent++
      const ok = () => {
        const current = p.member(uid)
        return (
          current.enabled &&
          current.briefing === hour &&
          current.installed &&
          current.zone === m.zone &&
          DT(p.clock(), m.zone).toISODate() === day &&
          DT(p.clock(), m.zone).hour === hour &&
          entries.every((e) => p.read(uid, e.id, e.version))
        )
      }
      const delivered = await discord.briefing(
        uid,
        digest(entries, local),
        id(),
        ok,
        local.plus({ days: 1 }).startOf('day').ts,
      )
      p.delivery.record({ uid, kind: 'briefing' }, delivered === false ? 'off' : 'sent')
      p.inc(delivered === false ? 'briefing_skipped' : 'briefing_sent')
    } catch {
      p.delivery.record({ uid, kind: 'briefing' }, 'failed')
      p.inc('briefing_error')
    }
  }
}
module.exports = { mornings, morningItems, digest, today }
