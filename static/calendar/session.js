// Sign-in state, navigation and refresh. Ignore responses from older requests.
for (const b of document.querySelectorAll('[data-close]'))
  b.onclick = () => b.closest('dialog').close()
function login(message) {
  $('linked-phones').replaceChildren()
  forgetFeed()
  loadID++
  resetRecovery()
  currentMonth = undefined
  chosen = ''
  for (const d of document.querySelectorAll('dialog[open]')) d.close()
  for (const k of ['note', 'search', 'phrase', 'date', 'time']) $(k).value = ''
  for (const el of document.querySelectorAll('#settings input'))
    if (!['checkbox', 'radio'].includes(el.type)) el.value = ''
  for (const k of [
    'list',
    'days',
    'identity',
    'phone-info',
    'settings-name',
    'summary-texts',
    'summary-calls',
    'phone-receipt',
    'call-slot',
    'planned-call',
    'planned-text',
    'sms-account',
    'sms-next',
    'text-status',
    'text-hours',
    'test-result',
    'confirm-detail',
  ])
    $(k).replaceChildren()
  for (const k of ['source', 'open-test']) $(k).removeAttribute('href')
  $('text-agree').checked = false
  $('text-detail').checked = false
  visible('open-test', false)
  visible('toast', false)
  $('toast').replaceChildren()
  if (message) txt('login-message', message)
  data = null
  for (const id of ['loading', 'dashboard', 'signout', 'restricted', 'sms-sheet'])
    visible(id, false)
  visible('login', true)
}
function navigate(mode, push = true, section = 'general') {
  view = mode
  const settings = mode === 'settings'
  if (!settings) forgetFeed()
  visible('main-grid', !settings)
  visible('reminder-bar', !settings)
  visible('settings', settings)
  visible('onboard', !settings && !data.preferences.zone)
  visible('prefs-btn', !settings)
  // showSection writes the final settings URL. A second intermediate URL
  // could land a concurrent reload on General instead of the requested pane.
  if (push && !settings) history.replaceState(null, '', '/app')
  if (settings) {
    drawPrefs()
    showSection(section, push)
  }
}
on('prefs-btn', () => navigate('settings'))
// Settings deliberately suppresses background refresh to preserve unsaved inputs.
function leaveSettings() {
  navigate('list')
  return refresh().catch(() => {
    if (data) flash('Couldn’t refresh your reminders. Use Refresh to try again.', true)
  })
}
on('back', () => withSavedSettings(leaveSettings))
on('time-zone-link', () => navigate('settings'))
on('signout', (e) =>
  run(e.currentTarget, async () => {
    await api('logout', {})
    if (smsSheet) return location.reload()
    location.replace('/')
  }),
)
function eraseAccount() {
  notice(
    'Delete your account?',
    'All your reminders and phone preferences will be removed. This also signs you out everywhere.',
    'Delete my account',
    async () => {
      await api('delete', { confirm: true })
      location.replace('/app?signin=deleted')
    },
  )
}
on('erase', eraseAccount)
on('restricted-delete', eraseAccount)
on('restricted-phone', () =>
  notice(
    'Remove your phone?',
    'This removes your phone and turns off all calls and texts.',
    'Remove phone',
    async () => {
      await api('phone/remove', {})
      txt('restricted-status', 'Phone delivery removed.')
    },
  ),
)
async function refresh(full = false) {
  const which = ++loadID,
    result = await api(smsSheet ? 'phone/agreement' : 'me')
  if (which !== loadID) return
  if (!result.authenticated) {
    login()
    return
  }
  const oldzone = data?.preferences?.zone
  data = result
  visible('loading', false)
  visible('login', false)
  visible('signout', true)
  visible('restricted', result.suspended === true)
  visible('dashboard', !result.suspended && !smsSheet)
  if (result.suspended) visible('sms-sheet', false)
  if (result.suspended) {
    $('linked-phones').replaceChildren()
    forgetFeed()
    resetRecovery()
    visible('toast', false)
    $('toast').replaceChildren()
    for (const d of document.querySelectorAll('dialog[open]')) d.close()
    $('list').replaceChildren()
    return
  }
  if (smsSheet) {
    view = 'agreement'
    drawAgreement()
    return
  }
  if (!currentMonth || oldzone !== tz()) {
    currentMonth = parts(Date.now()).day.slice(0, 7)
    if (oldzone) chosen = ''
  }
  txt('identity', data.name)
  txt('time-zone-link', tz().replaceAll('_', ' ') + '  ↗')
  txt(
    'capacity',
    data.items.length +
      ' of ' +
      data.limits.active +
      ' active · up to ' +
      data.limits.create +
      ' new per day',
  )
  $('new').disabled = !data.preferences.installed
  const warnings = []
  if (!data.preferences.installed)
    warnings.push('Add Bellmark to your Discord account, then use /setup.')
  if (!data.preferences.enabled) warnings.push('Delivery is paused. You can resume it in Settings.')
  if (!data.live) warnings.push('Discord is reconnecting. Your reminders are safely queued.')
  if (data.preferences.dmState === 'blocked')
    warnings.push(
      'Discord blocked your last DM. Check your privacy settings and try a test DM in Settings.',
    )
  txt('connection', warnings.join(' '))
  visible('connection', warnings.length > 0)
  if (!data.preferences.installed) {
    const a = node('a', 'textlink', 'Add to Discord ↗')
    a.href = '/connect'
    $('connection').append(' ', a)
  }
  if (full) drawPrefs()
  lastSynced = Date.now()
  visible('onboard', view === 'list' && !data.preferences.zone)
  updateRecovery()
  draw()
}
