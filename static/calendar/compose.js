// Preview the server’s interpretation before saving. Ignore stale responses after edits.
function showPhoneOption() {
  const important = !!(!working?.nap && $('important').checked)
  const enabled =
    important &&
    data?.phone?.calls &&
    data.phone.verified &&
    data?.limits?.phone &&
    data.limits.call
  const texts = !!(
    !working?.nap &&
    data?.phone?.verified &&
    data.phone.sms &&
    data.limits.phone &&
    data.limits.sms
  )
  visible('per-phone', !!enabled || texts)
  txt(
    'phone-option-label',
    texts
      ? enabled
        ? 'Text me when due and call if unacknowledged'
        : 'Text me when due'
      : 'Call my verified number if still unacknowledged',
  )
  visible('planned-text', texts)
  txt(
    'planned-text',
    texts ? textPlan(working?.previewDue, $('use-phone').checked, working?.hasJump) : '',
  )
  visible('planned-call', important)
  const due = working?.previewDue
  const at = due ? due + (data?.preferences?.callDelay ?? 5) * 60000 : null
  txt(
    'planned-call',
    important && data && (!texts || (enabled && $('use-phone').checked))
      ? callPlan(at, !enabled || $('use-phone').checked)
      : '',
  )
}
$('use-phone').onchange = showPhoneOption
let queuedDraft = null,
  setupNext = false
function typedTime() {
  return $('date-wrap').hidden
    ? $('phrase').value.trim()
    : $('date').value && $('time').value
      ? $('date').value + 'T' + $('time').value + (working?.secondFold ? ' [second]' : '')
      : ''
}
function pickInstant(due, exact = '') {
  working.secondFold = !!exact.endsWith(' [second]')
  const date = parts(due)
  $('date').value = date.day
  const seconds = new Date(due).getUTCSeconds()
  $('time').step = seconds ? '1' : '60'
  $('time').value = date.time + (seconds ? ':' + pad(seconds) : '')
}
// Keep relative previews current without polling the API. Snoozing a future
// reminder counts from its original due time until that time has passed.
function tickPreview(now = Date.now()) {
  const f = working
  if (!f?.delayMs) return
  const anchor = (f.nap && f.original?.due) || 0
  const due = Math.max(anchor, now) + f.delayMs
  f.previewDue = due
  const clock = format(due, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    ...(f.delayMs < 120000 ? { second: '2-digit' } : {}),
    timeZoneName: 'short',
  })
  txt(
    'preview',
    (anchor > now ? 'From the scheduled time' : 'If saved now') + ' · ' + clock + f.suffix,
  )
  showPhoneOption()
}
setInterval(() => {
  if (!document.hidden && working?.delayMs) tickPreview()
}, 1000)
function preview() {
  const n = ++previewID,
    form = working,
    when = typedTime(),
    rule = form.rule
  resetReading()
  $('save').disabled = false
  form.resolved = null
  form.canAsk = false
  form.previewDue = null
  form.delayMs = null
  txt('time-announcement', '')
  showPhoneOption()
  clearTimeout(previewTimer)
  visible('form-error', false)
  $('repeat').value = rule
  txt('preview', when ? 'Checking time…' : 'Enter a date or choose a shortcut.')
  let pending
  async function resolve() {
    if (!when) return null
    try {
      const m = form.nap && form.original
      const t = await api('preview', {
        when,
        rule,
        ...(m && { snooze: { id: m.id, version: m.version } }),
      })
      if (n !== previewID || form !== working) return null
      if (t.unresolved) {
        $('save').disabled = true
        form.canAsk = t.canAsk
        wallWarning(
          t.canAsk ? 'I need a little more context. Pick a date or ask for suggestions.' : t.reason,
        )
        if (t.canAsk) visible('ask-time', true)
        if (t.choices?.length) showTimeChoices(t.choices)
        return null
      }
      form.resolved = t
      form.previewDue = t.due
      showPhoneOption()
      customRule(t)
      $('repeat').value = t.rule
      const repeat = Array.from($('repeat').options).find((o) => o.value === t.rule)?.text
      form.suffix =
        (t.rule === 'once' ? '' : ' · ' + repeat) + (t.ambiguous && t.hint ? ' · ' + t.hint : '')
      form.delayMs = t.delayMs
      if (form.delayMs) tickPreview()
      else {
        txt('preview', t.label + (t.hint ? ' · ' + t.hint : '') + (t.ambiguous ? '' : form.suffix))
        drawReading(t)
      }
      // Announce the result of typing, not every second on the ticking clock.
      txt('time-announcement', $('preview').textContent)
      return t
    } catch (e) {
      if (previewID === n) {
        $('save').disabled = true
        wallWarning(e.message)
        txt('time-announcement', e.message)
      }
      return null
    }
  }
  // Flush the debounce on a fast click or submit. A slow response must not
  // update another phrase or a new dialog. Reuse the same request throughout.
  form.read = () => {
    if (n !== previewID || form !== working) return null
    clearTimeout(previewTimer)
    return (pending ??= resolve())
  }
  if (when) previewTimer = setTimeout(form.read, 350)
}
function mode(date) {
  visible('phrase-wrap', !date)
  visible('date-wrap', date)
  $('phrase').required = !date
  $('date').required = $('time').required = date
  const buttons = Array.from($('presets').querySelectorAll('button'))
  const phrase = $('phrase').value.trim()
  const preset = date ? 'date' : buttons.some((b) => b.dataset.time === phrase) ? phrase : 'type'
  for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.time === preset))
  preview()
}
for (const b of $('presets').querySelectorAll('button'))
  b.onclick = async () => {
    const choice = b.dataset.time
    working.source = null
    if (choice === 'type') {
      if (!$('date-wrap').hidden) $('phrase').value = typedTime().replace('T', ' ')
      mode(false)
      $('phrase').focus()
      $('phrase').select()
      return
    }
    if (choice === 'date') {
      if (!$('date-wrap').hidden) return
      const read = working.read,
        t = await read()
      if (read !== working?.read) return
      if (t) {
        tickPreview()
        pickInstant(working.previewDue ?? t.due, t.exact)
        working.rule = t.rule
      }
      mode(true)
      return
    }
    $('phrase').value = choice
    mode(false)
  }
