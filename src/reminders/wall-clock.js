'use strict'

// All day math happens on a neutral calendar. Only once the requested day
// is known do we resolve the clock in the member's actual time zone.
const { DateTime } = require('luxon')
const { explicitDay } = require('../assistant/calendar')
const { check } = require('../shared/validation')

const numbers = 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ')
const weekdays = 'monday tuesday wednesday thursday friday saturday sunday'.split(' ')
const number = (s) => (/^\d+$/.test(s) ? Number(s) : numbers.indexOf(s))
const clockPattern =
  '(?:midnight|noon|midday|(?:[0-2]?\\d|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?::[0-5]\\d)?\\s*(?:am|pm)?)'
const clockTail = new RegExp('^(.*?)\\s+(?:at\\s+)?(' + clockPattern + ')$')
const singleClock = new RegExp('^(?:at )?(' + clockPattern + ')$')

function readClock(value, start) {
  if (value === 'noon' || value === 'midday') return { hour: 12, minute: 0 }
  if (value === 'midnight') return { hour: 0, minute: 0 }
  const fields = /^(\w+?)(?::(\d{2}))?\s*(am|pm)?$/.exec(value)
  if (!fields) return null
  let h = number(fields[1])
  const min = Number(fields[2] || 0),
    period = fields[3]
  check(
    h >= 0 && h < 24 && min < 60 && (!period || (h >= 1 && h <= 12)),
    'Use a valid hour and minute.',
  )
  const bare = !period && h >= 1 && h <= 12 && !/^0/.test(value)
  if (period) h = (h % 12) + (period === 'pm' ? 12 : 0)
  else if (bare) {
    const afterMidnight = /\b(?:tonight|night)$/.test(start) && h <= 5
    if (!afterMidnight && /\b(?:at night|tonight|night|evening|afternoon)$/.test(start))
      h = h === 12 && !/afternoon/.test(start) ? 0 : (h % 12) + 12
    else if (/morning$/.test(start)) h %= 12
  }
  return { hour: h, minute: min, bare }
}

// Keep stated hours even when the user softens them with "around" or
// spells out the part of day. An explicit pair belongs on a choice card.
const calendarDay =
  '(?:today|tonight|tomorrow|(?:the )?day after tomorrow|(?:(?:next|this) )?(?:' +
  weekdays.join('|') +
  '))'
const h12 = '(?:1[0-2]|0?[1-9])(?::[0-5]\\d)?'
const period = '(?:morning|afternoon|evening|night)'
const pair = new RegExp(
  '^(?:(' +
    calendarDay +
    ') )?(?:(?:at|about|around) )?(' +
    h12 +
    ')\\s*(am|pm)? or (' +
    h12 +
    ')\\s*(am|pm)?(?: (?:in the |at )?(' +
    period +
    '))?$',
)
const windowOfTime = new RegExp(
  '^(?:(' +
    calendarDay +
    ') )?(?:between|after) (' +
    h12 +
    ')\\s*(am|pm)? (?:and|(?:but )?before) (' +
    h12 +
    ')\\s*(am|pm)$',
)
const dayPart = new RegExp(
  '^(?:(' + calendarDay + ') )?(?:at )?(' + h12 + ') (?:in the |at )(' + period + ')$',
)
const reversePart = new RegExp('^(?:at )?(' + h12 + ') (' + calendarDay + ') (' + period + ')$')
// A shared set of editable estimates prevents the same part of the
// day moving between the calendar, Discord and a later reschedule.
const segments = {
  morning: ['08:00', '09:00', '10:00', '11:00'],
  afternoon: ['13:00', '15:00', '15:00', '16:30'],
  evening: ['17:30', '18:00', '19:00', '20:30'],
  night: ['20:00', '21:00', '21:00', '22:30'],
}
const referenceDay = '(?:' + calendarDay + '|this)'
const daySegment = new RegExp(
  '^(?:(halfway through|(?:in )?the middle of) )?(' +
    referenceDay +
    ') (?:in the )?(?:(early|mid|late)[ -]?)?(morning|afternoon|evening|night)$',
)
const beforeDay = new RegExp(
  '^(early|mid|late)[ -]?(morning|afternoon|evening|night) (?:on )?(' + calendarDay + ')$',
)
const meal =
  '(?:(?:at |around )?(?:lunch(?:time)?|dinner|breakfast|(?:the )?close of business)|(?:just )?(?:before|after) (?:breakfast|lunch|dinner))'
