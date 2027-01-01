'use strict'

// Deterministic phrases work offline as well. Unfamiliar phrasing can be
// normalized to these same typed primitives by the isolated AI service.
const { DateTime } = require('luxon')
const { check } = require('../shared/validation')
const { positions, firstOccurrence, allDays, business, validDate } = require('./recurrence')
const days = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
const months =
  'january february march april may june july august september october november december'.split(' ')
const numbers = 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ')
const ordinals = 'zero first second third fourth fifth'.split(' ')
function calendarDate(raw, ref) {
  const s = raw
    .trim()
    .replace(/(\d)(?:st|nd|rd|th)\b/g, '$1')
    .replace(/,/g, '')
  if (validDate(s)) return s
  if (s === 'tomorrow' || s === 'today')
    return ref.plus({ days: s === 'tomorrow' ? 1 : 0 }).toISODate()
  const m = /^([a-z]+) (\d\d?)(?: (\d{4}))?$/.exec(s)
  if (!m) return null
  const month = months.findIndex((n) => n === m[1] || n.slice(0, 3) === m[1]) + 1
  if (!month) return null
  const year =
    +m[3] || ref.year + (month < ref.month || (month === ref.month && +m[2] < ref.day) ? 1 : 0)
  const result = DateTime.fromObject({ year, month, day: +m[2] }, { zone: 'UTC' })
  check(result.isValid, 'That day does not exist.')
  return result.toISODate()
}
function parseClock(s) {
  if (!s) return null
  if (s === 'noon') return 720
  if (s === 'midnight') return 0
  const t = /^(\d\d?)(?::([0-5]\d))?\s*([ap]m)?$/.exec(s.trim())
  if (!t) return undefined
  const h = Number(t[1])
  check(t[3] ? h >= 1 && h <= 12 : h <= 23, 'Enter a valid time.')
  return (t[3] ? (h % 12) + (t[3] === 'pm' ? 12 : 0) : h) * 60 + Number(t[2] || 0)
}
function weekday(s) {
  const i = days.findIndex((d) => [d, d + 's', d.slice(0, 3)].includes(s))
  return i === -1 ? '' : String(i + 1)
}
function weekdayGroup(s) {
  const expr = s
    .replace(/^(?:every |on )/, '')
    .replace(/^the (?=weekend|weekdays)/, '')
    .trim()
  if (!expr || ['daily', 'day', 'days'].includes(expr)) return allDays
  if (/^(?:weekdays?|business days?|workdays?)$/.test(expr)) return business
  if (/^weekends?$/.test(expr)) return '67'
  if (/^(?:mwf|m w f)$/.test(expr)) return '135'
  const parts = expr.split(/(?:,?\s+(?:and|plus)\s+|,\s*|\/|\s+|\s*&\s*)/).filter(Boolean)
  const list = parts.map(weekday)
  if (!list.length || list.some((x) => !x)) return null
  return [...new Set(list)].sort().join('')
}
// Only a list of ordinals sharing one weekday is a single monthly rule.
function ordinalMask(input) {
  const parts = input
    .replace(/second[- ](?:to[- ])?last/g, 'penultimate')
    .split(/(?:,?\s+(?:and|&)\s+|,\s*|\s*&\s*)/)
    .map((s) => s.replace(/^the /, ''))
  if (parts.length < 2 || parts.length > 7) return 0
  let mask = 0
  for (const part of parts) {
    const n =
      part === 'last'
        ? -1
        : part === 'penultimate'
          ? -2
          : /^[1-5](?:st|nd|rd|th)$/.test(part)
            ? parseInt(part)
            : ordinals.indexOf(part)
    if (!n || (n === -1 && part !== 'last')) return 0
    const bit = 1 << positions.indexOf(n)
    if (mask & bit) return 0
    mask |= bit
  }
  return mask
}
function recurringIntent(s) {
  return (
    /\b(?:of|in) (?:the )?month\b/i.test(s) ||
    /\b(?:every|each|daily|weekly|monthly|biweekly|yearly|hourly|annually|weekdays|weekends|mondays|tuesdays|wednesdays|thursdays|fridays|saturdays|sundays|mwf|recurring|repeating|cada|tous|toutes)\b/i.test(
      s,
    ) ||
    /(?:\bmon\w*|\btue\w*|\bwed\w*|\bthu\w*|\bfri\w*|\bsat\w*|\bsun\w*)\s*[,/]\s*(?:mon|tue|wed|thu|fri|sat|sun)/i.test(
      s,
    )
  )
}
function advancedIntent(s) {
  return (
    recurringIntent(s) &&
    (/\b(?:until|through|ending|first|second|third|fourth|fifth|last|between|mwf|starting|completion|done|complete|other day|other month|\d+(?:st|nd|rd|th)? (?:days?|months?|hours?|hrs?|minutes?|weeks?|friday|monday|tuesday|sunday|wednesday|thursday|saturday)|(?:two|three|four|five|six|seven|eight|nine|ten|twelve) (?:hours?|days?|months?|minutes?)|except|per|twice|nightly)\b/i.test(
      s,
    ) ||
      /(?:days?|mon|tue|wed|thu|fri|sat|sun)[ ,/]+(?:and |plus |& )?(?:mon|tue|wed|thu|fri|sat|sun)/i.test(
        s,
      ))
  )
}
function parsePattern(input, zone, now) {
  let s = input
    .toLowerCase()
    .replace(/[.!]$/, '')
    .replace(/^each /, 'every ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!recurringIntent(s)) return null
  s = s
    .replace(/\b(?:each|every) (?:working|work) day\b/g, 'every weekday')
    .replace(/\bworking day\b/g, 'business day')
    .replace(/^monthly on (?:the )?/, 'every ')
    .replace(
      / (until|through|ending(?: on)?) (.+?) at (\d\d?(?::\d\d)?\s*[ap]m|noon|midnight|\d\d?:\d\d)$/,
      ' at $3 $1 $2',
    )
    .replace(/^every month on the (first|second|third|fourth|fifth|last) /, 'every $1 ')
    .replace(/^every other week on /, 'every 2 weeks on ')
  const ref = DateTime.fromMillis(now, { zone })
  let until = '',
    begin = ''
  const end = s.match(/\s+(?:until|through|ending(?: on)?) (.+)$/)
  if (end && !/^\d\d?(?::\d\d)?\s*[ap]m$|^\d\d?:\d\d$/.test(end[1])) {
    until = calendarDate(end[1], ref)
    if (!until) return null
    s = s.slice(0, end.index)
  }
  const from = s.match(/\s+(?:starting|beginning)(?: on)? (.+)$/)
  if (from) {
    begin = calendarDate(from[1], ref)
    if (!begin) return null
    s = s.slice(0, from.index)
  }
  s = s.replace(
    /\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve) (hours?|days?|minutes?|weeks?|months?)\b/g,
    (_, n, unit) => numbers.indexOf(n) + ' ' + unit,
  )
  const window = s.match(
    /^(?:(.+?) )?every (?:(\d+) )?(hours?|minutes?|mins?) (?:between|from) (.+?) (?:and|to|through|until) (\d\d?(?::\d\d)?\s*[ap]m|noon|midnight|\d\d?:\d\d)(?: (?:on )?(.+))?$/,
  )
  if (window) {
    const days = weekdayGroup(window[1] || window[6] || '')
    if (!days || (window[1] && window[6])) return null
    const step = Number(window[2] || 1) * (window[3][0] === 'h' ? 60 : 1)
    const start = parseClock(window[4]),
      end = parseClock(window[5])
    if (start == null || end == null) return null
    return firstOccurrence(
      { kind: 'window', days, step, start, end, until },
      zone,
      now,
      start,
      begin,
    )
  }
  const time = s.match(/(?: at | )(\d\d?(?::\d\d)?\s*[ap]m|noon|midnight|\d\d?:\d\d)$/)
  const hour = parseClock(time?.[1])
  if (time) s = s.slice(0, time.index)
  const schedule = (kind, step, days = '', initial = begin) =>
    firstOccurrence({ kind, step, days, until }, zone, now, hour, initial)
  const multi =
    /^(?:on )?(?:(?:every|the) )?(.+?) (business days?|weekdays?|days?|workdays?|[a-z]+?)(?: (?:of|in) (?:every|each|the) month| monthly)?$/.exec(
      s,
    )
  if (multi) {
    const mask = ordinalMask(multi[1])
    const group = weekdayGroup(multi[2])
    if (mask && group && group !== '67') return schedule('ordinals', mask, group)
  }
  const ordinal =
    /^(?:on )?(?:(?:every|the) )?(first|second|third|fourth|fifth|last|second[- ](?:to[- ])?last|penultimate|[1-5](?:st|nd|rd|th)) (business day|weekday|day|workday|[a-z]+?)(?: (?:of|in) (?:every|each|the) month| monthly)?$/.exec(
      s,
    )
  if (ordinal) {
    const day = weekdayGroup(ordinal[2])
    if (!day || day === '67') return null
    const n =
      ordinal[1] === 'last'
        ? -1
        : /last|penultimate/.test(ordinal[1])
          ? -2
          : parseInt(ordinal[1]) || ordinals.indexOf(ordinal[1])
    return schedule('month', n, day)
  }
  const complete =
    /^every (\d+) days? (?:after|from|once) (?:completion|(?:i )?(?:complete|finish)(?: it| the task)?|(?:i )?mark(?:ing)?(?: it| this| the reminder)? (?:as )?(?:done|complete|completed)|done)$/.exec(
      s,
    )
  if (complete) return schedule('done', +complete[1])
  const units = /^every (\d+|other) (days?|months?|hours?|minutes?|weeks?)$/.exec(s)
  if (units && !(units[2] === 'weeks' && +units[1] === 2 && !until && !begin)) {
    const n = units[1] === 'other' ? 2 : +units[1],
      unit = units[2][0]
    if (/hours?|minutes?/.test(units[2])) return schedule('minutes', n * (unit === 'h' ? 60 : 1))
    const kind = unit === 'm' ? 'months' : 'days',
      step = unit === 'w' ? 7 * n : n
    check(Number.isSafeInteger(n) && n > 0 && n <= 366, 'Choose a valid repeat interval.')
    return schedule(kind, step, '', begin || (!time ? ref.plus({ [kind]: step }).toISODate() : ''))
  }
  const weeks = s.match(/^(?:every (\d+) weeks? on|every (other)|every|weekly on|on) (.+)$/)
  const names = weeks?.[3] ?? s
  const group = weekdayGroup(names)
  if (
    group &&
    (until ||
      begin ||
      weeks?.[1] ||
      (group.length > 1 && ![allDays, business, '67'].includes(group)))
  ) {
    return schedule('weeks', weeks?.[2] ? 2 : Number(weeks?.[1] || 1), group)
  }
  return null
}
module.exports = {
  ordinalMask,
  calendarDate,
  parsePattern,
  parseClock,
  weekdayGroup,
  recurringIntent,
  advancedIntent,
}