$('phrase').oninput = () => {
  working.source = null
  mode(false)
}
for (const n of ['date', 'time'])
  $(n).oninput = () => {
    working.source = null
    working.secondFold = false
    preview()
  }
$('repeat').onchange = async () => {
  const form = working,
    read = form.read,
    choice = $('repeat').value,
    change = ++form.change
  const t = await read()
  if (read !== working?.read || change !== form.change) return
  // When the text itself repeats, anchor a manual override to that first
  // date. Otherwise even an explicit "Once" would silently repeat.
  form.rule = choice
  if (t?.fromPhrase && t.rule !== choice) {
    tickPreview()
    pickInstant(working.previewDue ?? t.due, t.exact)
    mode(true)
  } else preview()
}
$('important').onchange = () => {
  $('escalate').checked = $('important').checked
  showPhoneOption()
}
function customRule(t) {
  for (const o of Array.from($('repeat').options))
    if (o.value?.startsWith('r1.') && o.value !== t?.rule) o.remove()
  if (t?.repeatLabel && !Array.from($('repeat').options).some((o) => o.value === t.rule))
    $('repeat').append(selectOption(t.rule, t.repeatLabel))
}
function openForm(payload = {}) {
  if (!data.preferences.zone) {
    queuedDraft = payload
    navigate('list')
    $('welcome-zone').focus()
    flash('Save your time zone to continue.')
    return
  }
  const { item, draft, nap = false, token } = payload
  const info = draft?.input || item || {}
  customRule(info)
  const jump = draft?.jump || item?.jump
  const editing = !!(item || draft?.edit)
  const original = item || data.items.find((x) => x.id === draft?.nap?.id)
  working = {
    token,
    item,
    nap,
    original,
    hasJump: !!jump,
    rule: nap ? 'once' : info.rule || 'once',
    change: 0,
  }
  txt('compose-title', nap ? 'Snooze reminder' : editing ? 'Edit reminder' : 'New reminder')
  txt('save', nap ? 'Snooze' : editing ? 'Save changes' : 'Set reminder')
  visible('source', !!jump)
  $('source').href = jump || '/app'
  visible('note-wrap', !nap)
  visible('alert-options', !nap)
  visible('repeat-wrap', !nap)
  $('note').required = !nap && !jump
  $('note').value = info.note || ''
  const date = parts(item?.due > Date.now() + MIN_MS ? item.due : Date.now() + 3600000)
  $('date').value = (!item && !draft && chosen) || date.day
  $('time').value = !item && chosen && chosen !== parts(Date.now()).day ? '09:00' : date.time
  $('phrase').value = nap ? '10m' : info.when && info.when !== 'picker' ? info.when : '1h'
  $('time').step = '60'
  if (item?.due > Date.now() + MIN_MS && !nap)
    pickInstant(item.due, item.zone === tz() ? item.exact : undefined)
  if (draft?.initial && !item) {
    pickInstant(draft.initial.due, draft.initial.exact)
    working.rule = draft.initial.rule
  }
  $('important').checked = !!info.important
  $('escalate').checked = info.escalate ?? !!info.important
  const n = Math.min(data.preferences.follow, data.limits.repeats)
  txt(
    'escalate-copy',
    n
      ? 'Follow up by DM after ' +
          (n === 1 ? '5 minutes' : '5 and 15 minutes') +
          ' if unacknowledged'
      : 'Follow-ups are off in Settings',
  )
  $('persistent').value = String(info.persistent || 0)
  $('persistent').disabled = !n && !info.persistent
  $('persistent').onchange = () => {
    $('escalate').disabled = !n || !!+$('persistent').value
    visible('standard-followups', !+$('persistent').value)
    visible('nudge-hint', !!+$('persistent').value)
  }
  $('persistent').onchange()
  $('use-phone').checked = info.phone !== false
  showPhoneOption()
  visible('form-error', false)
  mode(
    !!(
      draft?.initial ||
      (item && !nap) ||
      (chosen && !nap) ||
      (draft && (!info.when || info.when === 'picker'))
    ),
  )
  $('compose').showModal()
  $('compose').scrollTop = 0
  if (!nap && !editing) $('note').focus({ preventScroll: true })
}
const MIN_MS = 60000
on('new', () => openForm())
$('compose').onclose = () => {
  working = null
  previewID++
  clearTimeout(previewTimer)
  if (location.hash.startsWith('#draft') || location.hash.startsWith('#item'))
    history.replaceState(null, '', '/app')
}
const once = () =>
  btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')
