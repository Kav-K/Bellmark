'use strict'

// Automatic help is limited to dedicated time fields composed solely of
// clock/calendar words. Nothing inferred from a one-line note is auto-sent.
// Unfamiliar wording requires a deliberate, visible one-shot request.
const { check, Problem } = require('../shared/validation')
const { DAY } = require('../shared/constants')
const { ask } = require('../shared/rpc')
const { timingOnly } = require('./request')
const { guards } = require('../reminders/limits')
const { enabled, allowances } = require('./policy')
const { calendar } = require('./calendar')
const { DT, options, zone } = require('../reminders/time')
const { sourceClock } = require('../reminders/zone-input')
const { advancedIntent, confirmedSeries } = require('./recurring')
const { candidates, preview, stamp } = require('../reminders/interpretation')
const vocabulary = new Set(
  (
    'done complete completed once marking completion finish it mark i as working penultimate second-last starting beginning recurring repeating alternate alternating through till ends close a an the and of on in into at by near within for past from around about roughly before after to through between just sometime shortly right earlier later until till immediately ahead halfway through bit little couple few some or other every each end middle beginning start next following last previous first second third fourth fifth st nd rd th this coming upcoming ' +
    'it is as wraps up thing lunchtime current same close closing opening rush until ish roughly eow then sharp off brunch one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fortyfive fifty sixty half quarter plus minus over under ' +
    'now but sec secs s m h hr hrs min mins seconds minute minutes hour hours day days week weeks wk wks month months year years time break work business noon midnight tonight midday dinner lunch breakfast evening night afternoon morning midday early late mid am pm o clock eod cob workday workdays weekday weekdays weekend weekends tomorrow today tmr tmrw tmw daily hourly weekly biweekly monthly yearly new christmas eve thanksgiving halloween easter ' +
    'mon monday mondays tue tues tuesday tuesdays wed wednesday wednesdays thu thurs thursday thursdays fri friday fridays sat saturday saturdays sun sunday sundays jan january feb february mar march apr april may jun june jul july aug august sep sept september oct october nov november dec december please'
  ).split(' '),
)
function eligible(raw) {
  try {
    const phrase = timingOnly(raw)
    if (sourceClock(phrase, zone)) return false
    if (
      !/\p{L}/u.test(phrase) ||
      /^\d{4}-\d\d-\d\d|^\d{1,2}[/-]\d{1,2}|(?:^|\s)(?:last (?:week|month|year|night|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b(?! (?:of|in) )|yesterday\b|ago\b)|\b(?:utc|gmt|[ecmp][sd]t)\b|(?:^|\D)(?:[3-9]\d|2[4-9]):\d\d\b|\b\d{1,2}:[6-9]\d\b/i.test(
        phrase,
      )
    )
      return false
    return true
  } catch {
    return false
  }
}
function automatic(phrase) {
  if (!eligible(phrase) || !/^[-a-z0-9,.'/’ :?!]+$/i.test(phrase)) return false
  const words = phrase.toLowerCase().match(/[a-z]+/g) || []
  return words.length > 0 && words.every((w) => vocabulary.has(w))
}
function timeClient(socket = '/run/bellmark-time.sock') {
  return {
    suggest: (d) => ask('suggest', d, socket),
    manage: (d) => ask('manage', d, socket),
    summary: () => ask('summary', {}, socket),
    measurement: () => ask('measurement', {}, socket),
  }
}
function available(p, uid) {
  const m = p.member(uid)
  return !!(p.timeClient && !m.suspended && m.installed && m.zone && enabled(p.policy().limits))
}
function classifyError(e) {
  return (
    e instanceof Problem &&
    e.status === 400 &&
    !/daylight|does not exist|valid time|future|past|skipped|conflicts|ten years|must be|already|choose a later|snooze moves|time zone first|has passed|date again/i.test(
      e.message,
    )
  )
}
// The model can disambiguate a clock, but cannot opt somebody into
// daily delivery for a weekly request or invent an unsupported series.
function cadence(raw) {
  const s = raw
    .toLowerCase()
    .replace(
      /\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten) weekdays\b/g,
      '$1 business days',
    )
  const requested =
    /\b(?:every|each|daily|weekly|monthly|biweekly|yearly|hourly|annually|weekdays|weekends|mondays|tuesdays|wednesdays|thursdays|fridays|saturdays|sundays|cada|tous|toutes)\b/iu.test(
      s,
    )
  if (!requested) return 'once'
  // Monthly jobs preserve a day number, not a weekday ordinal. And a
  // single weekly job cannot represent two different weekdays.
  const days = new Set(
    Array.from(s.matchAll(/\b((?:mon|tues|wednes|thurs|fri|satur|sun)day)s?\b/g), (m) => m[1]),
  )
  if (
    days.size > 1 ||
    (/\b(?:each month|every month|monthly)\b/.test(s) &&
      (days.size || /\b(?:weekday|workday|business day|last day|end of)\b/.test(s)))
  )
    return null
  if (
    /\b(?:for (?:the )?(?:next )?(?:\d+|a|one|two|three|four|five|six)|until|ending|except|minutes?|seconds?)\b/.test(
      s,
    ) &&
    !/\b(?:minutes? (?:before|past|after))\b/.test(s)
  )
    return null
  if (
    /\b(?:every|each) (?:other day|other month|\d+ (?:hours|days|months|years)|(?:first|second|third|last) (?:week|mon|tue|wed|thu|fri|sat|sun))/.test(
      s,
    )
  )
    return null
  if (
    /\b(?:every|each) (?:other (?:week|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|two weeks|2 weeks)\b|\bbiweekly\b/.test(
      s,
    )
  )
    return 'biweekly'
  if (/\b(?:weekdays|(?:every|each) (?:weekday|workday|business day))\b/.test(s)) return 'weekdays'
  if (/\b(?:weekends|(?:every|each) weekend)\b/.test(s)) return 'weekends'
  if (/\b(?:daily|(?:every|each) (?:day|night|morning|evening|afternoon))\b/.test(s)) return 'daily'
  if (/\b(?:hourly|(?:every|each) hour)\b/.test(s)) return 'hourly'
  if (/\b(?:monthly|(?:every|each) month)\b/.test(s)) return 'monthly'
  if (/\b(?:yearly|annually|(?:every|each) year)\b/.test(s)) return 'yearly'
  if (
    /\bweekly\b|\b(?:every|each) week\b|\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)s?\b/.test(
      s,
    )
  )
    return 'weekly'
  return 'repeat'
}
async function interpret(p, uid, { phrase, rule = 'once', snooze = null, manual = false }) {
  const m = p.member(uid)
  const limits = p.policy().limits
  check(
    available(p, uid) && eligible(phrase) && Object.hasOwn(options, rule),
    'Use a time or date without personal details.',
    400,
  )
  check(manual || (m.timeHelp && automatic(phrase)), 'Choose whether to use time suggestions.', 400)
  const now = p.clock(),
    zone = m.zone,
    clock = DT(now, zone).setLocale('en-US').toFormat('ccc yyyy-MM-dd HH:mm:ss')
  const version = p.access?.sessionVersion(uid)
  const series = advancedIntent(phrase)
  if (
    series &&
    /\b(?:for (?:the )?(?:next )?(?:\d+|one|two|three|four|five|six) (?:days?|weeks?|months?)|except|excluding|holidays?|unless)\b/i.test(
      phrase,
    )
  )
    throw new Problem('Try a repeat pattern with an explicit last date and no exceptions.')
  const expected = series ? 'repeat' : cadence(phrase)
  check(
    expected !== null,
    'That repeat pattern isn’t supported. Choose one date or use a listed repeat.',
  )
  if (expected !== 'once' && expected !== 'repeat')
    check(
      rule === 'once' || rule === expected,
      'The repeat setting conflicts with the time you typed.',
    )
  if (series)
    check(
      rule === 'once' && !snooze,
      'A repeat schedule cannot be used to snooze or override a different repeat.',
    )
  const { fixed } = series ? {} : calendar(phrase, clock)
  if (fixed?.invalid || (fixed?.date && fixed.date < clock.slice(4, 14))) return []
  check(
    p.hit(uid, 'time-burst', ...guards['time-burst']) && p.hit(uid, 'time-suggest', limits.ai, DAY),
    'You can still pick a date. Try time suggestions again later.',
    429,
  )
  const payload = { limits: allowances(limits), time: { phrase, clock } }
  let response
  try {
    response = await p.timeClient.suggest(payload)
  } catch (e) {
    if (e instanceof Problem && e.status === 429) throw e
    throw new Problem('Time help is busy. Try a clock time or pick a date.', 503)
  }
  check(
    p.access?.sessionVersion(uid) === version &&
      p.member(uid).zone === zone &&
      available(p, uid) &&
      (manual || p.member(uid).timeHelp),
    'Your settings changed. Try again.',
    409,
  )
  check(
    response.status !== 'unavailable',
    'Time help took too long. Pick a date or try again.',
    503,
  )
  if (series) {
    const picks = []
    try {
      const [entry] = response.times
      const time = confirmedSeries(phrase, entry.pattern, zone, now)
      if (time) {
        const pick = preview(stamp(DT(time.due, zone)), zone, time.rule, p.clock())
        if (pick.due === time.due)
          picks.push({ ...pick, source: 'assistant', estimate: entry.approximate === true })
      }
    } catch {}
    p.inc(picks.length ? 'series_suggested' : 'series_clarify')
    return picks
  }
  let picks = candidates(response.times, { zone, rule, now: p.clock(), base: now, snooze })
  // Reject an output that ignored an explicitly named local date or tried
  // to introduce a repeat. A later click still revalidates the exact time.
  if (fixed?.date) picks = picks.filter((t) => t.exact.startsWith(fixed.date + 'T'))
  picks = picks.filter((t) =>
    expected === 'once'
      ? t.rule === rule
      : expected === 'repeat'
        ? t.rule !== 'once'
        : t.rule === expected,
  )
  p.inc(picks.length ? 'time_suggested' : 'time_clarify')
  return picks
}
module.exports = { eligible, automatic, available, classifyError, interpret, timeClient }