const withMeal = new RegExp('^(' + calendarDay + ') (' + meal + ')$')
const mealFirst = new RegExp('^(' + meal + ') (?:on )?(' + calendarDay + ')$')
const suggested = (day, time) => ({
  values: [(day === 'this' ? 'today' : day) + ' at ' + time],
  estimate: true,
  hint: 'Suggested hour · You can choose a different time',
})
function estimateHour(s) {
  if (/\bmid[ -]?night\b/.test(s)) return null
  const period = daySegment.exec(s)
  const swap = beforeDay.exec(s)
  if (period || swap) {
    const [, mid, day, which, name] = period || [null, null, swap[3], swap[1], swap[2]]
    if (mid && which) return null
    const index = mid ? 2 : which ? { early: 0, mid: 2, late: 3 }[which] : 1
    return suggested(day, segments[name][index])
  }
  const part = withMeal.exec(s),
    reversed = mealFirst.exec(s)
  if (!part && !reversed) return null
  const day = part?.[1] || reversed[2],
    phrase = part?.[2] || reversed[1]
  const mealTime = /breakfast/.test(phrase)
    ? ['07:30', '08:00', '09:00']
    : /lunch/.test(phrase)
      ? ['11:30', '12:00', '13:00']
      : /dinner/.test(phrase)
        ? ['17:30', '18:30', '19:30']
        : ['17:00', '17:00', '17:00']
  return suggested(day, mealTime[/before/.test(phrase) ? 0 : /after/.test(phrase) ? 2 : 1])
}
function clockChoices(raw) {
  const input = raw.toLowerCase().trim().replace(/[.!]$/, '')
  const slot = estimateHour(input.replace(/,?\s+please$/, '').replace(/^on /, ''))
  if (slot) return slot
  const m = pair.exec(input)
  if (m) {
    const [, day, a, ap, b, bp, part] = m
    if (!part && !ap && !bp) return null
    if (part && (ap || bp)) return null
    const format = (h, p) => (day ? day + ' ' : '') + 'at ' + h + (part ? ' in the ' + part : p)
    return { values: [format(a, ap || bp), format(b, bp || ap)], estimate: false }
  }
  const range = windowOfTime.exec(input)
  if (!range) return null
  const [, day, a, ap, b, bp] = range
  const minutes = (time, ampm) => {
    const [hours, min = '0'] = time.split(':')
    return ((Number(hours) % 12) + (ampm === 'pm' ? 12 : 0)) * 60 + Number(min)
  }
  const end = minutes(b, bp)
  let start = minutes(a, ap || bp)
  if (!ap && start >= end && bp === 'pm') start -= 720
  if (start < 0 || end - start < 2 || end - start > 720) return null
  const middle = Math.floor((start + end) / 2)
  const value =
    (day ? day + ' at ' : '') +
    String(Math.floor(middle / 60)).padStart(2, '0') +
    ':' +
    String(middle % 60).padStart(2, '0')
  return { values: [value], estimate: true }
}

