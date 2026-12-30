'use strict'

// Separate a trailing time from a one-line command and offer private completions.

const { clip } = require('./components')
const { options, parseWhen, zone, zones } = require('../reminders/time')

const chrono = require('chrono-node')
function parseOneLine(note) {
  // Preserve the entire repeat instruction even if chrono recognizes only
  // the clock at the end. A failed parse becomes an editable private draft.
  // A parser can recognize only “noon” in “two days at noon”. Keep the
  // complete suffix so a partial match cannot send a reminder days early.
  const fullSchedule = note.match(
    /^(.+?)\s+((?:(?:on )?(?:the )?(?:\d{1,2}(?:st|nd|rd|th)|first|second|third|fourth|fifth) of (?:each|every) month\b.*|(?:in )?(?:\d+|a|one|two|three|four|five|six|seven|eight|nine|ten) (?:days?|weeks?)(?: from now)? (?:at )?(?:noon|midnight|\d{1,2}(?::\d{2})?\s*(?:am|pm)?)|(?:at )?quarter past (?:noon|midnight))(?:,?\s+please)?[.!]?)$/i,
  )
  if (fullSchedule)
    return { note: fullSchedule[1].replace(/[,;:]+$/, '').trim(), when: fullSchedule[2] }
  const tailRule = note.match(
    /^(.+?)\s+((?:(?:every|each)\s+(?:other\s+)?(?:two\s+weeks|morning|afternoon|evening|night|day|weekday|weekend|week|month|year|hour|monday|tuesday|wednesday|thursday|friday|saturday|sunday)s?|weekly|daily|monthly|hourly|weekdays|weekends|biweekly|yearly)\b.*)$/i,
  )
  if (tailRule) return { note: tailRule[1].replace(/[,;:]+$/, '').trim(), when: tailRule[2] }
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
      const t = parseWhen(raw, timeZone, input.repeat || 'once', planner.clock())
      choices.push({
        name: clip(t.label + (t.rule === 'once' ? '' : ' · ' + options[t.rule]), 99),
        value: input.when,
      })
    } catch {}
  for (const ex of [
    'in 10 minutes',
    'in 30 minutes',
    'in 1 hour',
    'tomorrow at 9am',
    'next Friday at 4pm',
    'every weekday at 9am',
    'every Monday at 9am',
  ]) {
    if (!timeZone && !ex.startsWith('in ')) continue
    if ((!raw || ex.toLowerCase().includes(raw)) && !choices.some((c) => c.value === ex))
      choices.push({ name: ex, value: ex })
  }
  return { type: 8, data: { choices } }
}

module.exports = { parseOneLine, autoComplete }
