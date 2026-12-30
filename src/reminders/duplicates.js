'use strict'
const { preview } = require('./interpretation')
const { sourceUrl } = require('../discord/links')
const { MIN } = require('../shared/constants')

// Compare only the owner's reminders. Keep numbers, diacritics and negations.
// Different linked messages are different tasks even if they have the default title.
function key(note) {
  return String(note || '')
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/^please\s+|^remind me to\s+/, '')
    .replace(/[.!?,]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}
function matching(list, item, except) {
  const note = key(item.note)
  return list.find(
    (m) =>
      m.id !== except &&
      Math.abs(m.due - item.due) <= 10 * MIN &&
      (m.jump || item.jump ? m.jump === item.jump : note && key(m.note) === note),
  )
}
function duplicate(p, uid, input, src, except) {
  const zone = p.member(uid).zone
  const time = preview(input.when, zone, input.rule || 'once', p.clock())
  const other = matching(
    p.list(uid),
    { note: input.note, due: time.due, jump: sourceUrl(src) },
    except,
  )
  if (other) return { other, time }
}
module.exports = { matching, duplicate }
