'use strict'
const { DT, nextAfter } = require('./time')
const { MIN, DAY, ORIGIN } = require('../shared/constants')
const { plain, clip, row, btn, link } = require('../discord/components')
const { id } = require('../shared/crypto')
const { card, colors, relative } = require('../discord/embeds')

// The briefing is computed locally. It uses no model, phone service or original chat text.
function morningItems(p, uid, now, zone) {
  const end = DT(now, zone).plus({ days: 1 }).startOf('day').ts
  const items = []
  for (const r of p.all(
    'SELECT * FROM reminders WHERE uid=? AND due<? ORDER BY due,id',
    uid,
    end,
  )) {
    const at = r.due >= now ? r.due : r.rule === 'once' ? null : nextAfter(r, now - 1)
    if (at == null || at < now || at >= end) continue
    items.push({
      at,
      note: p.details(r).note,
      important: r.important,
      rule: r.rule,
      id: r.id,
      version: r.version,
    })
  }
  return items.sort((a, b) => a.at - b.at)
}
function digest(items, local) {
  const lines = []
  for (const m of items.slice(0, 10))
    lines.push(
      '**' +
        DT(m.at, local.zoneName).setLocale('en-US').toFormat('h:mm a') +
        '**  ' +
        (m.important ? '🔔 ' : '') +
        clip(plain(m.note), 108) +
        (m.rule === 'hourly' ? ' · hourly' : ''),
    )
  if (items.length > 10) lines.push('And ' + (items.length - 10) + ' more in your calendar.')
  const summary = card(
    'Good morning  ·  ' + local.setLocale('en-US').toFormat('cccc, LLLL d'),
    colors.calendar,
    lines.join('\n'),
    items.length +
      ' upcoming reminder' +
      (items.length === 1 ? '' : 's') +
      '  ·  ' +
      local.zoneName,
  )
  return {
    embeds: [
      {
        ...summary,
        title: 'Your day ahead',
        description:
          (items.length ? 'First reminder ' + relative(items[0].at) + '\n\n' : '') +
          summary.description,
      },
    ],
    components: [
      row(
        btn('My reminders', 'list:0', 1),
        link('Open calendar', ORIGIN + '/app'),
        link('Settings', ORIGIN + '/app#settings'),
      ),
    ],
  }
}
async function mornings(p, discord) {
  if (!discord.briefing || !discord.status().connected) return
  const now = p.clock()
  // Work in small batches. Schedule the next check by local date, including clock changes.
  const due = p.all(
    'SELECT * FROM morning WHERE hour IS NOT NULL AND checked<=? ORDER BY checked LIMIT 32',
    now,
  )
  for (const pref of due) {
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
      p.inc(delivered === false ? 'briefing_skipped' : 'briefing_sent')
    } catch {
      p.inc('briefing_error')
    }
  }
}
module.exports = { mornings, morningItems, digest }
