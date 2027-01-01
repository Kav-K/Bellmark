'use strict'

// Discord renders relative times on the viewer’s device. Keep the exact
// saved wall clock alongside them, especially at midnight and DST folds.
const { repeatLabel } = require('../reminders/time')
const { clockInfo } = require('../reminders/interpretation')

const colors = {
  schedule: 0x27ab91,
  due: 0xf3aa42,
  important: 0xf27750,
  cancel: 0xdd645f,
  restored: 0x55b887,
  review: 0x8e8ce8,
  calendar: 0x5c9fdb,
}
const plain = (t) => t.replace(/([\\*~|_>\x60#\[\]<])/g, '\\$1').replace(/@/g, '@\u200b')
const clip = (s, max) =>
  s.length <= max ? s : s.slice(0, max - 1).replace(/[\ud800-\udbff]$/, '') + '…'
const join = (...parts) => parts.filter(Boolean).join('  ·  ')
const relative = (at) => '<t:' + Math.floor(at / 1000) + ':R>'
const date = (at) => '<t:' + Math.floor(at / 1000) + ':f>'
const repeat = (m) => m.rule !== 'once' && repeatLabel(m.rule)
const card = (label, color, description, footer) => ({
  author: { name: label },
  color,
  ...(description && { description }),
  ...(footer && { footer: { text: footer } }),
})

function schedule(m, heading, { tone, zone = m.zone, notices = [], footer, next = false } = {}) {
  const local = clockInfo(m.due, zone)
  const label = join(
    heading,
    m.important && !heading.includes('Important') && 'Important',
    repeat(m),
  )
  const note = plain(m.note)
  const lines = [
    note.length > 256 && note,
    local.clock + '   ·   ' + relative(m.due),
    local.date,
    local.hint,
    next && m.next && 'Next  ' + date(m.next),
    ...notices.map((n) => n.replace(/\*\*/g, '')),
  ]
  return {
    ...card(
      label,
      tone || (m.important ? colors.important : colors.schedule),
      lines.filter(Boolean).join('\n'),
      footer,
    ),
    ...(note.length <= 256 && { title: note }),
  }
}

function agenda(items, { total, page, pages, now, paused, removed, title }) {
  const overdue = items.some((m) => m.due <= now)
  const label = join(
    removed ? 'Recently removed' : title || 'My reminders',
    total + (removed ? '' : ' active'),
    paused && 'Delivery paused',
  )
  const tone = removed
    ? colors.restored
    : paused
      ? colors.cancel
      : overdue
        ? colors.due
        : colors.schedule
  const fields = items.map((m, i) => {
    const status = removed
      ? { series: 'Series cancelled', cancel: 'Cancelled', done: 'Done' }[m.undoKind]
      : m.due <= now && 'Due'
    const issue =
      !removed &&
      ['failed', 'missed', 'paused', 'limit', 'blocked'].includes(m.state.dm) &&
      'DM ' + m.state.dm
    const mark = m.important ? '  🔔' : ''
    const name = String(i + 1) + '.  ' + clip(plain(m.note), 220) + mark
    const time = removed ? 'Undo expires ' + relative(m.undoUntil) : relative(m.due)
    return {
      name,
      value:
        join(status, date(m.due), removed ? null : time, repeat(m), issue) +
        (removed ? '\n' + time : ''),
    }
  })
  const footer = pages > 1 ? 'Page ' + (page + 1) + ' of ' + pages : null
  if (removed) return { ...card(label, tone, null, footer), fields }
  const text = fields.map((f) => f.name + '\n' + f.value).join('\n\n')
  return card(label, tone, text, footer)
}

// A card may have an equivalent plain response for guilds without Embed
// Links. Only the selected representation goes to Discord, including PATCH.
function present(result, textOnly) {
  const { type, data, embed } = result
  if (type === 4 && textOnly && data.embeds?.length) {
    const body = [
      data.content,
      ...data.embeds.flatMap((e) => e.fields.map((f) => '**' + f.name + '**\n' + f.value)),
    ]
      .filter(Boolean)
      .join('\n')
    // Never put an Apply button below a partial plan.
    if (body.length > 2000)
      return {
        type,
        data: {
          ...data,
          embeds: [],
          components: [],
          content: 'This preview needs embeds. Use a smaller selection or open /manage in a DM.',
        },
      }
    return { type, data: { ...data, embeds: [], content: body } }
  }
  if (type !== 4 || !embed || textOnly) return { type, data }
  return { type, data: { ...data, content: '', embeds: [embed] } }
}

const testDM = () => ({
  embeds: [
    card(
      '✓  DMs connected',
      colors.schedule,
      'Your reminders arrive here. Send “remind” to make one, or “refresh” if a command is outdated.',
    ),
  ],
})
module.exports = { colors, card, schedule, plain, clip, relative, agenda, present, testDM }
