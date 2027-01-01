'use strict'

// Intent recognition for ordinary DMs. A write must match the WHOLE message.
// Do not extract a command from quoted text, a hypothetical, or a longer task.
const { parseOneLine } = require('./phrases')
const { DT } = require('../reminders/time')

function requestText(message) {
  return message
    .replace(/^(?:hey[ ,]+)?(?:bellmark[ ,]+)?(?:(?:can|could|would) you )?(?:please[ ,]+)?/i, '')
    .replace(/(?:,? please)?[.!?]?$/i, '')
    .trim()
}
const days = ['today', 'tomorrow']
const labels = {
  all: 'My reminders',
  today: 'Today',
  tomorrow: 'Tomorrow',
  upcoming: 'Upcoming',
  overdue: 'Overdue',
  important: 'Important',
  recurring: 'Recurring',
  next: 'Next reminder',
}
function selectReminders(items, scope, zone, now) {
  if (!Object.hasOwn(labels, scope)) return []
  if (days.includes(scope)) {
    if (!zone) return []
    const day = DT(now, zone)
      .startOf('day')
      .plus({ days: days.indexOf(scope) })
    const end = day.plus({ days: 1 }).ts
    return items.filter((item) => item.due >= day.ts && item.due < end)
  }
  if (scope === 'recurring') return items.filter((item) => item.rule !== 'once')
  if (scope === 'important') return items.filter((item) => item.important)
  if (scope === 'overdue') return items.filter((item) => item.due <= now)
  if (scope === 'upcoming' || scope === 'next') {
    const future = items.filter((item) => item.due > now)
    return scope === 'next' ? future.slice(0, 1) : future
  }
  return items
}
function normalizeScope(word) {
  return !word || /^(active|pending|open)$/i.test(word) ? 'all' : word.toLowerCase()
}

function listRequest(text) {
  text = text.replace(/^(?:show|tell) me (what|when) /i, '$1 ')
  const question = text.match(
    /^(?:what (?:reminders (?:do i have|i have|are|are there)|is (?:on|in) my (?:calendar|list))|which reminders (?:are|do i have)|what(?:'s|’s| is) planned|do i have (?:anything|any reminders)|how many reminders do i have)(?: (?:for |due |due for |scheduled for |on )?(today|tomorrow|pending|overdue|upcoming|important|active|open|recurring))?$/i,
  )
  if (question) return normalizeScope(question[1])

  if (
    /^(?:list|reminders?|my reminders|what(?:'s|’s| is) on my list|what (?:do i|have i) (?:have|got)(?: pending| coming up)?|what(?:'s|’s| is) (?:due|coming up))$/i.test(
      text,
    )
  )
    return 'all'
  const m = text.match(
    /^(?:(?:list|show(?: me)?|see|view|what are|what(?:'s|’s| is)|do i have|what do i have(?: for)?|what reminders do i have|what have i got|have i got|when is|what time is|pull up) )?(?:all (?:of )?)?(?:(?:my|the|any) )?(?:(?:reminders?|due|on (?:my|the) (?:schedule|calendar)|scheduled|planned|up)(?: (?:for|due))? )?(active|pending|open|upcoming|overdue|recurring|important|today|tomorrow|next)?(?:['’]s)?(?: ?reminders?)?$/i,
  )
  if (m && (m[1] || /\breminders?\b/i.test(text))) return normalizeScope(m[1])
  return null
}

// "All" never means just the first page or the model's first ten matches.
// Do not accept exceptions, arbitrary suffixes or a bare "clear everything".
function cancelScope(text) {
  const daily = text.match(
    /^(?:cancel|clear|delete|remove) (?:all (?:of )?)?(?:my |the )?(today|tomorrow)['’]s reminders$/i,
  )
  if (daily) return normalizeScope(daily[1])
  const m = text.match(
    /^(?:cancel|clear|delete|remove) (?:all(?: of)? )?(?:my |the )?(?:(pending|active|open|upcoming|overdue|recurring|important) )?reminders(?: (?:due |for )?(today|tomorrow))?$/i,
  )
  if (
    !m ||
    (m[1] && m[2] && !/^(?:active|pending|open)$/i.test(m[1])) ||
    (!/\ball\b/i.test(text) && !m[1] && !m[2] && !/\bmy\b/i.test(text))
  )
    return null
  return normalizeScope(m[2] || m[1])
}
function targetRequest(text) {
  let m = text.match(/^(?:cancel|remove|delete|complete|finish|skip|done(?: with)?) (.+)$/i)
  if (m)
    return {
      action: /^skip /i.test(text)
        ? 'skip'
        : /^(cancel|remove|delete) /i.test(text)
          ? 'cancel'
          : 'done',
      target: m[1],
    }
  m = text.match(/^mark (.+?) (?:as )?(?:done|complete|completed)$/i)
  if (m) return { action: 'done', target: m[1] }
  m = text.match(
    /^(snooze|postpone|move|reschedule|change|update|push back|delay) (.+) (?:to|for|until|by) (.+)$/i,
  )
  if (m)
    return {
      action: /^(snooze|delay|postpone|push back)$/i.test(m[1]) ? 'snooze' : 'edit',
      target: m[2],
      when: m[3],
    }
  m = text.match(
    /^snooze (?:it |that |this )?((?:for |by |in )?\d+ *(?:mins?|minutes?|h(?:ou)?rs?|hours?|[mhd]|days?))$/i,
  )
  if (m) return { action: 'snooze', target: 'it', when: m[1].replace(/^(for|by) /i, '') }
  m = text.match(/^(?:actually(?:,| make it)?|make it|move it|change it) (?:to )?(.+)$/i)
  if (m) return { action: 'edit', target: 'it', when: m[1] }
  return null
}

function cleanTarget(s) {
  const target = s
    .replace(/^(?:my |the )?reminder (?:for |to |about |called |named )?/i, '')
    .replace(/^(?:my |the )?(.+) reminder$/i, '$1')
    .replace(/^(?:the )?([1-4])(?:st|nd|rd|th)(?= |$)/i, '$1')
  return target
    .replace(/^["“](.+)["”]$/, '$1')
    .trim()
    .toLowerCase()
}

function createRequest(text) {
  const prefix = text.match(
    /^(?:(?:set|schedule|create|add|make) (?:me )?(?:(?:a|an|another|new) )?(?:new )?reminder|remind me|remember to|reminder)(?:[:,] | |:)(.+)$/i,
  )
  if (!prefix) {
    const front = text.match(/^(.{1,100}?),? remind me (?:to |about )?(.+)$/i)
    if (front && /^(?:in |at |on |next |every |today|tomorrow|tonight|this )/i.test(front[1]))
      return { note: front[2], when: front[1] }
    return null
  }
  const body = prefix[1].trim()
  // Protect the note in “remind me in 10 minutes to cancel all reminders”.
  const before = body.match(
    /^(?:for )?((?:in |at |on |after |next |every |each |today|tomorrow|tonight|this |noon|midnight|\d).{0,97}?),? (?:to|about|that) (.+)$/i,
  )
  if (before) return { note: before[2], when: before[1] }
  const content = body.replace(/^(?:to|about|that|for) /i, '')
  if (!/^(?:to|about|that) /i.test(body) && content.length <= 100) {
    const timed = parseOneLine('task ' + content)
    if (timed.note === 'task' && timed.when) return { when: timed.when }
  }
  return parseOneLine(content)
}

module.exports = {
  requestText,
  listRequest,
  selectReminders,
  labels,
  cancelScope,
  targetRequest,
  cleanTarget,
  createRequest,
}
