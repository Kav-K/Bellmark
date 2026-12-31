'use strict'

// Dates are computed locally. The model can understand "a bit after dinner"
// without also having to count weekdays, months and leap years correctly.
const { DateTime } = require('luxon')
const days = 'monday tuesday wednesday thursday friday saturday sunday'.split(' ')
const months =
  'january february march april may june july august september october november december'.split(' ')
const key = (s) => s.slice(0, 3)
const index = (list, name) => list.findIndex((s) => s === name || key(s) === name)
const weekday = '(' + days.flatMap((d) => [d, key(d)]).join('|') + ')'
const month = '(' + months.flatMap((d) => [d, key(d)]).join('|') + ')'
const ordinal =
  '(first|second|third|fourth|fifth|last|second to last|second-to-last|penultimate|1st|2nd|3rd|4th|5th)'
const target = '(weekday|business day|workday|day|' + days.join('|') + ')'
const monthly = new RegExp(
  '\\b' +
    ordinal +
    ' ' +
    target +
    ' (?:in |of )?(?:the )?((?:(?:this|next) )?month|' +
    month +
    ')(?: (20\\d\\d))?\\b',
)
const unit = (s) => s && /weekday|workday|business day/.test(s)
function moveBusiness(d, n) {
  let next = d
  while (n > 0) {
    next = next.plus({ days: 1 })
    if (next.weekday <= 5) n--
  }
  return next
}
function ordinalDate(base, which, label) {
  const n = /^(?:second[ -]to[ -]last|penultimate)$/.test(which)
    ? -2
    : which === 'last'
      ? -1
      : /^[1-5]/.test(which)
        ? Number(which[0])
        : ['', 'first', 'second', 'third', 'fourth', 'fifth'].indexOf(which)
  const step = n < 0 ? -1 : 1
  let count = 0,
    d = base.set({ day: step < 0 ? base.daysInMonth : 1 })
  while (d.month === base.month) {
    if (label === 'day' || (unit(label) ? d.weekday <= 5 : days[d.weekday - 1] === label)) {
      if (++count === Math.abs(n)) return d
    }
    d = d.plus({ days: step })
  }
}
// A direction alone does not imply a whole day. Minutes before lunch
// still belong to the lunch date, while two days before Monday is Saturday.
function relativeDate(d, left) {
  if (!d) return d
  const name = new RegExp(
    '\\b' + weekday + ' (?:right )?(after|following|before|preceding) (?:the )?$',
  ).exec(left)
  if (name) {
    const delta = index(days, name[1]) + 1 - d.weekday
    const next = (7 + delta) % 7
    return d.plus({ days: ['after', 'following'].includes(name[2]) ? next || 7 : next - 7 })
  }
  const daysAway =
    /\b(?:(a|one|two|three|four|five|six|seven|eight|nine|ten|\d{1,3}) )?(days?|mornings?|nights?|evenings?|afternoons?|weeks?) (?:right )?(after|following|before|preceding) (?:the )?$/.exec(
      left,
    )
  if (daysAway) {
    const n =
      {
        a: 1,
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
      }[daysAway[1]] || Number(daysAway[1] || 1)
    return d.plus({
      days:
        (['before', 'preceding'].includes(daysAway[3]) ? -n : n) *
        (daysAway[2].startsWith('week') ? 7 : 1),
    })
  }
  if (
    /\b(?:minutes?|hours?|half an hour|quarter of an hour) (?:before|until|till|to) (?:the )?$/.test(
      left,
    )
  )
    return d.minus({ days: 1 })
  return d
}
function anchor(phrase, day) {
  const s = phrase
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/\s+/g, ' ')
    .replace(/\btmrw?\b/, 'tomorrow')
  const pick = (d, why) => (d?.isValid ? { date: d.toISODate(), basis: why } : { invalid: true })
  const nth = monthly.exec(s)
  if (nth) {
    const [, num, wd, range, mo, year] = nth
    const i = index(months, mo) + 1
    const start = mo
      ? DateTime.utc(year ? Number(year) : day.year + Number(i < day.month), i, 1)
      : day.startOf('month').plus({ months: range.startsWith('next') ? 1 : 0 })
    const d = ordinalDate(start, num, wd)
    return pick(relativeDate(d, s.slice(0, nth.index)), 'calendar')
  }
  const yearStart =
    /\b(?:the )?(start|end|first day|last day) of (?:the )?(this year|current year|next year|20\d\d)\b/.exec(
      s,
    )
  if (yearStart) {
    const y = yearStart[2].endsWith('year')
      ? day.year + Number(yearStart[2] === 'next year')
      : Number(yearStart[2])
    const d = /start|first/.test(yearStart[1]) ? DateTime.utc(y, 1, 1) : DateTime.utc(y, 12, 31)
    return pick(relativeDate(d, s.slice(0, yearStart.index)), 'calendar')
  }
  const yearly = new RegExp('\\b(first|last) ' + weekday + ' (?:of|in) (20\\d\\d)\\b').exec(s)
  if (yearly) {
    const d = ordinalDate(
      DateTime.utc(+yearly[3], yearly[1] === 'first' ? 1 : 12, 1),
      yearly[1],
      days[index(days, yearly[2])],
    )
    return pick(d, 'calendar')
  }
  const lastDay = /\b(end|start) of (?:the )?(current |this |next )?month\b/.exec(s)
  if (lastDay) {
    const d = day.startOf('month').plus({ months: lastDay[2] === 'next ' ? 1 : 0 })
    return pick(lastDay[1] === 'start' ? d : d.set({ day: d.daysInMonth }), 'calendar')
  }
  // Never ask a model to repair an impossible explicit calendar date.
  const dateMonth = new RegExp(
    '\\b' + month + ' ([0-3]?\\d)(?:st|nd|rd|th)?(?:,? (20\\d\\d))?(?![a-z0-9:])',
  ).exec(s)
  const dayMonth = new RegExp(
    '\\b([0-3]?\\d)(?:st|nd|rd|th)? (?:of )?' + month + '(?:,? (20\\d\\d))?\\b',
  ).exec(s)
  if (dateMonth || dayMonth) {
    const [, mo, date, year] = dateMonth || [null, dayMonth[2], dayMonth[1], dayMonth[3]]
    const m = index(months, mo) + 1
    const y = year
      ? Number(year)
      : day.year + Number(m < day.month || (m === day.month && Number(date) < day.day))
    const named = DateTime.utc(y, m, Number(date))
    if (!named.isValid || named < day) return { invalid: true }
    return pick(relativeDate(named, s.slice(0, (dateMonth || dayMonth).index)), 'calendar')
  }
  const holiday =
    /\b(new year(?:'s|s)?(?: day| eve)?|christmas(?: day| eve)?|halloween|valentine(?:'s|s)? day)(?: (20\d\d))?\b/.exec(
      s,
    )
  if (holiday) {
    const [, event, year] = holiday
    const [m, date] = event.startsWith('new')
      ? event.endsWith('eve')
        ? [12, 31]
        : [1, 1]
      : event.startsWith('christmas')
        ? [12, event.endsWith('eve') ? 24 : 25]
        : event === 'halloween'
          ? [10, 31]
          : [2, 14]
    let d = DateTime.utc(year ? Number(year) : day.year, m, date)
    if (!year && d < day) d = d.plus({ years: 1 })
    return pick(relativeDate(d, s.slice(0, holiday.index)), 'calendar')
  }
  if (/\b(?:day after tomorrow|pasado mañana)\b/.test(s)) return pick(day.plus({ days: 2 }), 'day')
  if (/\b(?:tomorrow|mañana)\b/.test(s))
    return pick(day.plus({ days: /tomorrow night.*midnight/.test(s) ? 2 : 1 }), 'day')
  if (/\b(?:today|tonight|hoy)\b/.test(s)) {
    const midnight =
      /\b(?:midnight|12:00\s*am|12\s*am|00:00)\b/.test(s) && !/\b(?:to|before|till|until)\b/.test(s)
    return pick(day.plus({ days: midnight ? 1 : 0 }), 'day')
  }
  const business =
    /\b(?:in )?(next|\d{1,3}|one|two|three|four|five|a couple of) (?:business days?|workdays?|weekdays?)\b/.exec(
      s,
    )
  if (business && !/\bevery\b/.test(s)) {
    const n =
      { next: 1, one: 1, two: 2, three: 3, four: 4, five: 5, 'a couple of': 2 }[business[1]] ||
      +business[1]
    return pick(moveBusiness(day, n), 'workday')
  }
  const w = new RegExp(
    '\\b(?:(this coming|coming|this|next|every other|every|each) )?' + weekday + 's?\\b',
    'g',
  )
  const found = Array.from(s.matchAll(w))
  if (found.length === 1 && /\b(?:after next|week from)\b/.test(s)) {
    const ahead = (index(days, found[0][2]) + 8 - day.weekday) % 7
    return pick(day.plus({ days: ahead + 7 }), 'weekday')
  }
  if (
    found.length === 1 &&
    !/\b(?:week after|weeks? (?:from|after)|before next week|week of|following week|day (?:before|after)|month|ago|last|past weekend)\b/.test(
      s,
    )
  ) {
    const [, mode, name] = found[0]
    const delta = index(days, name) + 1 - day.weekday
    const d = day.plus({
      days:
        mode === 'next' || /\bnext week\b/.test(s)
          ? delta + 7
          : mode === 'coming' || mode === 'this coming'
            ? (delta + 7) % 7 || 7
            : (delta + 7) % 7,
    })
    return pick(d, mode?.startsWith('every') || mode === 'each' ? 'weekly' : 'weekday')
  }
  return null
}
// This subset is a complete date, with no extra words or assumptions.
// It can be paired directly with a user-supplied clock before calling AI.
const direction =
  '(?:(?:(?:first )?' +
  weekday +
  '|(?:(?:one|two|three|four|five|six|seven|[1-9]\\d?) )?(?:days?|weeks?)) (?:after|following|before|preceding) (?:the )?)?'
