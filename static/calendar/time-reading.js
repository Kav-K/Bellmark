// Keep the written date visible, even at midnight or when a device is
// travelling in a different time zone from the saved reminder calendar.
function resetReading() {
  visible('preview', true)
  for (const id of ['wall', 'wall-hint', 'time-options', 'ask-time']) visible(id, false)
  $('time-reading').dataset ??= {}
  $('time-reading').dataset.state = 'checking'
  $('suggest').disabled = false
  txt('suggest', 'Suggest times')
  $('time-options').textContent = ''
}
function showTimeChoices(times, alternate = false) {
  const list = $('time-options')
  list.textContent = ''
  if (alternate) list.append(node('small', 'time-alt', 'Or choose another time'))
  for (const t of times || []) {
    const repeat =
      t.repeatLabel || Array.from($('repeat').options).find((o) => o.value === t.rule)?.text
    const option = button(
      '',
      () => {
        const form = working
        if (!form) return
        customRule(t)
        form.rule = t.rule
        form.source = t.source
        pickInstant(t.due, t.exact)
        mode(true)
        form.read()
        $('date').focus({ preventScroll: true })
      },
      'clock-choice',
    )
    option.append(
      node('strong', '', t.clock),
      node('span', '', t.date + (t.rule === 'once' ? '' : ' · ' + repeat)),
    )
    if (t.hint || t.estimate) option.append(node('small', '', t.hint || 'Approximate time'))
    list.append(option)
  }
  visible('time-options', !!times?.length)
}
function drawReading(t) {
  if (!t.date || !t.clock) return
  $('time-reading').dataset.state = 'resolved'
  visible('preview', false)
  visible('wall', true)
  txt('leaf-month', format(t.due, { month: 'short' }, t.zone))
  txt('leaf-day', format(t.due, { day: 'numeric' }, t.zone))
  txt('wall-clock', t.clock)
  txt('wall-date', t.date)
  const cadence =
    t.repeatLabel || Array.from($('repeat').options).find((o) => o.value === t.rule)?.text
  txt('wall-zone', t.zone.replaceAll('_', ' ') + (t.rule === 'once' ? '' : ' · ' + cadence))
  const hint = [
    t.hint,
    working?.source === 'assistant' ? 'Suggested time · Check before saving' : '',
  ]
    .filter(Boolean)
    .join(' · ')
  visible('wall-hint', !!hint)
  txt('wall-hint', hint)
  visible('change-clock', $('date-wrap').hidden)
  if (t.alternatives?.length) showTimeChoices(t.alternatives, true)
}
function wallWarning(reason) {
  visible('preview', true)
  $('time-reading').dataset.state = 'question'
  txt('preview', reason)
  txt('time-announcement', reason)
}
on('change-clock', () => {
  if (!working) return
  if ($('date-wrap').hidden) {
    pickInstant(working.previewDue, working.resolved?.exact)
    working.rule = working.resolved?.rule || working.rule
    mode(true)
    working.read()
  }
  $('date').focus()
})
on('suggest', async () => {
  const form = working,
    n = previewID,
    phrase = typedTime()
  if (!form || !form.canAsk || $('suggest').disabled) return
  const current = () => working === form && n === previewID && typedTime() === phrase
  const m = form.nap && form.original
  $('suggest').disabled = true
  txt('suggest', 'Checking the wording…')
  wallWarning('Looking for a time in ' + tz().replaceAll('_', ' ') + '…')
  try {
    const result = await api('time-suggestions', {
      when: phrase,
      rule: form.rule,
      ...(m && { snooze: { id: m.id, version: m.version } }),
    })
    if (!current()) return
    const times = result.choices || []
    visible('ask-time', false)
    wallWarning(
      times.length
        ? 'Choose a time in ' + tz().replaceAll('_', ' ') + '. You can still change it.'
        : 'I need a day or a clock time. Try “Friday after lunch” or pick a date.',
    )
    showTimeChoices(times)
    if (times.length) $('time-options').querySelector('button')?.focus({ preventScroll: true })
  } catch (e) {
    if (current()) wallWarning(e.message)
  } finally {
    if (current()) {
      $('suggest').disabled = false
      txt('suggest', 'Suggest times')
    }
  }
})
