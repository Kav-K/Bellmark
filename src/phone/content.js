'use strict'

// The scheduler supplies a typed occurrence, never an arbitrary SMS body.
// The final text is assembled in memory after a consent check.
const { sourceUrl } = require('../discord/links')
const { advanced, unpack } = require('../reminders/recurrence')
const { DT, options, zone } = require('../reminders/time')
const { check, dict, text } = require('../shared/validation')

const MAX_PARTS = 6
const footer = 'HELP for help. STOP to unsubscribe.'
const basic = new Set(
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà',
)
const extension = new Set('^{}\\[~]|€\f')

// GSM extension characters take two septets. For Unicode, count UTF-16
// units, leaving room at a boundary for a whole surrogate pair.
function smsParts(body) {
  check(typeof body === 'string' && body.length && body.length <= 1600 && body.isWellFormed())
  const symbols = Array.from(body)
  const gsm = symbols.every((ch) => basic.has(ch) || extension.has(ch))
  const units = symbols.map((ch) => (gsm ? (extension.has(ch) ? 2 : 1) : ch.length))
  if (units.reduce((a, b) => a + b, 0) <= (gsm ? 160 : 70)) return 1
  const capacity = gsm ? 153 : 67
  let parts = 1,
    size = 0
  for (const n of units) {
    if (size + n > capacity) {
      parts++
      size = 0
    }
    size += n
  }
  return parts
}

// A notes-only approval does not include links or phone numbers. Prefer
// the ordinary alert whenever text could be interpreted as either.
function plainNote(detail) {
  if (!detail || Object.hasOwn(detail, 'src') || typeof detail.note !== 'string') return false
  const note = detail.note.normalize('NFKC').replace(/\p{Cf}/gu, '')
  return (
    !/[@\/\\:。｡]|\.[\p{L}\p{N}]|www\.|\b(?:tel|mailto|sms)\b/iu.test(note) &&
    (note.match(/\p{N}/gu) || []).length < 7
  )
}

function detailedText(detail, at) {
  check(Number.isSafeInteger(at) && detail && typeof detail.important === 'boolean')
  const label = detail.important ? 'Important ' : ''
  if (Object.hasOwn(detail, 'src')) {
    dict(detail, ['src', 'important'])
    dict(detail.src, ['guild', 'channel', 'message'])
    // Use Discord's canonical URL on a line of its own. Never embed the
    // contents of the selected message, a user-supplied URL or a login token.
    const link = sourceUrl(detail.src)
    check(link)
    return 'Bellmark: ' + label + 'message\n' + link + '\n' + footer
  }
  dict(detail, ['note', 'zone', 'rule', 'important'])
  check(
    typeof detail.rule === 'string' &&
      (Object.hasOwn(options, detail.rule) || !!unpack(detail.rule)),
  )
  const note = text(detail.note, 240)
  const local = DT(at, zone(detail.zone)).setLocale('en-US')
  check(local.isValid)
  const date = local.toFormat('ccc, LLL d, yyyy h:mm' + (local.second ? ':ss' : '') + ' a ZZZZ')
  const repeat =
    detail.rule === 'once'
      ? ''
      : ' - ' + (advanced(detail.rule) ? 'Recurring' : options[detail.rule])
  return 'Bellmark: ' + label + 'Reminder\n' + note + '\n' + date + repeat + '\n' + footer
}
module.exports = { detailedText, smsParts, MAX_PARTS, plainNote }
