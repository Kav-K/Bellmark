'use strict'

// Show the effect of a validated plan. Never use model text to describe
// a change, its delivery consequences or the scope of a cancellation.
const { DT, repeatLabel } = require('../reminders/time')
const { check } = require('../shared/validation')
const { plain } = require('./components')

const labels = {
  create: 'Add reminder',
  edit: 'Save changes',
  move: 'Move reminder',
  snooze: 'Snooze',
  done: 'Mark done',
  occurrence: 'Complete once',
  cancel: 'Cancel reminder',
  series: 'Cancel series',
  show: 'Reminder',
}
function timing(zone, now) {
  const local = (t) => DT(t, zone).setLocale('en-US')
  const year = local(now).year
  const day = (d, includeYear = d.year !== year) =>
    d.toFormat(includeYear ? 'ccc, LLL d, yyyy' : 'ccc, LLL d')
  const clock = (d, suffix = true) => {
    // Disambiguate both folds even where the locale has no distinct zone names.
    const offset = d.getPossibleOffsets().length > 1
    const time = d.second ? 'h:mm:ss a' : d.minute ? 'h:mm a' : 'h a'
    return (
      d.toFormat(time) +
      (offset ? ' UTC' + d.toFormat('ZZ') : suffix ? ' ' + d.toFormat('ZZZZ') : '')
    )
  }
  function at(t) {
    const d = local(t)
    return day(d) + ' · ' + clock(d)
  }
  function move(start, end) {
    const a = local(start),
      b = local(end)
    const oldTime = clock(a, a.offset !== b.offset)
    if (a.hasSame(b, 'day')) return day(b) + ' · ' + oldTime + ' → **' + clock(b) + '**'
    return day(a, a.year !== b.year) + ' · ' + oldTime + '\n→ **' + at(end) + '**'
  }
  return { at, move }
}

function reviewLine(change, timing, multiple) {
  const { action, item, note, due, rule, important, input, duplicate } = change
  const recurring = item && item.rule !== 'once'
  const renamed = item && note && note !== item.note
  const moved = item && due !== item.due
  const repeatChanged = item && rule !== item.rule
  const priorityChanged = item && important !== item.important
  const title = plain(item?.note || note)
  let kind = action
  const details = []
  if (action === 'cancel' && recurring) kind = 'series'
  if (action === 'done' && recurring) kind = 'occurrence'
  if (action === 'edit' && moved && !renamed && !repeatChanged && !priorityChanged) kind = 'move'

  if (renamed) details.push('→ **' + plain(note) + '**')
  details.push(moved ? timing.move(item.due, due) : timing.at(due))
  if (repeatChanged) details.push(repeatLabel(item.rule) + ' → **' + repeatLabel(rule) + '**')
  else if (recurring && action === 'snooze') details.push('This occurrence only')
  else if (recurring && action === 'done') details.push('Series continues · ' + repeatLabel(rule))
  else if (recurring && action === 'cancel') details.push('All occurrences · ' + repeatLabel(rule))
  else if (rule !== 'once') details.push(repeatLabel(rule))

  if (priorityChanged) {
    details.push(important ? 'Normal → **Important**' : 'Important → **Normal**')
    if (item.phone) details.push(important ? 'Calls if enabled' : 'Calls off')
  } else if (important && (action === 'create' || action === 'show' || moved)) {
    details.push(item?.phone ? 'Important · Calls if enabled' : 'Important')
  }
  if (input.escalate !== undefined && !!item?.escalate !== input.escalate)
    details.push(input.escalate ? 'Follow-up DMs if enabled' : 'Follow-up DMs off')
  if (action === 'create') details.push(input.phone ? 'Saved phone alerts' : 'Discord only')
  if (duplicate) details.push('⚠ Possible duplicate')
  const name = multiple && action !== 'show' ? labels[kind] + ' · ' + title : title
  const value = details.join('\n')
  const field =
    name.length <= 256 ? { name, value } : { name: labels[kind], value: title + '\n' + value }
  check(field.value.length <= 1024, 'Shorten the note so the whole change fits.')
  return { field, label: labels[kind] }
}
module.exports = { timing, reviewLine }