const holidayName =
  "(?:new year(?:'s|s)?(?: day| eve)?|christmas(?: day| eve)?|halloween|valentine(?:'s|s)? day)(?: 20\\d\\d)?"
const exactDay = new RegExp(
  '^(?:the )?' +
    direction +
    '(?:' +
    holidayName +
    '|' +
    monthly.source +
    '|(?:first|last) ' +
    weekday +
    ' (?:of|in) 20\\d\\d)$',
)
function explicitDay(raw, day) {
  const s = raw.replace(/[’‘]/g, "'")
  if (!exactDay.test(s)) return null
  const fixed = anchor(s, day)
  return fixed?.date ? DateTime.fromISO(fixed.date, { zone: 'UTC' }) : null
}
function calendar(phrase, clock) {
  const day = DateTime.fromISO(clock.slice(4, 14), { zone: 'UTC' })
  if (!day.isValid) throw Error('Bad reference')
  const fixed = anchor(phrase, day)
  const context = {
    local: clock,
    week: days
      .map((s, i) => key(s) + '=' + day.plus({ days: (i + 8 - day.weekday) % 7 }).toISODate())
      .join(' '),
  }
  if (fixed?.date) context.targetDate = fixed.date
  return { context, fixed }
}
module.exports = { calendar, anchor, explicitDay }
