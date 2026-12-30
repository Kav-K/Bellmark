'use strict'
// Shared by the two owner pages. The aggregate overview never fetches
// names. Nothing here is sent to storage, analytics, or the address bar.
function ownerUsers({ $, tag, network, monitor, text, date, onOverview }) {
  const route = monitor ? '/api/bellmark/users' : '/api/owner/users'
  const views = $('users'),
    list = $('users-list'),
    filter = $('users-filter')
  const confirm = $('account-confirm'),
    apply = $('account-apply')
  const metrics = [
    ['active', 'Active now'],
    ['create', 'New reminders'],
    ['change', 'Edits & snoozes'],
    ['dm', 'DMs'],
    ['ai', 'AI requests'],
    ['call', 'Calls'],
    ['sms', 'Texts'],
    ['verify', 'Verification calls'],
  ]
  const rates = [
    ['dmburst', 'DMs · 10 min'],
    ['time-burst', 'AI · 1 min'],
    ['repeats', 'Most follow-ups¹'],
    ['testday', 'DM tests · 24 h'],
    ['testdm', 'DM tests · 1 h'],
    ['phone_test', 'Call test requests · 1 h'],
    ['text_signup', 'Text enrollments · 1 h'],
    ['request_phone', 'Code requests · 1 h'],
    ['check_phone', 'Code checks · 1 h'],
    ['action', 'Discord actions · 1 min'],
    ['complete', 'Autocomplete · 1 min'],
  ]
  let page = 1,
    request = 0,
    writing = false,
    selected = null,
    expiry
  const active = () => !views.hidden
  function clear() {
    request++
    clearTimeout(expiry)
    if (confirm.open) confirm.close()
    selected = null
    text('account-target', '')
    text('users-status', '')
    text('users-total', '')
    list.replaceChildren()
    $('users-pager').hidden = true
    $('users-list').removeAttribute('aria-busy')
    filter.disabled = false
  }
  function name(row) {
    return row.username ? '@' + row.username : 'Discord name unavailable'
  }
  function ask(row) {
    if (writing) return
    const restore = row.suspended
    selected = { action: restore ? 'restore' : 'suspend', handle: row.handle, version: row.version }
    text('account-title', restore ? 'Restore access?' : 'Suspend this account?')
    text('account-target', name(row) + ' · ' + row.handle.slice(-8))
    text(
      'account-impact',
      restore
        ? 'This restores scheduling and future deliveries. Missed alerts stay skipped. A personal pause stays in place.'
        : 'This signs them out and stops new reminders, DMs, phone delivery and AI requests. A delivery already sent to a provider may still arrive. You can restore access later.',
    )
    text('account-apply', restore ? 'Restore access' : 'Suspend account')
    apply.className = restore ? 'restore' : 'suspend'
    confirm.showModal()
    $('account-back').focus()
  }
  function meters(pairs, row, limits) {
    const area = tag('dl')
    for (const [key, title] of pairs) {
      const group = tag('div'),
        used = row.usage[key],
        max = limits[key]
      const label = tag('dt', title)
      const value = tag('dd')
      value.append(tag('strong', used ?? '—'), tag('span', ' / ' + max))
      const bar = tag('progress')
      bar.max = Math.max(1, max)
      bar.value = used == null || !max ? 0 : Math.min(used, max)
      bar.setAttribute('aria-hidden', 'true')
      if (!max || used == null) group.className = 'off'
      else if (used >= max) group.className = 'reached'
      else if (used * 4 >= max * 3) group.className = 'nearing'
      group.append(label, value, bar)
      area.append(group)
    }
    return area
  }
  function renderAccount(row, limits) {
    const account = tag('article'),
      top = tag('div'),
      identity = tag('div')
    account.className = 'user-card'
    top.className = 'user-head'
    const nameLine = tag('h3')
    nameLine.append(tag('bdi', row.display || name(row)))
    const byline = tag('small')
    if (row.display) byline.append(tag('bdi', name(row)), ' · ')
    byline.append(tag('span', row.handle.slice(-8)))
    identity.append(nameLine, byline)
    const flag = tag(
      'span',
      row.suspended
        ? 'Suspended'
        : row.paused
          ? 'Paused by user'
          : row.installed
            ? 'Active'
            : 'Web only',
    )
    flag.className = 'account-state' + (row.suspended ? ' stopped' : '')
    const action = tag('button', row.suspended ? 'Restore' : 'Suspend')
    action.type = 'button'
    action.className = row.suspended ? 'restore' : 'suspend'
    action.setAttribute('aria-label', action.textContent + ' ' + name(row))
    action.onclick = () => ask(row)
    top.append(identity, flag, action)
    const extra = tag('details')
    extra.append(
      tag('summary', 'More limits'),
      meters(rates, row, limits),
      tag('p', '¹ Highest number of follow-up attempts for a single current reminder.'),
    )
    account.append(top, meters(metrics, row, limits), extra)
    return account
  }
  function display(data) {
    page = data.page
    const count = data.total === 1 ? '1 account' : data.total + ' accounts'
    text('users-total', count + ' · ' + data.blocked + ' suspended')
    const rows = data.accounts.map((row) => renderAccount(row, data.limits))
    if (!rows.length)
      rows.push(
        tag('p', filter.value === 'suspended' ? 'No suspended accounts.' : 'No matching accounts.'),
      )
    list.replaceChildren(...rows)
    $('users-pager').hidden = data.pages <= 1
    $('users-prev').disabled = page === 1
    $('users-next').disabled = page >= data.pages
    text('users-page', page + ' of ' + data.pages)
    text('status', 'Checked ' + date(data.asOf))
    expiry = setTimeout(() => {
      clear()
      text('users-status', 'Names hidden after five minutes. Refresh to view again.')
    }, 300000)
  }
  async function reload(message = '') {
    if (!active() || document.hidden || writing) return
    clear()
    const ticket = request
    filter.disabled = true
    list.setAttribute('aria-busy', 'true')
    text('users-status', message || 'Reading account usage…')
    try {
      const data = await network(route, { action: 'list', page, filter: filter.value })
      if (request !== ticket || document.hidden || !active()) return
      display(data)
      text('users-status', message)
    } catch {
      if (request === ticket)
        text('users-status', message + ' Couldn’t load users. Refresh to try again.')
    } finally {
      if (request === ticket) {
        filter.disabled = false
        list.removeAttribute('aria-busy')
      }
    }
  }
  function show(users = true) {
    if (writing) return
    clear()
    views.hidden = !users
    $('summary').hidden = users
    $('overview-toggle').setAttribute('aria-pressed', String(!users))
    $('users-toggle').setAttribute('aria-pressed', String(users))
    history.replaceState(null, '', location.pathname + (users ? '#users' : ''))
    if (users) reload()
    else {
      text('status', 'Overview · Shared by Monitor and Remind')
      onOverview()
    }
  }
  $('users-toggle').onclick = () => show()
  $('overview-toggle').onclick = () => show(false)
  filter.onchange = () => {
    page = 1
    reload()
  }
  for (const [id, step] of [
    ['users-prev', -1],
    ['users-next', 1],
  ]) {
    $(id).onclick = () => {
      page += step
      reload()
      $('users-toggle').focus()
    }
  }
  $('account-back').onclick = () => confirm.close()
  confirm.onclose = () => {
    selected = null
    text('account-target', '')
  }
  apply.onclick = async () => {
    if (!selected || writing) return
    const body = selected
    writing = true
    confirm.close()
    clear()
    filter.disabled = true
    let message = 'Access updated.'
    text('users-status', 'Changing access…')
    try {
      const updated = await network(route, body)
      if (updated.handle !== body.handle || updated.suspended !== (body.action === 'suspend'))
        throw Error()
      message = updated.suspended ? 'Account suspended.' : 'Access restored.'
    } catch {
      message = 'Couldn’t confirm the change. Check the current access before retrying.'
    } finally {
      writing = false
      filter.disabled = false
    }
    await reload(message)
  }
  window.addEventListener('pagehide', clear)
  document.addEventListener('visibilitychange', () => {
    if (!active()) return
    if (document.hidden) clear()
    else reload()
  })
  return { active, show, clear, reload: () => reload() }
}
