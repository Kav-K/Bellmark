// Render the month grid and filtered reminder list using text nodes.
$('search').oninput = () => draw()
$('show').onchange = () => draw()
function resetFinder() {
  $('search').value = ''
  $('show').value = 'all'
}
// Retain the action on the item after the short confirmation has gone away.
// The server checks the account, edit deadline and version again on every click.
const undoing = new Set()
let expiryTimer,
  dueTimer,
  recoveryTimer,
  recoveryPage = 0,
  recoveryRequest = 0
function undoControl({ id, version, undoUntil, undoKind }, label) {
  const key = id + ':' + version
  const control = button(
    label,
    (event) => {
      if (undoing.has(key)) return
      run(event.currentTarget, async () => {
        undoing.add(key)
        try {
          const { item } = await api('undo', { id, version })
          if (!data || data.suspended) return
          const day = parts(item.due).day
          if (chosen) chosen = day
          currentMonth = day.slice(0, 7)
          await refresh()
          if (!data || data.suspended) return
          if (!item.state.dm) flash('Restored as due. Snooze for another alert.')
          else {
            const result = !undoKind
              ? 'Edit undone.'
              : undoKind === 'series'
                ? 'Series restored.'
                : item.rule === 'once'
                  ? 'Reminder restored.'
                  : 'Occurrence restored.'
            flash(result + ' ' + format(item.due, { dateStyle: 'medium', timeStyle: 'short' }))
          }
        } catch (error) {
          // A different tab or Discord may already have changed it.
          if (data) await refresh().catch(() => {})
          throw error
        } finally {
          undoing.delete(key)
        }
      })
    },
    'undo',
  )
  control.title = 'Undo until ' + format(undoUntil, { timeStyle: 'medium' })
  control.dataset.until = undoUntil
  control.dataset.edit = key
  return control
}
// Removed notes are fetched only while this private section is open.
// Clear them on expiry, sign-out, account changes and stale responses.
function resetRecovery() {
  recoveryRequest++
  clearTimeout(recoveryTimer)
  recoveryPage = 0
  $('recover').open = false
  visible('recover', false)
  $('recent').replaceChildren()
}
function updateRecovery() {
  if (!data?.recentCount) return resetRecovery()
  visible('recover', true)
  txt('recent-title', 'Recently removed (' + data.recentCount + ')')
  if ($('recover').open) showRemoved(recoveryPage)
}
$('recover').ontoggle = () => {
  if ($('recover').open) showRemoved(0)
  else {
    recoveryRequest++
    clearTimeout(recoveryTimer)
    $('recent').replaceChildren()
  }
}
async function showRemoved(page) {
  const request = ++recoveryRequest
  const list = $('recent')
  clearTimeout(recoveryTimer)
  list.replaceChildren()
  try {
    const start = performance.now()
    const result = await api('recent', { page })
    if (request !== recoveryRequest || !$('recover').open || !data || data.suspended) return
    data.recentCount = result.total
    if (!result.total) return resetRecovery()
    recoveryPage = result.page
    txt('recent-title', 'Recently removed (' + result.total + ')')
    let earliest = Infinity
    for (const item of result.items) {
      // A device clock ahead of the service must not cause a retry loop.
      const left = item.undoUntil - result.asOf - (performance.now() - start)
      earliest = Math.min(earliest, left)
      if (left <= 0) continue
      const row = node('article')
      const info = node('div')
      const status =
        item.undoKind === 'done'
          ? 'Done'
          : item.undoKind === 'series'
            ? 'Series cancelled'
            : 'Cancelled'
      const scheduled = format(item.due, { dateStyle: 'medium', timeStyle: 'short' })
      info.append(
        node('strong', '', item.note),
        node('p', 'fine', status + ' · ' + scheduled),
        node('p', 'fine', 'Restore until ' + format(item.undoUntil, { timeStyle: 'medium' })),
      )
      const restore = undoControl(item, 'Restore')
      restore.setAttribute('aria-label', 'Restore ' + item.note)
      row.append(info, restore)
      list.append(row)
    }
    if (result.pages > 1) {
      const nav = node('nav')
      if (result.page)
        nav.append(button('Previous', () => showRemoved(result.page - 1), 'textlink'))
      nav.append(node('span', 'fine', result.page + 1 + ' of ' + result.pages))
      if (result.page + 1 < result.pages)
        nav.append(button('Next', () => showRemoved(result.page + 1), 'textlink'))
      list.append(nav)
    }
    if (earliest < Infinity)
      recoveryTimer = setTimeout(() => showRemoved(recoveryPage), Math.max(earliest, 1000))
  } catch {
    if (request === recoveryRequest)
      list.replaceChildren(button('Retry loading reminders', () => showRemoved(page), 'textlink'))
  }
}
function syncUndoButtons() {
  clearTimeout(expiryTimer)
  const active = document.querySelector('#toast:not([hidden]) .undo')?.dataset.edit
  const now = Date.now()
  let next = Infinity
  for (const el of document.querySelectorAll('#list .undo')) {
    const left = Number(el.dataset.until) - now
    if (left <= 0) el.remove()
    else {
      el.classList.toggle('in-toast', el.dataset.edit === active)
      next = Math.min(next, left)
    }
  }
  if (next < Infinity) expiryTimer = setTimeout(syncUndoButtons, next)
}
function draw() {
  clearTimeout(dueTimer)
  // Switch to completion controls at the deadline even without a network refresh.
  const nowMs = Date.now()
  const nextDue = data.items.find((m) => m.due > nowMs)
  if (nextDue && nextDue.due - nowMs <= 2147483647)
    dueTimer = setTimeout(() => {
      if (data && !data.suspended) draw()
    }, nextDue.due - nowMs)
  const q = $('search').value.trim().toLocaleLowerCase(),
    which = $('show').value
  visible('finder', !!data.items.length)
  const matches = data.items.filter(
    (r) =>
      (!q || r.note.toLocaleLowerCase().includes(q)) &&
      (which === 'all' ||
        (which === 'important' && r.important) ||
        (which === 'repeat' && r.rule !== 'once') ||
        (which === 'link' && !!r.jump) ||
        (which === 'due' && r.due <= Date.now())),
  )
  const [y, m] = currentMonth.split('-').map(Number)
  const start = new Date(Date.UTC(y, m - 1, 1)),
    n = new Date(Date.UTC(y, m, 0)).getUTCDate()
  const now = parts(Date.now()).day
  const counts = {}
  matches.forEach((r) => {
    const d = parts(r.due).day
    counts[d] = (counts[d] || 0) + 1
  })
  txt('month', format(start, { month: 'long', year: 'numeric' }, 'UTC'))
  const days = $('days')
  days.replaceChildren()
  for (let i = 0; i < (start.getUTCDay() + 6) % 7; i++) days.append(node('span'))
  for (let day = 1; day <= n; day++) {
    const stamp = currentMonth + '-' + pad(day),
      c = counts[stamp] || 0
    const b = button(
      day,
      () => {
        chosen = chosen === stamp ? '' : stamp
        draw()
        $('d' + stamp)?.focus({ preventScroll: true })
      },
      'day',
    )
    b.id = 'd' + stamp
    b.setAttribute('aria-label', dateTitle(stamp) + ' · ' + c + ' reminder' + (c === 1 ? '' : 's'))
    b.setAttribute('aria-pressed', String(chosen === stamp))
    if (c) b.classList.add('has-event')
    if (stamp === now) b.setAttribute('aria-current', 'date')
    days.append(b)
  }
  txt('agenda-title', chosen ? dateTitle(chosen) : 'All reminders')
  const list = $('list')
  list.replaceChildren()
  const items = matches.filter((r) => !chosen || parts(r.due).day === chosen)
  if (!items.length) {
    const div = node('div', 'empty')
    if (data.items.length && (which !== 'all' || q)) {
      div.append(
        node('h3', '', 'No matching reminders.'),
        button('Clear filters', () => {
          resetFinder()
          chosen = ''
          draw()
        }),
      )
      list.append(div)
      return
    }
    div.append(node('h3', '', chosen ? 'Nothing scheduled for this day.' : 'Your list is clear.'))
    div.append(
      node(
        'p',
        '',
        chosen
          ? 'Choose another day or create a reminder for this date.'
          : 'Choose Apps → Bellmark → Remind me on a Discord message, or add your first reminder here.',
      ),
    )
    if (data.preferences.installed) div.append(button('New reminder', () => openForm(), 'primary'))
    list.append(div)
    return
  }
  for (const m of items) {
    const el = node('article', 'item' + (m.important ? ' important' : ''))
    const tag = node('div', 'item-time'),
      due = m.due <= nowMs
    const tm = node(
      'time',
      '',
      format(m.due, {
        hour: 'numeric',
        minute: '2-digit',
        ...(showSeconds(m.due) ? { second: '2-digit' } : {}),
      }),
    )
    tm.dateTime = new Date(m.due).toISOString()
    tag.append(
      tm,
      node(
        'span',
        '',
        format(m.due, {
          weekday: 'short',
          month: 'short',
          day: 'numeric',
          ...(new Date(m.due).getFullYear() !== new Date().getFullYear() && { year: 'numeric' }),
        }),
      ),
    )
    if (due) tag.append(node('b', 'due', 'Due'))
    if (m.undoUntil > nowMs)
      tag.append(
        undoControl(
          m,
          m.undoKind === 'skip'
            ? 'Undo skip'
            : m.undoKind === 'complete'
              ? 'Undo completion'
              : 'Undo edit',
        ),
      )
    const body = node('div', 'item-body'),
      labels = []
    if (m.important) labels.push('Important')
    if (m.rule !== 'once')
      labels.push(
        m.repeatLabel ||
          Array.from($('repeat').options).find((o) => o.value === m.rule)?.text ||
          m.rule,
      )
    if (m.persistent)
      labels.push(
        'Until done · ' + (m.persistent < 60 ? m.persistent + ' min' : m.persistent / 60 + ' hr'),
      )
    else if (m.escalate && data.preferences.follow && data.limits.repeats) labels.push('Follow-ups')
    if (m.zone !== tz() && m.rule !== 'once') labels.push(m.zone)
    if (m.state.dm === 'sent') labels.push('DM sent')
    if (labels.length) body.append(node('div', 'line-tags', labels.join(' · ')))
    body.append(node('h3', '', m.note))
    if (m.jump) {
      const a = node('a', 'jump', 'Jump to message ↗')
      a.href = m.jump
      a.target = '_blank'
      a.rel = 'noreferrer'
      body.append(a)
    }
    const states = {
      blocked: 'blocked',
      limit: 'limit reached',
      quiet: 'quiet hours',
      failed: 'failed',
      missed: 'missed',
      uncertain: 'delivery unknown',
      paused: 'paused',
      off: 'off',
      accepted: 'submitted',
    }
    const notices = []
    if (due && !m.state.dm) notices.push('Restored. Snooze to get another alert.')
    if (m.important && m.state.call === 'waiting' && m.callAt && m.callAt > Date.now()) {
      notices.push(callPlan(m.callAt, m.phone))
    }
    if (
      m.state.sms === 'waiting' &&
      data.phone?.sms &&
      data.limits?.phone &&
      data.limits?.sms &&
      m.due > Date.now()
    )
      notices.push(textPlan(m.due, m.phone, !!m.jump))
    if (data.phone?.calls && m.state.call === 'waiting' && m.callAt && m.callAt <= Date.now())
      notices.push('Call queued. Mark done to stop it.')
    if (data.phone?.calls && m.state.call === 'working') notices.push('Requesting call')
    if (m.state.call === 'sent') notices.push('Call placed')
    if (data.phone?.sms && m.state.sms === 'waiting' && m.due <= Date.now())
      notices.push('Text queued. Mark done to stop it.')
    if (m.state.sms === 'sent') notices.push('Text sent')
    for (const [field, name] of [
      ['dm', 'DM'],
      ['sms', 'Text'],
      ['call', 'Call'],
    ]) {
      const state = m.state[field]
      if (field !== 'dm' && !data.phone?.[field === 'sms' ? 'sms' : 'calls']) continue
      if (states[state]) notices.push(name + ' ' + states[state])
    }
    if (notices.length) body.append(node('p', 'fine', notices.join(' · ')))
    if (m.next)
      body.append(
        node(
          'p',
          'fine',
          'Next occurrence ' +
            format(m.next, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }),
        ),
      )
    const actions = node('div', 'item-actions')
    if (due)
      actions.append(
        button(
          m.rule === 'once' ? '✓ Done' : '✓ Done this time',
          (e) => change(m, 'done', e.currentTarget),
          'small positive',
        ),
      )
    actions.append(
      button(due ? 'Reschedule' : 'Edit or reschedule', () => openForm({ item: m }), 'small'),
      button('Snooze', () => openForm({ item: m, nap: true }), 'small'),
    )
    if (!due && m.rule !== 'once')
      actions.append(button('Skip this one', (e) => change(m, 'skip', e.currentTarget), 'small'))
    actions.append(
      button(
        m.rule === 'once' ? 'Cancel' : 'Cancel series',
        () =>
          notice(
            m.rule === 'once' ? 'Cancel this reminder?' : 'Cancel this and all future occurrences?',
            m.note,
            'Confirm cancellation',
            () => change(m, 'cancel'),
          ),
        'small danger',
      ),
    )
    body.append(actions)
    el.append(tag, body)
    list.append(el)
  }
  syncUndoButtons()
}
function moveMonth(n) {
  const [y, m] = currentMonth.split('-').map(Number)
  currentMonth = new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7)
  chosen = ''
  draw()
}
on('prev', () => moveMonth(-1))
on('next', () => moveMonth(1))
on('now', () => {
  chosen = parts(Date.now()).day
  currentMonth = chosen.slice(0, 7)
  draw()
})
on('all', () => {
  chosen = ''
  draw()
})
on('refresh', (e) => run(e.currentTarget, () => refresh()))
function change(m, action, el) {
  return run(el, async () => {
    const r = await api('change', { id: m.id, version: m.version, action })
    await refresh()
    if (!data || data.suspended) return
    flash(
      action === 'cancel'
        ? m.rule === 'once'
          ? 'Reminder cancelled.'
          : 'Series cancelled.'
        : r.item
          ? (action === 'skip' ? 'Skipped. Next ' : 'Done. Next ') +
            format(r.item.due, { dateStyle: 'medium', timeStyle: 'short' })
          : 'Done.',
      false,
      r.item || r.undo,
    )
  })
}
