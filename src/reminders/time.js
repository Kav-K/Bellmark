'use strict'

// Parse wall-clock input and advance recurring reminders in the saved IANA time zone.

const { DAY, HOUR, MIN } = require('../shared/constants')
const { check, text } = require('../shared/validation')

const { DateTime, IANAZone } = require('luxon')
const chrono = require('chrono-node')
const { advanced, describeRule, unpack, nextAdvanced, within } = require('./recurrence')
const { parsePattern } = require('./patterns')
const { wallClock } = require('./wall-clock')
const { sourceClock } = require('./zone-input')
const localZones = [
  'UTC',
  'America/Toronto',
  'America/Vancouver',
  'America/New_York',
  'America/Chicago',
  'America/Los_Angeles',
  'Europe/London',
  'Asia/Kolkata',
  'Asia/Tokyo',
  'Australia/Sydney',
]
const zones = [...new Set([...localZones, ...Intl.supportedValuesOf('timeZone')])]
const shortcuts = {
  eastern: 'America/Toronto',
  pacific: 'America/Los_Angeles',
  central: 'America/Chicago',
  mountain: 'America/Denver',
  et: 'America/Toronto',
  pt: 'America/Los_Angeles',
  gmt: 'UTC',
}
function zone(input) {
  const z = text(input, 65).replace(/ /g, '_')
  const found = Object.hasOwn(shortcuts, z.toLowerCase())
    ? shortcuts[z.toLowerCase()]
    : zones.find(
        (t) =>
          t.toLowerCase() === z.toLowerCase() ||
          t.toLowerCase().split('/').at(-1) === z.toLowerCase(),
      )
  if (found) return found
  check(
    /^[A-Za-z_+-]+(?:\/[A-Za-z_0-9+-]+){1,2}$/.test(z) && IANAZone.isValidZone(z),
    'Choose your time zone, for example America/Toronto or Europe/London.',
  )
  return z
}
const options = {
  once: 'Once',
  daily: 'Every day',
  weekdays: 'Weekdays',
  weekends: 'Weekends',
  weekly: 'Every week',
  biweekly: 'Every two weeks',
  monthly: 'Every month',
  yearly: 'Every year',
  hourly: 'Every hour',
}
function repeatLabel(rule) {
  if (advanced(rule)) return describeRule(rule)
  check(Object.hasOwn(options, rule), 'Unknown repeat pattern.')
  return options[rule]
}
function typedPattern(value, z, now) {
  if (!z) return null
  const t = parsePattern(value, zone(z), now)
  if (!t) return null
  const d = DT(bounds(t.due, now), t.zone)
  return {
    ...t,
    repeatLabel: describeRule(t.rule),
    fromPhrase: true,
    label: d.setLocale('en-US').toFormat('ccc, LLL d, yyyy · h:mm a ZZZZ'),
    ambiguous: d.getPossibleOffsets().length > 1,
  }
}
const rel =
  /^(?:in )?(?:(?:\d+(?:\.\d+)?|a|an|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|sixty|half an?)\s*(?:hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\s*(?:and )?){1,3}(?:from now|later)?$/i
function delayMinutes(value) {
  let raw = value
    .trim()
    .toLowerCase()
    .replace(/^(?:in\s+)/, '')
    .replace(/\s+(?:from now|later)$/, '')
    .replace(/\band\b/g, ' ')
    .replace(/half an? hour/, '30m')
    .replace(/(\d)([a-z]+)/g, '$1$2 ')
  if (!rel.test(value)) return null
  const parts = raw.matchAll(
    /(\d+(?:\.\d+)?|[a-z]+)\s*(hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\b/g,
  )
  const nums = {
    a: 1,
    an: 1,
    one: 1,
    two: 2,
    three: 3,
    four: 4,
    five: 5,
    six: 6,
    seven: 7,
    eight: 8,
    nine: 9,
    ten: 10,
    eleven: 11,
    twelve: 12,
    fifteen: 15,
    twenty: 20,
    thirty: 30,
    forty: 40,
    sixty: 60,
  }
  let total = 0,
    n = 0
  for (const [, num, unit] of parts) {
    n++
    total += (nums[num] ?? Number(num)) * { s: 1 / 60, h: 60, m: 1 }[unit[0]]
  }
  return n && Number.isFinite(total) ? total : null
}
function asLocal(fields, z, strict = true, after = -Infinity) {
  const dt = DateTime.fromObject(fields, { zone: z })
  check(dt.isValid, 'That date or time does not exist.')
  if (strict)
    check(
      dt.year === fields.year &&
        dt.month === fields.month &&
        dt.hour === fields.hour &&
        dt.minute === fields.minute &&
        dt.day === fields.day,
      'That time is skipped by daylight saving. Choose another time.',
    )
  const possible = dt.getPossibleOffsets().sort((a, b) => a.ts - b.ts)
  // A wall clock can still be ahead in the second half of a repeated hour.
  return possible.find((d) => d.ts >= after + 15000) ?? possible[0]
}
function bounds(ms, now) {
  check(
    Number.isSafeInteger(ms) && ms >= now + 15000,
    'Choose a future time at least 15 seconds away.',
  )
  check(ms <= now + 3660 * DAY, 'Choose a date in the next ten years.')
  return ms
}
const DT = (ms, z) => DateTime.fromMillis(ms, { zone: z })
const WEEK = '(monday|tuesday|wednesday|thursday|friday|saturday|sunday)'
// Canonicalize only complete scheduling phrases. The reminder note is never rewritten.
function normalizePhrase(value) {
  const phrase = value
    .trim()
    .replace(/[.!]$/, '')
    .replace(/,?\s+please$/i, '')
    .trim()
    .replace(/^each\s+/i, 'every ')
  const halfHours =
    /^(?:in )?(an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\d+) (?:hours? and a half|and a half hours?)(?: from now| later)?$/i.exec(
      phrase,
    )
  if (halfHours) return halfHours[1] + 'h 30m'
  const ordinal = phrase.match(
    /^(?:on )?(?:the )?(\d{1,2}(?:st|nd|rd|th)|first|second|third|fourth|fifth) of (?:each|every) month\b(.*)$/i,
  )
  if (ordinal) {
    const spelled = ['first', 'second', 'third', 'fourth', 'fifth'].indexOf(
      ordinal[1].toLowerCase(),
    )
    const day = spelled < 0 ? ordinal[1] : spelled + 1
    return 'every month on the ' + day + ordinal[2]
  }
  const daily = phrase.match(/^every (morning|afternoon|evening|night)(?: at (.+))?$/i)
  if (daily) {
    const part = daily[1].toLowerCase()
    const guess = { morning: '9am', afternoon: '3pm', evening: '6pm', night: '9pm' }[part]
    const time = daily[2] || guess
    // “Every evening at 7” must not silently become a morning alert.
    if (/^(?:[1-9]|1[0-2])(?::\d\d)?$/.test(time))
      return 'every day at ' + time + (part === 'morning' ? 'am' : 'pm')
    return 'every day at ' + time
  }
  return phrase
}
function recurrenceInput(value, selected) {
  let expr = normalizePhrase(value),
    rule = selected || 'once'
  expr = expr.replace(/^every 2 weeks\b/i, 'every two weeks')
  check(Object.hasOwn(options, rule), 'Choose a supported repeat schedule.')
  const r = expr.match(
    new RegExp(
      '^(?:every (other )?' +
        WEEK +
        's?|(every (?:day|weekday|weekend|week|two weeks|other week|month|year|hour)|daily|weekdays|weekends|weekly|biweekly|monthly|yearly|hourly))\\b\\s*(.*)$',
      'i',
    ),
  )
  if (r) {
    const [, other, wd, plain, tail] = r
    const inferred = wd
      ? other
        ? 'biweekly'
        : 'weekly'
      : {
          'every day': 'daily',
          'every weekday': 'weekdays',
          'every weekend': 'weekends',
          'every week': 'weekly',
          'every two weeks': 'biweekly',
          'every other week': 'biweekly',
          'every month': 'monthly',
          'every year': 'yearly',
          'every hour': 'hourly',
        }[plain.toLowerCase()] || plain.toLowerCase()
    check(
      rule === 'once' || rule === inferred,
      'The repeat setting conflicts with the time you typed.',
    )
    rule = inferred
    expr = wd
      ? wd + ' ' + (tail || 'at 9am')
      : tail ||
        {
          hourly: 'in 1 hour',
          monthly: 'in 1 month',
          yearly: 'in 1 year',
          weekly: 'in 1 week',
          biweekly: 'in 2 weeks',
        }[rule] ||
        '9am'
  }
  return { expr, rule }
}
function localSchedule(value, z, ms, calendarZone = z) {
  const ref = DT(ms, calendarZone)
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value)
  const secondFold = value.endsWith(' [second]')
  if (secondFold) value = value.slice(0, -9)
  const iso = value.match(/^(\d{4})-(\d{2})-(\d{2})(?:T| (?:at )?)(\d{1,2}):(\d{2})(?::(\d{2}))?$/i)
  if (iso) {
    const [, year, month, day, hour, minute, second] = iso
    check(+hour < 24 && +minute < 60 && !(+second >= 60), 'Please use a valid time.')
    const dt = asLocal(
      {
        year: +year,
        month: +month,
        day: +day,
        hour: +hour,
        minute: +minute,
        second: Number(second || 0),
      },
      z,
    )
    if (!secondFold)
      return (
        dt
          .getPossibleOffsets()
          .sort((a, b) => a.ts - b.ts)
          .find((d) => d.ts >= ms + 15000) ?? dt
      )
    const choices = dt.getPossibleOffsets().sort((a, b) => a.ts - b.ts)
    check(choices.length === 2, 'That clock only occurs once. Choose the date again.')
    return choices[1]
  }
  check(!secondFold, 'Choose the date again.')
  const matched = wallClock(value, ref, (fields) => asLocal(fields, z, true, ms))
  if (matched) return matched
  value = value
    .replace(/^on /i, '')
    .replace(/^tmr(?:w)?\b/i, 'tomorrow')
    .replace(
      /^(\d+)\s*(days?|weeks?|d|w)(?: from now| later)?$/i,
      (_, n, u) => 'in ' + n + ' ' + (u.toLowerCase()[0] === 'd' ? 'days' : 'weeks'),
    )
  value = value.replace(/^(\d{1,2}(?::\d{2})?) (today|tomorrow)$/i, '$2 at $1')
  value = value.replace(/^(?:at )?quarter past (noon|midnight)$/i, (_, word) =>
    word.toLowerCase() === 'noon' ? '12:15pm' : '12:15am',
  )
  const base = Date.UTC(ref.year, ref.month - 1, ref.day, ref.hour, ref.minute, ref.second)
  // Parse a synthetic UTC wall clock first. Resolve its calendar fields in the user's
  // zone *on the requested date*, even if the offset changes between now and then.
  check(
    !/\b(?:last (?:week|month|year|night|weekend|monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?! (?:of|in) )|previous|yesterday|ago)\b/i.test(
      value,
    ),
    'Choose a future time.',
  )
  const vals = chrono.parse(value, { instant: new Date(base), timezone: 0 }, { forwardDate: true })
  const bad =
    'Try “in 20 minutes”, “next Friday at 4pm” or “2027-05-17 16:00”. Use your saved time zone.'
  check(vals.length === 1 && !vals[0].end, bad)
  const match = vals[0],
    c = match.start
  check(
    /^(?:at|on|by|in|this)?$/i.test(value.slice(0, match.index).trim()) &&
      !value.slice(match.index + match.text.length).trim(),
    bad,
  )
  check(
    !/(?:\b(?:gmt|utc|[a-z]{1,3}[ds]t)|[+-]\d\d:?\d\d|Z)$/i.test(
      value.replace(/\b(?:first|last|august)$/i, ''),
    ),
    bad,
  )
  const absolute =
    /(?:^|\s)(?:in |an? |one |two |three |\d+ )(?:\d+ )?(?:seconds?|minutes?|hours?|mins?|hrs?)\b/i.test(
      value,
    )
  if (c.isCertain('timezoneOffset') && absolute) {
    return DT(ms + (match.date().getTime() - base), z)
  }
  check(!c.isCertain('timezoneOffset') || c.get('timezoneOffset') === 0, bad)
  const hours =
    c.isCertain('hour') ||
    /\b(?:morning|evening|noon|midnight|afternoon|tonight|night|from now|later|next (?:week|month|year))\b/i.test(
      value,
    ) ||
    /^in /i.test(value)
  const fields = {
    year: c.get('year'),
    month: c.get('month'),
    day: c.get('day'),
    hour: hours && !dateOnly ? c.get('hour') : 9,
    minute: hours && !dateOnly ? c.get('minute') || 0 : 0,
    second: 0,
  }
  if (/\bmidnight$/i.test(value)) {
    fields.hour = 0
    fields.minute = 0
  }
  if (/\b(?:noon|midday)$/i.test(value)) {
    fields.hour = 12
    fields.minute = 0
  }
  check(fields.hour >= 0 && fields.hour < 24 && fields.minute >= 0 && fields.minute < 60, bad)
  let dt = asLocal(fields, z, true, ms)
  if (/^(?:today|tonight|this (?:morning|evening|afternoon|night))\b/i.test(value))
    check(dt.hasSame(ref, 'day'), 'That time has passed today. Pick a later time or tomorrow.')
  if (dt.ts <= ms && !c.isCertain('day') && !c.isCertain('month') && c.isCertain('weekday'))
    dt = dt.plus({ weeks: 1 })
  if (
    dt.ts <= ms &&
    !c.isCertain('day') &&
    !c.isCertain('weekday') &&
    !c.isCertain('month') &&
    c.isCertain('hour') &&
    !/today|tonight/i.test(value)
  )
    dt = dt.plus({ days: 1 })
  return dt
}
// A typed cadence is the explicit choice in the calendar. Keep the parser
// authoritative instead of teaching the browser a second scheduling grammar.
function previewTime(value, z, preferred, now) {
  const pattern = typedPattern(text(value, 110), z, now)
  if (pattern) return pattern
  const typed = recurrenceInput(text(value, 110), 'once').rule
  return {
    ...parseWhen(value, z, typed === 'once' ? preferred : typed, now),
    fromPhrase: typed !== 'once',
  }
}
function parseWhen(value, z, selected = 'once', now = Date.now()) {
  const input = text(value, 110)
  const pattern = typedPattern(input, z, now)
  if (pattern) {
    check(
      !selected || selected === 'once' || selected === pattern.rule || advanced(selected),
      'The repeat setting conflicts with the time you typed.',
    )
    return pattern
  }
  if (advanced(selected)) {
    const spec = unpack(selected)
    check(z, 'Set your time zone first.')
    const point = parseWhen(input, z, 'once', now)
    check(point.rule === 'once' && !point.sourceZone, 'For repeats, use your local time zone.')
    check(within(point.due, spec, z), 'Choose a time on or before the end date.')
    return { ...point, rule: selected, repeatLabel: describeRule(selected) }
  }
  const { expr, rule } = recurrenceInput(input, selected)
  const delay = delayMinutes(expr)
  if (!z && delay === null)
    check(false, 'Set your time zone first with /setup, or use a delay like “in 30 minutes”.')
  check(z || rule === 'once', 'Set your time zone with /setup before scheduling repeats.')
  z = zone(z || 'UTC')
  // Resolve the first matching ordinal, leaving clipping (e.g. the 31st)
  // to the anchored recurrence engine only after the first valid occurrence.
  const foreign = sourceClock(expr, zone)
  const ordinal =
    rule === 'monthly' &&
    expr.match(/^(?:on\s+)?(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?(?:\s+(?:at\s+)?(.+))?$/i)
  let dt
  if (foreign) {
    check(rule === 'once', 'For repeats, use a time in your saved time zone.')
    // Named calendar days refer to the saved calendar. A bare clock is
    // the next occurrence in the named region. Never guess a fixed offset.
    const calendarZone =
      /\b(?:today|tomorrow|tonight|next|this|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.test(
        foreign.expr,
      )
        ? z
        : foreign.sourceZone
    dt = localSchedule(foreign.expr, foreign.sourceZone, now, calendarZone)
    check(
      dt.getPossibleOffsets().length === 1,
      'That hour repeats in the requested time zone. Choose an exact local time.',
    )
    dt = dt.setZone(z)
  } else if (ordinal && (/^(?:on|the)\s/i.test(expr) || /\d(?:st|nd|rd|th)\b/i.test(expr))) {
    const day = Number(ordinal[1])
    check(day >= 1 && day <= 31, 'Choose a day between 1 and 31.')
    const timePart = ordinal[2] || '9am'
    check(
      /^(?:noon|midnight|\d{1,2}(?::\d{2})?\s*(?:am|pm)?)$/i.test(timePart),
      'Choose a time for your monthly reminder.',
    )
    const wall = localSchedule('tomorrow at ' + timePart, z, now)
    for (let i = 0; i <= 2; i++) {
      const first = DT(now, z).startOf('month').plus({ months: i })
      if (day > first.daysInMonth) continue
      const candidate = asLocal(
        { year: first.year, month: first.month, day, hour: wall.hour, minute: wall.minute },
        z,
      )
      if (candidate.ts >= now + 15000) {
        dt = candidate
        break
      }
    }
    check(dt, 'Choose a valid monthly date.')
  } else dt = delay === null ? localSchedule(expr, z, now) : DT(now + Math.round(delay * MIN), z)
  if (rule === 'weekdays' || rule === 'weekends') {
    while (rule === 'weekdays' ? dt.weekday > 5 : dt.weekday < 6) dt = dt.plus({ days: 1 })
  }
  const due = bounds(dt.ts, now)
  return {
    due,
    rule,
    zone: z,
    anchor: due,
    ...(foreign && { sourceZone: foreign.sourceZone }),
    // Only pure delays move with the clock while the editor is open.
    ...(delay !== null && due === now + Math.round(delay * MIN) ? { delayMs: due - now } : {}),
    label: dt
      .setLocale('en')
      .toFormat(
        dt.second && Math.abs(due - now) < 2 * MIN
          ? 'ccc, LLL d, yyyy · h:mm:ss a ZZZZ'
          : 'ccc, LLL d, yyyy · h:mm a ZZZZ',
      ),
    ambiguous: dt.getPossibleOffsets().length > 1,
  }
}
// Anchor each occurrence at the initial wall time. Never accumulate DST,
// month-end clipping or a snooze into the recurring schedule.
function nextAfter(row, after) {
  const { rule, anchor, zone: z } = row
  if (rule === 'once') return null
  if (advanced(rule)) return nextAdvanced(row, after)
  check(Object.hasOwn(options, rule) && Number.isSafeInteger(anchor), 'Invalid schedule.')
  if (after < anchor) return anchor
  if (rule === 'hourly') return anchor + (Math.floor((after - anchor) / HOUR) + 1) * HOUR
  const first = DT(anchor, z),
    ref = DT(after, z)
  const days = Math.round(
    (Date.UTC(ref.year, ref.month - 1, ref.day) -
      Date.UTC(first.year, first.month - 1, first.day)) /
      DAY,
  )
  const months = (ref.year - first.year) * 12 + ref.month - first.month
  let cursor =
    rule === 'yearly'
      ? ref.year - first.year
      : rule === 'monthly'
        ? months
        : rule === 'weekly'
          ? Math.floor(days / 7)
          : rule === 'biweekly'
            ? Math.floor(days / 14)
            : days
  for (let i = Math.max(cursor, 0); i <= Math.max(cursor, 0) + 9; i++) {
    const delta =
      rule === 'monthly'
        ? { months: i }
        : rule === 'yearly'
          ? { years: i }
          : { days: i * (rule === 'biweekly' ? 14 : rule === 'weekly' ? 7 : 1) }
    let dt = first.plus(delta)
    if ((rule === 'weekdays' && dt.weekday > 5) || (rule === 'weekends' && dt.weekday <= 5))
      continue
    if (dt.getPossibleOffsets().length > 1) {
      const fold = first.getPossibleOffsets().sort((a, b) => a.ts - b.ts)
      const later = fold.length === 2 && first.ts === fold[1].ts
      dt = dt.getPossibleOffsets().sort((a, b) => a.ts - b.ts)[later ? 1 : 0]
    }
    if (dt.ts > after) return dt.ts
  }
  throw Error('Bad recurrence')
}
function snoozeTime(value, z, due, now) {
  value = normalizePhrase(text(value, 110))
  const relative = delayMinutes(value) !== null || /^in\s/i.test(value)
  const result = parseWhen(value, z, 'once', relative ? Math.max(due, now) : now)
  check(result.rule === 'once', 'Snooze moves only one occurrence.')
  check(result.due > due, 'Choose a later time to snooze, or use Reschedule to move it earlier.')
  bounds(result.due, now)
  return result
}

module.exports = {
  snoozeTime,
  repeatLabel,
  parseWhen,
  previewTime,
  zone,
  zones,
  DT,
  bounds,
  options,
  nextAfter,
  delayMinutes,
}
