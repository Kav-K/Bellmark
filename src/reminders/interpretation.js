'use strict'

// A choice is an exact wall time, never an instruction to be reinterpreted
// later. Keep the second occurrence of a repeated DST hour on round trips.
const { advanced, describeRule } = require('./recurrence')
const { DT, parseWhen, snoozeTime, previewTime, options, nextAfter } = require('./time')
const { clockChoices } = require('./wall-clock')
const { text } = require('../shared/validation')
const { DAY } = require('../shared/constants')

function stamp(dt) {
  const offsets = dt.getPossibleOffsets().sort((a, b) => a.ts - b.ts)
  const late = offsets.length === 2 && dt.ts === offsets[1].ts
  return dt.toFormat("yyyy-MM-dd'T'HH:mm:ss") + (late ? ' [second]' : '')
}
function clockInfo(at, zone) {
  const dt = DT(at, zone).setLocale('en-US')
  const folds = dt.getPossibleOffsets().sort((a, b) => a.ts - b.ts)
  const fold = folds.length > 1 ? (folds[0].ts === dt.ts ? 'First' : 'Second') : null
  const date = dt.toFormat('cccc, LLLL d, yyyy')
  const clock = dt.toFormat(dt.second ? 'h:mm:ss a ZZZZ' : 'h:mm a ZZZZ')
  const start = dt.hour === 0 && dt.minute === 0 && !dt.second
  const hint = fold
    ? fold + ' occurrence · UTC' + dt.toFormat('ZZ')
    : start
      ? 'Midnight between ' +
        dt.minus({ days: 1 }).toFormat('ccc, LLL d') +
        ' and ' +
        dt.toFormat('ccc, LLL d')
      : dt.hour === 12 && !dt.minute && !dt.second
        ? 'Noon on ' + dt.toFormat('cccc')
        : ''
  return {
    date,
    clock,
    hint,
    exact: stamp(dt),
    short: dt.toFormat('ccc, LLL d · ') + (start ? 'Midnight' : clock),
  }
}
function describe(t) {
  return { ...t, ...clockInfo(t.due, t.zone) }
}
function preview(value, z, rule, now, snooze = null, prefer = false) {
  const calc = (s, repeat = rule) =>
    snooze != null
      ? snoozeTime(s, z, snooze, now)
      : prefer
        ? previewTime(s, z, repeat, now)
        : parseWhen(s, z, repeat, now)
  // “Today at 12” without a period should never silently move to tomorrow
  // at noon. Offer noon while it is future and the midnight ending today.
  if (typeof value === 'string' && /^today (?:at )?12(?::00)?[.!]?$/i.test(value.trim())) {
    const midnight = describe(calc('today at midnight'))
    try {
      const noon = describe(calc('today at noon'))
      if (noon.due < midnight.due) return { ...noon, alternatives: [midnight] }
    } catch {}
    return { ...midnight, estimate: true }
  }
  const pair = typeof value === 'string' && clockChoices(value)
  if (pair) {
    const times = pair.values.map((v) => describe(calc(v)))
    const first = times[0]
    if (pair.estimate) {
      first.estimate = true
      first.hint = pair.hint || 'Halfway through your time window'
    } else if (times[1].due !== first.due) first.alternatives = [times[1]]
    return first
  }
  const result = describe(calc(value))
  if (advanced(result.rule)) {
    const next = nextAfter(result, result.due)
    const third = next && nextAfter(result, next)
    result.repeatLabel = describeRule(result.rule)
    result.next = next
    result.hint = [
      result.hint,
      result.rule.startsWith('r1.done.')
        ? 'The next date is based on when you mark it done.'
        : next
          ? 'Then ' +
            clockInfo(next, result.zone).short +
            (third ? ' · ' + clockInfo(third, result.zone).short : '')
          : 'Last occurrence',
      /^r1\.(?:month|ordinals)\./.test(result.rule) && result.rule.includes('.12345.')
        ? 'Monday to Friday, including holidays.'
        : '',
    ]
      .filter(Boolean)
      .join(' · ')
    return result
  }
  if (result.sourceZone) {
    const source = DT(result.due, result.sourceZone).setLocale('en-US')
    const label =
      source.toFormat('ccc, LLL d · h:mm a ZZZZ') +
      ' (' +
      result.sourceZone.split('/').at(-1).replace(/_/g, ' ') +
      ')'
    result.hint = [label, result.hint].filter(Boolean).join(' · ')
    return result
  }
  const dt = DT(result.due, result.zone),
    choices = []
  const other = (d) => {
    try {
      const alternative = describe(calc(stamp(d), result.rule))
      if (
        alternative.due !== d.ts ||
        alternative.due === result.due ||
        choices.some((c) => c.due === d.ts)
      )
        return
      choices.push(alternative)
    } catch {}
  }
  const raw = value
    .trim()
    .replace(/[.!]$/, '')
    .replace(/,?\s+please$/i, '')
  if (/\b(?:around|about|roughly) \d/i.test(raw) && !result.delayMs) {
    result.estimate = true
    result.hint = 'Using the hour you named'
  }
  if (
    /\b(?:morning|night|afternoon|evening|tonight)$/i.test(raw) &&
    !/(?:\d|\bnoon\b|\bmidnight\b)/i.test(raw) &&
    !result.delayMs
  ) {
    result.estimate = true
    result.hint = 'Suggested hour · You can choose a different time'
  }
  // Typed ISO dates already identify the date, but can still be repeated
  // on a fall-back day. A selected second occurrence is unambiguous.
  if (result.ambiguous && !raw.endsWith(' [second]')) {
    for (const d of dt.getPossibleOffsets()) other(d)
  }
  const namedMidnight =
    /\bmidnight\b/i.test(raw) &&
    /\b(?:tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day|jan\w*|feb\w*|mar\w*|apr\w*|may|jun\w*|jul\w*|aug\w*|sep\w*|oct\w*|nov\w*|dec\w*)\b/i.test(
      raw,
    ) &&
    !/\b(?:morning|night|evening|ending|start|end|before|past|after|to)\b/i.test(raw)
  if (namedMidnight && dt.hour === 0 && dt.minute === 0 && result.rule === 'once')
    other(dt.plus({ days: 1 }))
  const clock = /\b(?:at\s+)?(\d|1[0-2])(?::([0-5]\d))?$/.exec(raw)
  if (
    clock &&
    +clock[1] > 0 &&
    /(?:^|\b(?:at|around|about|roughly|today|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\s+)(?:[1-9]|1[0-2])(?::[0-5]\d)?$/i.test(
      raw,
    ) &&
    !/\b(?:tonight|morning|afternoon|evening|night|noon|midnight)\b/i.test(raw) &&
    !/^\d{4}-/.test(raw) &&
    dt.hour <= 12 &&
    !result.delayMs
  )
    other(dt.set({ hour: (dt.hour + 12) % 24 }))
  if (
    /\b(?:tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b/i.test(raw) &&
    /\b(?:before|to|till|until|past|after) midnight\b/i.test(raw) &&
    !/\bnight\b/i.test(raw) &&
    result.rule === 'once'
  ) {
    other(dt.plus({ days: 1 }))
  }
  if (/\b(?:workdays?|business days?)\b/i.test(raw))
    result.hint = 'Monday to Friday · Holidays included'
  if (choices.length) result.alternatives = choices
  return result
}

// Models suggest calendar coordinates or an elapsed interval. Only the
// local recurrence engine can turn them into a valid Bellmark schedule.
function candidates(entries, { zone, rule = 'once', now, base = now, snooze = null }) {
  const picks = []
  if (!Array.isArray(entries) || entries.length > 3 || !zone) return picks
  for (const row of entries) {
    try {
      if (picks.length >= 3) break
      if (!row || !Object.hasOwn(options, row.repeat)) continue
      if (row.repeat !== 'once' && rule !== 'once' && row.repeat !== rule) continue
      const cadence = row.repeat === 'once' ? rule : row.repeat
      if (snooze != null && cadence !== 'once') continue
      const moment = text(row.at, 32)
      const elapsed = /^\+(\d{1,9})s$/.exec(moment)
      if (!elapsed && !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?$/.test(moment)) continue
      const anchor = elapsed ? Math.max(snooze ?? 0, base) : base
      const value = elapsed
        ? stamp(DT(Math.ceil((anchor + +elapsed[1] * 1000) / 1000) * 1000, zone))
        : moment
      const r = preview(value, zone, cadence, now, snooze)
      if (r.due > now + 3660 * DAY) continue
      for (const pick of [r, ...(r.alternatives || [])]) {
        if (picks.length === 3 || picks.some((t) => t.due === pick.due && t.rule === pick.rule))
          continue
        const { alternatives, ...time } = pick
        picks.push({ ...time, estimate: row.approximate === true, source: 'assistant' })
      }
    } catch {} // Invalid, past, skipped, or conflicting dates are never repaired by guessing.
  }
  return picks
}
function fallback(value, { zone, now, snooze = null, rule = 'once' }) {
  if (!zone) return []
  const normalized = value?.toLowerCase().trim()
  const dt = DT(now, zone)
  if (!normalized) return []
  // Explicit past times do not silently become tomorrow. Offer the next
  // date only as an editable suggestion, never as a scheduled event.
  const propose = (expr) => {
    try {
      return [preview(expr, zone, rule, now, snooze)]
    } catch {
      return []
    }
  }
  if (/^today (?:at )?/.test(normalized)) {
    const expr = normalized.replace(
      /^(?:today|tonight|this morning|this afternoon|this evening) /,
      'tomorrow ',
    )
    const next = propose(expr)
    if (next.length) return next
  }
  if (/\bmidnight\b/.test(normalized) && dt.hour === 23 && dt.minute === 59 && dt.second >= 45) {
    return propose(stamp(dt.plus({ minutes: 2 }).startOf('minute')))
  }
  return []
}
module.exports = { clockInfo, stamp, describe, preview, candidates, fallback }
