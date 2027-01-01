'use strict'

// Separate a trailing time from a one-line command and offer private completions.

const { clip } = require('./components')
const { advanced } = require('../reminders/recurrence')
const { preview } = require('../reminders/interpretation')
const { repeatLabel, zone, zones } = require('../reminders/time')

const chrono = require('chrono-node')
// Recognize a complete time suffix before looking for the last simple
// date in it. For example, "after lunch" is part of "every Monday after
// lunch". A one-line suffix is never automatically sent to a provider.
const specialStarts = [
  /(?:on )?(?:today|tomorrow|(?:the )?day after tomorrow|(?:(?:this|next) )?(?:mon|tues|wednes|thurs|fri|satur|sun)day) in the (?:morning|afternoon|evening|night)\b/,
  /(?:around|about|roughly) (?:[1-9]|1[0-2])(?::\d{2})?\s*(?:am|pm)? (?:today|tomorrow|tonight)\b/,
  /(?:on )?(?:today|tomorrow|tonight|(?:the )?day after tomorrow|(?:(?:next|this) )?(?:mon|tues|wednes|thurs|fri|satur|sun)day) (?:after |before |around |at (?:lunch|dinner|breakfast)|(?:an? )?(?:quarter|half|\d{1,2} minutes?|five minutes?|ten minutes?) (?:past|before|after|to)|(?:[1-9]|1[0-2])(?::[0-5]\d)?$|(?:early|mid|late)[ -]?(?:morning|afternoon|evening|night))/,
  /(?:early|mid|late)[ -]?(?:morning|afternoon|evening|night) (?:on )?(?:today|tomorrow|next|this)\b/,
  /(?:a little|a bit|shortly) (?:before|after) (?:breakfast|lunch|dinner|midnight|noon)\b/,
  /(?:on )?(?:the )?(?:first|second|third|fourth|fifth|last) (?:day|weekday|business day|workday|monday|tuesday|wednesday|thursday|friday|saturday|sunday) (?:in|of) /,
  /(?:on )?(?:the )?(?:mon|tues|wednes|thurs|fri|satur|sun)day (?:after|before) (?:the )?/,
  /(?:at )?(?:the )?(?:day after tomorrow|morning after|evening before|night before|day before|day after|end of|start of|next week on|tomorrow night|this coming)\b/,
  /(?:in )?(?:\d+|one|two|three|four|five) (?:business days?|workdays?)\b/,
  /(?:at )?(?:a )?(?:quarter(?: of an hour)?|half|(?:\d+|ten|five|fifteen|twenty) (?:minutes?|mins?)) (?:to|past|after|before|until) /,
  /(?:in |after )(?:a couple of|an hour and a half|a few|a little (?:over|under)|(?:\d+|one|two|three|four) and a half hours?)\b/,
  /(?:at )?(?:midnight|noon) (?:on )?/,
  /(?:around |sometime )?(?:right |just |shortly )?(?:after|before) (?:lunch|dinner|breakfast|work|noon|midnight)\b/,
  /(?:tonight|today|tomorrow) (?:at )?(?:midnight|noon)\b/,
  /(?:on )?(?:new year['’]?s|christmas) (?:eve|day)\b/,
  /(?:halfway through|at the close of|a couple of minutes before) /,
  /(?:tonight|today|tomorrow|(?:(?:this|next) )?(?:mon|tues|wednes|thurs|fri|satur|sun)day) (?:(?:around|about|roughly|after|between|before) \d|at \d{1,2}(?::\d\d)?\s*(?:am|pm)? (?:or|in the) )/,
]
const wholeSuffix = new RegExp(
  '^(.+?)\\s+((?:' + specialStarts.map((re) => re.source).join('|') + ').*)$',
  'i',
)
function parseOneLine(note) {
  const fullSchedule = note.match(
    /^(.+?)\s+((?:(?:on )?(?:the )?(?:\d{1,2}(?:st|nd|rd|th)|first|second|third|fourth|fifth) of (?:each|every) month\b.*|(?:in )?(?:\d+|a|one|two|three|four|five|six|seven|eight|nine|ten) (?:days?|weeks?)(?: from now)? (?:at )?(?:noon|midnight|\d{1,2}(?::\d{2})?\s*(?:am|pm)?)|(?:at )?quarter past (?:noon|midnight))(?:,?\s+please)?[.!]?)$/i,
  )
  const tailRule = note.match(
    /^(.+?)\s+((?:(?:every|each)\s+(?:other\s+)?(?:two\s+weeks|morning|afternoon|evening|night|day|weekday|weekend|week|month|year|hour|monday|tuesday|wednesday|thursday|friday|saturday|sunday)s?|weekly|daily|monthly|hourly|weekdays|weekends|biweekly|yearly)\b.*)$/i,
  )
  const series = note.match(
    /^(.+?)\s+((?:(?:every|each) (?:\d+|first|second|third|fourth|fifth|last|two|three|four|six|eight|twelve)|(?:the )?(?:last|first) (?:business day|weekday) of (?:each|every) month|mwf)\b.*)$/i,
  )
  const complex = wholeSuffix.exec(note)
  const match = [fullSchedule, tailRule, complex, series]
    .filter(Boolean)
    .sort((a, b) => a[1].length - b[1].length)[0]
  if (match && match[2].length <= 100)
    return { note: match[1].replace(/[,;:]+$/, '').trim(), when: match[2] }
  const short = note.match(/^(.+?)\s+((?:in\s+)?(?:\d+(?:\.\d+)?\s*[dhwms]\s*){1,3})$/i)
  if (short) return { note: short[1].replace(/[,;:]+$/, '').trim(), when: short[2] }
  const sentence = note.replace(/,?\s+please[.!]?$/i, '')
  const matches = chrono.parse(sentence)
  if (!matches.length) return { note }
  const c = matches.at(-1)
  if (c.index < 1 || c.index + c.text.length < sentence.length - 1 || c.end) return { note }
  const before = note.slice(0, c.index).trim()
  const repeat = before.match(/\bevery(?: other)?$/i)
  const tail = repeat ? repeat[0] + ' ' + c.text : c.text
  return {
    note: before
      .slice(0, repeat ? repeat.index : undefined)
      .replace(/(?:\s+(?:on|at|by|in))?[ ,:;-]*$/i, '')
      .trim(),
    when: tail,
  }
}
function autoComplete(planner, uid, input, key) {
  const raw = String(input[key] || '')
    .trim()
    .toLowerCase()
  if (key === 'timezone') {
    const term = raw.replaceAll(' ', '_')
    const choices = zones
      .filter((timeZone) => timeZone.toLowerCase().includes(term))
      .slice(0, 25)
      .map((timeZone) => ({ name: timeZone.replaceAll('_', ' '), value: timeZone }))
    return { type: 8, data: { choices } }
  }
  const saved = planner.one('SELECT zone FROM members WHERE uid=?', uid)?.zone
  let timeZone = saved
  if (input.timezone)
    try {
      timeZone = zone(input.timezone)
    } catch {}
  const choices = []
  if (raw)
    try {
      const t = preview(raw, timeZone, input.repeat || 'once', planner.clock())
      choices.push({
        // The review card shows the next two dates. In the mobile picker,
        // leave room for the whole repeat rule and its end date first.
        name: advanced(t.rule)
          ? clip(repeatLabel(t.rule) + ' · ' + t.short, 99)
          : clip(
              t.label +
                (t.hint ? ' · ' + t.hint : '') +
                (t.rule === 'once' ? '' : ' · ' + repeatLabel(t.rule)),
              99,
            ),
        // Pin a selected date across midnight. Delays and estimates still need
        // their original interpretation or a user confirmation on submit.
        value: !t.delayMs && !t.estimate && t.rule === 'once' ? t.exact : input.when,
      })
      for (const alt of t.alternatives || [])
        if (t.rule === 'once')
          choices.push({
            name: clip(alt.label + (alt.hint ? ' · ' + alt.hint : ''), 99),
            value: alt.exact,
          })
    } catch {}
  for (const ex of [
    'in 10 minutes',
    'in 30 minutes',
    'in 1 hour',
    'today at midnight',
    'tomorrow at 9am',
    'next Friday at 4pm',
    'every weekday at 9am',
    'every Monday at 9am',
  ]) {
    if (!timeZone && !ex.startsWith('in ')) continue
    if (
      (!raw || ex.toLowerCase().includes(raw)) &&
      !(choices.length && ex.toLowerCase() === raw) &&
      !choices.some((c) => c.value === ex)
    )
      choices.push({ name: ex, value: ex })
  }
  // Even open-ended times can be submitted on mobile. No model traffic while typing.
  if (raw && !choices.length && key === 'when' && input.when.length <= 100)
    choices.push({
      name: clip('Check this time when I submit · ' + input.when, 98),
      value: input.when,
    })
  return { type: 8, data: { choices } }
}

module.exports = { parseOneLine, autoComplete }
