'use strict'

// A compact, versioned grammar travels with the schedule. It contains only
// validated calendar coordinates. No expression, natural language or code
// from the assistant is ever run by the worker.
const { DateTime } = require('luxon')
const { check } = require('../shared/validation')
const { DAY, MIN } = require('../shared/constants')

const allDays = '1234567'
const business = '12345'
const names = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const ordinal = ['', 'First', 'Second', 'Third', 'Fourth', 'Fifth']
// For a monthly set, step is a seven-bit mask of these ordinal positions.
const positions = [1, 2, 3, 4, 5, -2, -1]
const selected = (mask) => positions.filter((n, i) => (mask & (1 << i)) !== 0)
const positionName = (step) => (step === -2 ? 'Second-last' : step === -1 ? 'Last' : ordinal[step])
const dt = (ts, zone) => DateTime.fromMillis(ts, { zone })
const dayNumber = (d) => Date.UTC(d.year, d.month - 1, d.day) / DAY
const advanced = (rule) => typeof rule === 'string' && rule.startsWith('r1.')
const between = (n, low, high) => Number.isInteger(n) && n >= low && n <= high
const span = (n, unit) => n + ' ' + unit + (n === 1 ? '' : 's')
const validDate = (s) =>
  typeof s === 'string' &&
  /^\d{4}-\d\d-\d\d$/.test(s) &&
  DateTime.fromISO(s, { zone: 'UTC' }).isValid
function pack({ kind, step, days = '', start = -1, end = -1, until = '' }) {
  const validDays =
    typeof days === 'string' &&
    /^[1-7]{1,7}$/.test(days) &&
    [...new Set(days)].sort().join('') === days
  const valid = {
    weeks: validDays && between(step, 1, 52),
    month:
      between(step, -2, 5) &&
      step !== 0 &&
      (/^[1-7]$/.test(days) || days === business || days === allDays),
    ordinals:
      between(step, 3, 127) &&
      selected(step).length > 1 &&
      (/^[1-7]$/.test(days) || days === business || days === allDays),
    days: !days && between(step, 1, 366),
    months: !days && between(step, 1, 120),
    done: !days && between(step, 1, 366),
    window:
      validDays &&
      between(step, 15, 720) &&
      between(start, 0, 1439) &&
      between(end, start + step, 1439) &&
      Math.floor((end - start) / step) < 24,
    minutes: !days && between(step, 60, 1440),
  }
  check(
    typeof kind === 'string' &&
      Object.hasOwn(valid, kind) &&
      valid[kind] &&
      typeof days === 'string' &&
      (kind === 'window' || (start === -1 && end === -1)) &&
      (until === '' || validDate(until)),
    'Choose a valid repeat pattern. Use up to 24 times per day, at least 15 minutes apart.',
  )
  return ['r1', kind, step, days, start, end, until].join('.')
}
function unpack(rule) {
  check(advanced(rule) && rule.length <= 64, 'Invalid repeat schedule.')
  const [, kind, n, days, start, end, until] = rule.split('.')
  const spec = { kind, step: +n, days, start: +start, end: +end, until }
  check(pack(spec) === rule, 'Invalid repeat schedule.')
  return spec
}
const timeText = (m) =>
  (Math.floor(m / 60) % 12 || 12) +
  (m % 60 ? ':' + String(m % 60).padStart(2, '0') : '') +
  (m < 720 ? ' AM' : ' PM')
const dayText = (days) =>
  days === business
    ? 'Weekdays'
    : days === '67'
      ? 'Weekends'
      : days === allDays
        ? 'Daily'
        : [...days].map((i) => names[i - 1]).join(', ')