submit('form', async () => {
  const { item, nap, token, read, change } = working
  const resolved = await read()
  if (read !== working?.read || change !== working.change) return
  if (!resolved) {
    if ($('date-wrap').hidden && $('ask-time').hidden && $('time-options').hidden)
      $('phrase').focus()
    throw Error('Confirm a time before saving.')
  }
  // Use the exact previewed wall time across midnight. Only elapsed delays
  // should continue to move while the composer stays open.
  const when = resolved.delayMs ? typedTime() : resolved.exact || typedTime()
  const expectedZone = resolved.zone || data.preferences.zone
  const input = nap
    ? { when }
    : {
        when,
        rule: resolved.rule,
        note: $('note').value.trim(),
        important: $('important').checked,
        escalate: $('escalate').checked,
        ...(+$('persistent').value || item?.persistent
          ? { persistent: +$('persistent').value }
          : {}),
        phone: $('use-phone').checked,
      }
  if (!input.when) throw Error('Choose a time.')
  // A wall-time field only carries whole seconds. A note-only edit must
  // retain the exact instant and the original cadence of a snoozed series.
  if (
    item &&
    !nap &&
    !resolved.delayMs &&
    item.rule === resolved.rule &&
    Math.floor(item.due / 1000) === Math.floor(resolved.due / 1000)
  )
    delete input.when
  let result = item
    ? await api('change', {
        id: item.id,
        version: item.version,
        action: nap ? 'snooze' : 'edit',
        expectedZone,
        ...input,
      })
    : await api('create', { draft: token, input, expectedZone, once: (working.once ??= once()) })
  if (result.duplicate) {
    if (read !== working?.read || change !== working.change) return
    const d = result.duplicate
    if (
      !window.confirm(
        'You already have “' +
          d.note +
          '” at ' +
          format(d.due, { dateStyle: 'medium', timeStyle: 'short' }) +
          '. Schedule both?',
      )
    )
      return
    result = await api('create', {
      draft: token,
      input,
      expectedZone,
      once: working.once,
      keepBoth: d.mark,
    })
    if (result.duplicate) throw Error('Your list changed. Check again before saving.')
  }
  $('compose').close()
  resetFinder()
  chosen = ''
  currentMonth = parts(result.item.due).day.slice(0, 7)
  navigate('list')
  await refresh()
  if (!data || data.suspended) return
  const saved = result.item
  if (item && item.version === saved.version) return flash('No changes.')
  const edited = saved.version > 1
  flash(
    (nap ? 'Snoozed until ' : edited ? 'Saved for ' : 'Scheduled for ') +
      format(result.item.due, {
        dateStyle: 'medium',
        timeStyle: showSeconds(result.item.due) ? 'medium' : 'short',
      }),
    false,
    edited ? saved : null,
  )
})