function normalizeTime(raw) {
  let value = raw
    .trim()
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\b(a|p)\.?m\.?\b/g, '$1m')
    .replace(/\b(?:at )?(?:around|about|roughly) (?=\d{1,2}(?:\b|am|pm))/, '')
    .replace(/^(?:on |by )/, '')
    .replace(/^(?:tmrw?|tmro|tmw)\b/, 'tomorrow')
    .replace(/\s+@\s+(?=\d|noon\b|midnight\b)/, ' at ')
    .replace(
      /^((?:in )?(?:\d{1,4}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)) weekdays?\b/,
      '$1 business days',
    )
    .replace(
      /^((?:in )?(?:\d{1,4}|[a-z]+) (?:workdays?|business days?)(?: from now| later)?) (?:at )?(\d{1,2}(?::\d\d)?) in the (morning|afternoon|evening)$/,
      '$1 $3 at $2',
    )
    .replace(/\bmid[- ]night\b/, 'midnight')
    .replace(/^this midnight$/, 'tonight at midnight')
    .replace(/\b12[ ]?(?:o'clock )?(?:at )?midnight\b/g, 'midnight')
    .replace(/\b12[ ]?(?:o'clock )?noon\b/g, 'noon')
    .replace(
      /^([a-z]+|\d{1,2}(?::\d\d)?) (?:in the |this )(morning|afternoon|evening)$/,
      'this $2 at $1',
    )
    .replace(
      /^(?:at )?((?:[0-2]?\d(?:\:[0-5]\d)?\s*(?:am|pm)?|midnight|noon|midday)) (?:on )?(tonight|today|tomorrow(?: night)?|the day after tomorrow)$/,
      '$2 at $1',
    )
    .replace(
      /^(?:at )?(midnight|noon|midday) (?:on )?((?:(?:next|this) )?(?:mon|tues|wednes|thurs|fri|satur|sun)day)$/,
      '$2 at $1',
    )
    .replace(/^at (?:the )?(start|end) of /, '$1 of ')
    .replace(/^the (start|end) of /, '$1 of ')
    .replace(/^(?:the )?day after tomorrow\b/, 'day after tomorrow')
  value = value.replace(
    /^((?:a )?(?:quarter|half|[a-z]+|\d{1,2}) (?:minutes? )?(?:past|after|before|to|till|until) (?:midnight|noon)) (tonight|tomorrow night|tomorrow|today)$/,
    '$2 $1',
  )
  const spoken = dayPart.exec(value)
  if (spoken) return (spoken[1] || 'this') + ' ' + spoken[3] + ' at ' + spoken[2]
  const reversed = reversePart.exec(value)
  if (reversed) return reversed[2] + ' ' + reversed[3] + ' at ' + reversed[1]
  return value
}

function dayOf(value, day) {
  if (
    ['today', 'this', 'tonight'].includes(value) ||
    /^(?:today|this) (?:morning|evening|afternoon|night)$/.test(value)
  )
    return day
  if (/^tomorrow(?: morning| evening| afternoon| night)?$/.test(value)) return day.plus({ days: 1 })
  if (value === 'day after tomorrow') return day.plus({ days: 2 })
  const wd = /^(?:(next|this) )?([a-z]+)(?: morning| afternoon| evening| night)?$/.exec(value)
  if (wd && weekdays.includes(wd[2])) {
    const offset = weekdays.indexOf(wd[2]) + 1 - day.weekday
    return day.plus({ days: wd[1] === 'next' ? offset + 7 : (offset + 7) % 7 })
  }
  value = value.replace(/ (?:morning|afternoon|evening)$/, '')
  const shift =
    /^(?:in )?(\d{1,4}|[a-z]+) (business days?|workdays?|days?|weeks?|months?|years?)(?: from now| later)?$/.exec(
      value,
    )
  if (shift) {
    const n = shift[1] === 'a' ? 1 : number(shift[1])
    if (n < 1) return null
    if (/^(?:business|work)/.test(shift[2])) {
      check(n <= 2620, 'Choose a date in the next ten years.')
      let cursor = day,
        left = n
      while (left > 0) {
        cursor = cursor.plus({ days: 1 })
        if (cursor.weekday <= 5) left--
      }
      return cursor
    }
    return day.plus({ [shift[2].replace(/s$/, '') + 's']: n })
  }
  const month =
    /^(?:the )?(first|last) (day|weekday|workday|business day) of (?:the )?(?:(this|next) )?month$/.exec(
      value,
    )
  if (month) {
    const first = month[1] === 'first'
    let d = day.startOf('month').plus({ months: month[3] === 'next' ? 1 : 0 })
    if (!first) d = d.set({ day: d.daysInMonth })
    if (month[2] !== 'day') while (d.weekday > 5) d = d.plus({ days: first ? 1 : -1 })
    return d
  }
  return null
}

// Return no match if any part is unexplained. The general parser still
// handles ordinary dates. A named day begins at 00:00, while “tonight”
// and “today at midnight” describe the end of the current local day.
function wallClock(raw, ref, local) {
  const value = normalizeTime(raw)
  // Interpret only explicit clocks and full calendar phrases here.
  // Vague periods go through the suggestion flow.
  const today = DateTime.utc(ref.year, ref.month, ref.day)
  const at = (d, hour, minute = 0, second = 0) =>
    local({ year: d.year, month: d.month, day: d.day, hour, minute, second })
  const edge = /^(start|end) of (.+)$/.exec(value)
  if (edge) {
    const d = dayOf(edge[2], today)
    if (d) return at(d.plus({ days: edge[1] === 'end' ? 1 : 0 }), 0)
  }
  const quarter =
    /^(?:(.*?) )??(?:at )?(?:a )?(quarter|half|[a-z]+|\d{1,2}) (?:minutes? )?(past|after|before|to|till|until) (midnight|noon)$/.exec(
      value,
    )
  if (quarter) {
    const prefix = (quarter[1] || '').replace(/(?:^| )at$/, '')
    const n = quarter[2] === 'quarter' ? 15 : quarter[2] === 'half' ? 30 : number(quarter[2])
    const d = prefix ? dayOf(prefix, today) : today
    if (d && n > 0 && n < 60) {
      const night = quarter[4] === 'midnight'
      const delta = /past|after/.test(quarter[3]) ? n : -n
      const t = d.plus({
        days: night && ['today', 'tonight', 'tomorrow night'].includes(prefix) ? 1 : 0,
        hours: night ? 0 : 12,
        minutes: delta,
      })
      let target = at(t, t.hour, t.minute)
      if (!prefix && target.ts <= ref.ts) target = at(t.plus({ days: 1 }), t.hour, t.minute)
      return target
    }
  }
  const m = clockTail.exec(value)
  const independent = singleClock.exec(value)
  const prefix = independent ? '' : m?.[1]
  const rawClock = independent?.[1] || m?.[2]
  if (!rawClock) return null
  const empty = !prefix
  if (empty && !/noon|midday|midnight|[ap]m|:/.test(rawClock)) return null
  let d = empty ? today : dayOf(prefix, today) || explicitDay(prefix, today)
  if (!d) return null
  const time = readClock(rawClock, prefix)
  if (!time) return null
  let { hour, minute, bare } = time
  const evening = /tonight|night$|evening$/.test(prefix)
  if (hour === 0 && (evening || (prefix === 'today' && minute === 0))) d = d.plus({ days: 1 })
  else if (hour > 0 && hour <= 5 && evening) d = d.plus({ days: 1 })
  let result = at(d, hour, minute)
  if (bare && prefix === 'today' && result.ts <= ref.ts && hour < 12)
    result = at(d, hour + 12, minute)
  if (result.ts <= ref.ts && empty) result = at(d.plus({ days: 1 }), hour, minute)
  else if (result.ts <= ref.ts && weekdays.includes(prefix))
    result = at(d.plus({ days: 7 }), hour, minute)
  return result
}

module.exports = { wallClock, normalizeTime, clockChoices }