function describeRule(rule) {
  const { kind, step, days, start, end, until } = unpack(rule)
  const order =
    kind === 'ordinals'
      ? new Intl.ListFormat('en-US').format(
          selected(step).map((n, i) => (i ? positionName(n).toLowerCase() : positionName(n))),
        )
      : positionName(step)
  const weekday = days === business ? 'business day' : days === allDays ? 'day' : names[+days - 1]
  let s
  switch (kind) {
    case 'weeks':
      s = dayText(days) + (step === 1 ? '' : ' every ' + span(step, 'week'))
      break
    case 'ordinals':
    case 'month':
      s = order + ' ' + weekday + ' of each month'
      break
    case 'days':
      s = 'Every ' + span(step, 'day')
      break
    case 'months':
      s = 'Every ' + span(step, 'month')
      break
    case 'done':
      s = span(step, 'day') + ' after completion'
      break
    case 'window':
      s =
        (days === allDays ? '' : dayText(days) + ' · ') +
        'Every ' +
        (step % 60 === 0 ? span(step / 60, 'hour') : span(step, 'minute')) +
        ' · ' +
        timeText(start) +
        '–' +
        timeText(end)
      break
    case 'minutes':
      s = 'Every ' + (step % 60 === 0 ? span(step / 60, 'hour') : span(step, 'minute'))
      break
  }
  return (
    s +
    (until
      ? ' through ' +
        DateTime.fromISO(until, { zone: 'UTC' }).setLocale('en-US').toFormat('LLL d, yyyy')
      : '')
  )
}
function monthlyDate(month, spec) {
  const { days, step } = spec
  let cursor = step < 0 ? month.endOf('month').startOf('day') : month.startOf('month')
  let remaining = Math.abs(step)
  const delta = step < 0 ? -1 : 1
  if (days.length === 1) {
    const offset = ((Number(days) - cursor.weekday) * delta + 7) % 7
    cursor = cursor.plus({ days: delta * (offset + 7 * (remaining - 1)) })
    return cursor.month === month.month ? cursor : null
  }
  while (cursor.month === month.month) {
    if (days.includes(String(cursor.weekday)) && !--remaining) return cursor
    cursor = cursor.plus({ days: delta })
  }
  return null
}
function atMinute(day, value, second = 0) {
  const d = day.set({ hour: Math.floor(value / 60), minute: value % 60, second, millisecond: 0 })
  // One wall-clock slot on fall-back days. A nonexistent spring slot is
  // skipped instead of being sent in the same minute as the following slot.
  if (d.hour * 60 + d.minute !== value || d.day !== day.day) return null
  return Math.min(...d.getPossibleOffsets().map((d) => d.ts))
}
function within(stamp, spec, zone) {
  return !spec.until || dt(stamp, zone).toISODate() <= spec.until
}
function eligibleAfter(spec, anchor, after, zone, initial = false) {
  const base = dt(anchor, zone),
    ref = dt(Math.max(after, anchor), zone)
  if (!within(ref.ts, spec, zone)) return null
  const clock = base.hour * 60 + base.minute
  if (spec.kind === 'done') return null
  if (spec.kind === 'minutes') {
    const stride = spec.step * MIN
    const at = anchor + Math.max(0, Math.floor((after - anchor) / stride) + 1) * stride
    return within(at, spec, zone) ? at : null
  }
  const days = dayNumber(ref) - dayNumber(base)
  const months = (ref.year - base.year) * 12 + ref.month - base.month
  function consider(day) {
    if (!day || !within(day.ts, spec, zone)) return null
    const interval = spec.kind === 'window'
    const limit = interval ? spec.end : clock
    for (let i = interval ? spec.start : clock; i <= limit; i += interval ? spec.step : 1440) {
      const stamp = atMinute(day, i, interval ? 0 : base.second)
      if (stamp !== null && stamp > after && (initial || stamp >= anchor)) return stamp
    }
    return null
  }
  switch (spec.kind) {
    case 'weeks': {
      // Start on Monday. Jump between matching weeks, even after a long outage.
      const offset = Math.floor((days + base.weekday - 1) / 7)
      const group = Math.floor(offset / spec.step)
      const start = base.startOf('week')
      for (let i = group; i <= group + 2; i++) {
        for (const day of spec.days) {
          const d = start.plus({ days: 7 * i * spec.step + Number(day) - 1 })
          const at = consider(d)
          if (at !== null) return at
        }
      }
      break
    }
    case 'ordinals':
    case 'month': {
      const positions = spec.kind === 'month' ? [spec.step] : selected(spec.step)
      for (let i = months; i <= months + 24; i++) {
        const month = base.startOf('month').plus({ months: i })
        if (!within(month.ts, spec, zone)) return null
        // Fifth and last can designate the same day. Evaluate each date once.
        const days = new Set(
          positions
            .map((step) => monthlyDate(month, { days: spec.days, step })?.day)
            .filter(Boolean),
        )
        for (const day of [...days].sort((a, b) => a - b)) {
          const at = consider(month.set({ day }))
          if (at !== null) return at
        }
      }
      break
    }
    case 'months':
    case 'days': {
      const unit = spec.kind
      const k = Math.floor((unit === 'days' ? days : months) / spec.step)
      for (let i = k; i <= k + 3; i++) {
        const at = consider(base.plus({ [unit]: i * spec.step }))
        if (at !== null) return at
      }
      break
    }
    case 'window': {
      for (let i = 0; i < 15; i++) {
        const day = ref.plus({ days: i })
        if (!spec.days.includes(String(day.weekday))) continue
        const at = consider(day)
        if (at !== null) return at
      }
      break
    }
  }
  return null
}
function nextAdvanced(row, after) {
  const spec = unpack(row.rule)
  if (spec.kind === 'done') return null
  if (after < row.anchor) return row.anchor
  return eligibleAfter(spec, row.anchor, after, row.zone)
}
function afterCompletion(row, now, skip = false) {
  const spec = unpack(row.rule)
  check(spec.kind === 'done')
  const next = dt(skip ? row.due : now, row.zone).plus({ days: spec.step })
  return within(next.ts, spec, row.zone) ? next.ts : null
}
function firstOccurrence(spec, zone, now, clock, begin = '') {
  const rule = pack(spec)
  const ref = dt(now, zone)
  check(!begin || validDate(begin), 'Choose a valid starting date.')
  const first = begin ? DateTime.fromISO(begin, { zone }) : ref.startOf('day')
  check(first.isValid && (!begin || first.toISODate() === begin), 'Choose a valid starting date.')
  check(!begin || begin >= ref.toISODate(), 'The start date has passed.')
  const lower = Math.max(first.ts - 1, now + 14999)
  let due
  if (spec.kind === 'minutes' && !begin && clock == null) due = now + spec.step * MIN
  else if (spec.kind === 'done' && !begin) {
    const target = ref.plus({ days: spec.step })
    due = clock == null ? target.ts : atMinute(target, clock)
  } else {
    const w = clock ?? 540
    check(between(w, 0, 1439), 'Choose a valid time.')
    const firstTime = atMinute(first, w)
    // The supplied day can be a DST gap even if the rule selects a later weekday.
    const seed = firstTime ?? atMinute(first, 720)
    if (spec.kind === 'done') due = firstTime
    else due = eligibleAfter(spec, seed, lower, zone, true)
    if (!firstTime && spec.kind !== 'window' && spec.kind !== 'done') {
      const day = first.plus({ days: 1 })
      due = eligibleAfter(spec, atMinute(day, w), lower, zone, true)
    }
  }
  check(
    due != null && due > lower && within(due, spec, zone),
    'There are no future reminders in that range.',
  )
  due = Math.ceil(due / 1000) * 1000
  return { due, rule, zone, anchor: due }
}
module.exports = {
  positions,
  advanced,
  pack,
  unpack,
  validDate,
  describeRule,
  nextAdvanced,
  afterCompletion,
  firstOccurrence,
  within,
  dayText,
  allDays,
  business,
}
