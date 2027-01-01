'use strict'
;(() => {
  const $ = (n) => document.getElementById(n),
    monitor = document.body.dataset.surface === 'monitor'
  const endpoint = monitor ? '/api/bellmark' : '/api/admin',
    csrfHeader = monitor ? 'x-status-csrf' : 'x-owner-csrf'
  const fields = $('fields'),
    button = $('submit')
  let snap = null,
    token = '',
    busy = false,
    dirty = false
  const fmt = new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 5,
  })
  const cash = (amount) => fmt.format(amount / 1e6)
  const date = (a) => new Date(a).toLocaleString()
  const text = (id, value) => ($(id).textContent = String(value))
  function tag(name, value) {
    const item = document.createElement(name)
    if (value != null) item.textContent = String(value)
    return item
  }
  function row(root, values) {
    const tr = tag('tr')
    for (const v of values) tr.append(tag('td', v))
    $(root).append(tr)
  }
  function block(root, values) {
    $(root).replaceChildren()
    for (const [name, val] of Object.entries(values)) {
      const el = tag('div')
      el.append(tag('span', name), tag('strong', val))
      $(root).append(el)
    }
  }
  function paintUsage(s) {
    const capacity = s.capacity
    const level = capacity?.level || 'unavailable'
    const status = $('usage-status')
    const headings = {
      ok: 'No capacity warnings.',
      warn: 'Needs attention',
      critical: 'Check delivery and capacity',
      full: 'A limit has been reached',
      past: 'Recent peaks',
      unavailable: 'Usage unavailable. Refresh to check before changing limits.',
    }
    const messages = capacity?.alerts || []
    const copy = messages.map((a) => a.message).join('\n')
    if (status.dataset.level !== level || status.dataset.copy !== copy) {
      status.dataset.level = level
      status.dataset.copy = copy
      status.replaceChildren(tag('strong', headings[level] || headings.unavailable))
      if (messages.length) {
        const list = tag('ul')
        for (const a of messages) list.append(tag('li', a.message))
        status.append(list)
      }
    }
    const area = $('allowances')
    area.replaceChildren()
    for (const r of [...(capacity?.rows || []), ...(capacity?.timeRows || [])]) {
      const item = tag('div'),
        bar = tag('progress')
      item.dataset.level = r.level
      bar.max = r.limit || 1
      bar.value = Math.min(r.limit, r.used)
      bar.setAttribute('aria-label', r.label)
      bar.setAttribute('aria-valuetext', r.reading)
      item.append(tag('span', r.label), tag('strong', r.reading), bar, tag('small', r.detail))
      area.append(item)
    }
    text(
      'usage-time',
      s.phone ? 'Checked ' + new Date(s.phone.asOf).toLocaleTimeString() : 'No current reading',
    )
  }
  function timeSpending(s) {
    const root = $('time-service')
    if (!root) return
    root.hidden = !Object.hasOwn(s.limits, 'ai')
    if (root.hidden) return
    const a = s.assistant
    if (!a) {
      text('time-model', 'Unavailable')
      $('time-meters').replaceChildren()
      text('time-costs', 'Unable to read the time ledger. Check again before changing the budget.')
      return
    }
    const usd = (n) => fmt.format(n / 1e9)
    text('time-model', a.model + (a.management ? ' · GPT-6.3 Astra' : ''))
    block('time-meters', {
      'Requests · 24 hours': a.recent,
      'Answers · 24 hours': a.answered,
      'OpenAI · 24 hours': usd(a.dayCharged),
      'OpenAI · lifetime': usd(a.charged),
      ...(a.management
        ? {
            '/manage · requests': a.management.requests,
            '/manage · included above': usd(a.management.charged),
          }
        : {}),
      'Unsettled holds': usd(Math.max(0, a.committed - a.charged)),
      'Awaiting export': Math.max(0, a.pending - a.running),
    })
    text(
      'time-costs',
      a.requests.toLocaleString() +
        ' requests to date · ' +
        a.input.toLocaleString() +
        ' input tokens · ' +
        a.output.toLocaleString() +
        ' output tokens · ' +
        a.issues +
        ' issues in 24 hours',
    )
  }
  const receipts = ownerHistory({ $, tag, network, monitor, text, date })
  function renderSummary(s) {
    receipts.paint(s.delivery)
    timeSpending(s)
    paintUsage(s)
    const g = s.gateway,
      phone = s.phone
    block('meters', {
      'Discord gateway': g.connected ? 'Connected' : 'Reconnecting',
      Accounts: s.people,
      'Active reminders': s.active,
      'Overdue jobs': s.overdue,
      'Verified phones': phone?.verified ?? 'Unavailable',
      'Text delivery': !phone
        ? 'Unavailable'
        : !phone.smsEnabled || !s.limits.phone || !s.limits.sms || !s.limits.allSms || phone.stopped
          ? 'Paused'
          : phone.smsDetails
            ? 'Optional details'
            : 'Generic only',
      'Reported SMS segments': phone?.smsParts ?? 'Unavailable',
      'Voice lines in use': phone?.line
        ? phone.line.occupied + ' of ' + phone.line.capacity
        : 'Unavailable',
      'Apple push': s.push?.ios ? 'Configured' : 'Unavailable',
      'Apple certificate': Number.isFinite(s.push?.appleDays)
        ? s.push.appleDays + ' days left'
        : 'Unavailable',
      'Android push': s.push?.android ? 'Configured' : 'Unavailable',
      'Push alerts waiting': s.pushQueue?.waiting ?? 0,
      'Longest push wait': (s.pushQueue?.oldestSeconds ?? 0) + 's',
      'Calls waiting': s.callQueue?.waiting ?? 0,
      'Texts waiting': s.textQueue?.waiting ?? 0,
      'Longest call wait': (s.callQueue?.oldestSeconds ?? 0) + 's',
      'Carrier capacity': phone?.line?.backingOff
        ? 'Retrying shortly'
        : phone?.line
          ? 'Normal'
          : 'Unavailable',
    })
    $('charges').replaceChildren()
    $('daily-table').replaceChildren()
    if (phone) {
      const cap = s.limits.capCents * 10000
      text('amount', cash(phone.committed) + ' reserved of ' + cash(cap))
      text(
        'left',
        cash(Math.max(0, cap - phone.committed)) +
          ' remaining · ' +
          cash(phone.billed) +
          ' reported by Twilio',
      )
      text('daily', cash(phone.day) + ' / ' + cash(s.limits.dayCents * 10000) + ' in the last day')
      $('progress').value = cap ? Math.min(100, (phone.committed * 100) / cap) : 100
      for (const [kind, label] of Object.entries({
        verify: 'Verification calls',
        sms: 'Texts and confirmations',
        call: 'Important and test calls',
      })) {
        const b = phone.byKind.find((r) => r.kind === kind) || {}
        row('charges', [
          label,
          b.n || 0,
          b.priced || 0,
          b.n && !b.priced ? 'Pending' : cash(b.billed || 0),
          cash(b.held || 0),
          b.failed || 0,
        ])
      }
      text(
        'accounting',
        (phone.stopped
          ? 'Provider rate check required. Phone sending stopped. '
          : s.limits.phone
            ? ''
            : 'Phone sending is paused. ') +
          cash(phone.unpriced) +
          ' reserved without a confirmed price · ' +
          (phone.pendingExport || 0) +
          ' awaiting export · ' +
          date(phone.asOf),
      )
      for (const r of phone.byDay)
        row('daily-table', [
          new Date(r.day * 86400000).toISOString().slice(0, 10),
          r.n,
          cash(r.billed),
          cash(r.held),
        ])
      if (!phone.byDay.length) row('daily-table', ['No attempts in the past month', '—', '—', '—'])
    } else {
      text('amount', 'Phone ledger unavailable')
      text('left', 'Check the service before changing phone limits.')
      text('daily', '')
      text('accounting', '')
      $('progress').removeAttribute('value')
    }
  }
  function paint(s) {
    snap = s
    dirty = false
    $('owner-views').hidden = false
    $('summary').hidden = directory.active()
    renderSummary(s)
    fields.replaceChildren()
    for (const [key, [, min, max, label]] of Object.entries(s.expandedSpec || s.spec)) {
      if (['active', 'phone', 'allVerify', 'ai'].includes(key))
        fields.append(
          tag(
            'h3',
            key === 'active'
              ? 'Discord'
              : key === 'phone'
                ? 'Phone alerts'
                : key === 'ai'
                  ? 'Scheduling and management · OpenAI'
                  : 'Shared daily limits and phone budget',
          ),
        )
      const wrap = tag('label'),
        input = tag('input')
      input.name = key
      if (key === 'phone') {
        input.type = 'checkbox'
        input.checked = !!s.limits[key]
      } else {
        input.type = 'number'
        input.min = min
        input.max = max
        input.step = 1
        input.value = s.limits[key]
        input.readOnly = min === max
        input.required = true
      }
      wrap.append(tag('span', label), input)
      if (key !== 'phone') wrap.append(tag('small', min + '–' + max))
      fields.append(wrap)
    }
    text(
      'stamp',
      'Version ' +
        s.rev +
        ' · ' +
        (s.via === 'initial'
          ? 'Initial settings'
          : s.via === 'monitor'
            ? 'Saved in Monitor'
            : 'Saved in Remind') +
        ' · ' +
        date(s.changed),
    )
    $('changes').replaceChildren()
    for (const v of s.history)
      $('changes').append(
        tag(
          'li',
          date(v.at) + ' · ' + v.via + ' · ' + v.touched.map((k) => s.spec[k]?.[3] || k).join(', '),
        ),
      )
    if (!s.history.length) $('changes').append(tag('li', 'No changes yet.'))
    const m = s.metrics
    block('totals', {
      New: m.created || 0,
      'DMs sent': (m.dm_sent || 0) + (m.again1_sent || 0) + (m.again2_sent || 0),
      'DMs blocked': m.dm_blocked || 0,
      'DM failures': (m.dm_failed || 0) + (m.dm_missed || 0),
      Completed: m.done || 0,
      Snoozed: m.snooze || 0,
      Moved: (m.edit || 0) + (m.reschedule || 0),
      Cancelled: m.cancel || 0,
    })
    text('status', 'Updated ' + date(Date.now()) + ' · Shared by Monitor and Remind')
    button.disabled = $('discard').disabled = true
  }
  function values() {
    return Object.fromEntries(
      Array.from(fields.querySelectorAll('input')).map((i) => [
        i.name,
        i.type === 'checkbox' ? +i.checked : i.valueAsNumber,
      ]),
    )
  }
  fields.oninput = () => {
    dirty = Object.entries(values()).some(([k, v]) => v !== snap.limits[k])
    button.disabled = $('discard').disabled = !dirty || busy
    text('feedback', dirty ? 'Unsaved changes' : '')
  }
  async function network(route, body) {
    const res = await fetch(route, {
      method: body ? 'POST' : 'GET',
      cache: 'no-store',
      redirect: 'error',
      credentials: 'same-origin',
      headers: body ? { [csrfHeader]: token, 'Content-Type': 'application/json' } : {},
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    })
    if (res.status === 401) {
      document.body.replaceChildren()
      location.replace('/owner/login')
      throw Error('Sign in again.')
    }
    const r = await res.json()
    if (!res.ok) throw Error(r.error || 'Update unavailable.')
    return r
  }
  const directory = ownerUsers({ $, tag, network, monitor, text, date, onOverview: checkLive })
  async function refresh(save = false) {
    if (busy) return
    busy = true
    const body = save ? { limits: values(), rev: snap.rev } : null
    for (const i of fields.querySelectorAll('input')) i.disabled = true
    button.disabled = $('discard').disabled = $('refresh').disabled = true
    text('feedback', save ? 'Saving…' : '')
    try {
      const s = await network('/api/owner/session')
      if (!s.authenticated || !s.csrf) {
        location.replace('/owner/login')
        return
      }
      token = s.csrf
      const r = await network(endpoint, body)
      const first = !snap
      paint(r)
      if (first && location.hash === '#users') directory.show()
      text('feedback', save ? 'Saved on both sites.' : '')
    } catch (e) {
      const message =
        e.name === 'TypeError' ? 'Service unavailable. Refresh before retrying.' : e.message
      text('status', message)
      text('feedback', message)
    } finally {
      busy = false
      button.disabled = $('discard').disabled = !dirty
      $('refresh').disabled = false
      for (const i of fields.querySelectorAll('input')) i.disabled = false
    }
  }
  // Update live traffic even while editing. Never replace a draft or its
  // revision with data returned by a background request.
  let polling = false
  async function checkLive() {
    if (document.hidden || !snap || busy || polling || directory.active()) return
    const old = snap
    polling = true
    try {
      const fresh = await network(endpoint)
      if (busy || snap !== old || document.hidden) return
      if (!dirty && old.rev !== fresh.rev) {
        paint(fresh)
        return
      }
      renderSummary(fresh)
      if (fresh.rev !== old.rev) text('status', 'Limits changed elsewhere. Refresh before saving.')
    } catch {
      if (!busy && snap === old) paintUsage({})
    } finally {
      polling = false
    }
  }
  document.addEventListener('visibilitychange', checkLive)
  window.addEventListener('focus', checkLive)
  setInterval(checkLive, 30000)
  $('discard').onclick = () => {
    paint(snap)
    text('feedback', 'Changes discarded.')
    checkLive()
  }
  $('controls').onsubmit = (e) => {
    e.preventDefault()
    if (dirty) refresh(true)
  }
  $('refresh').onclick = () => {
    if (directory.active()) return directory.reload()
    if (!dirty || confirm('Discard your unsaved changes and refresh?')) refresh()
  }
  $('exit').onclick = async () => {
    directory.clear()
    try {
      await network('/api/owner/logout', {})
      location.replace('/')
    } catch (error) {
      text(
        'status',
        error.message?.startsWith('Signed out of Bellmark.')
          ? error.message
          : 'Unable to confirm sign-out. Please try again.',
      )
    }
  }
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) location.reload()
  })
  if (monitor) {
    $('home').href = '/console'
    text('home', '← Monitor')
  }
  refresh()
})()
