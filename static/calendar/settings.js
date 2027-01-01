// Render delivery choices and save time zone and follow-up preferences.
let currentSection = 'general',
  changedSettings = false
function showSection(key, push = true, focus = false) {
  if (key !== 'calendar') forgetFeed()
  currentSection = key
  for (const pane of document.querySelectorAll('#settings [data-pane]'))
    pane.hidden = !pane.dataset.pane.split(' ').includes(key)
  for (const button of document.querySelectorAll('#settings-nav [data-pref]')) {
    if (button.dataset.pref === key) button.setAttribute('aria-current', 'page')
    else button.removeAttribute('aria-current')
  }
  $('settings-picker').value = key
  txt('channel-title', key === 'texts' ? 'Text messages' : 'Phone calls')
  if (push) history.replaceState(null, '', '/app#settings' + (key === 'general' ? '' : '/' + key))
  if (focus) {
    if (window.scrollY > 100) $('settings').scrollIntoView({ block: 'start' })
    $('preference-page').focus({ preventScroll: true })
  }
}
function withSavedSettings(next) {
  if (!changedSettings) return next()
  notice('Discard changes?', 'Your settings haven’t been saved yet.', 'Discard changes', () => {
    $('text-agree').checked = false
    $('number').value = ''
    $('code').value = ''
    $('code-agree').checked = false
    drawPrefs()
    next()
  })
}
function selectSection(key) {
  $('settings-picker').value = currentSection
  if (key !== currentSection) withSavedSettings(() => showSection(key, true, true))
}
for (const b of document.querySelectorAll('[data-pref]'))
  b.onclick = () => selectSection(b.dataset.pref)
$('settings-picker').onchange = () => selectSection($('settings-picker').value)
$('settings').addEventListener('change', (e) => {
  if (
    e.target.id !== 'feed-titles' &&
    e.target.id !== 'settings-picker' &&
    e.target.type !== 'tel' &&
    e.target.id !== 'code'
  )
    changedSettings = true
})
on('settings-logout', () => $('signout').click())
function previewZone() {
  const z = $('tz').value || tz()
  txt(
    'local-preview',
    format(
      Date.now(),
      { weekday: 'short', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' },
      z,
    ),
  )
}
$('tz').onchange = previewZone
on('refresh-phones', (e) => run(e.currentTarget, () => refresh(true)))
function drawDevices() {
  const list = $('linked-phones')
  list.replaceChildren()
  if (!data.devices?.length) {
    list.append(node('p', 'feed-signal', 'No phones linked yet.'))
    return
  }
  const dayStamp = (ms) =>
    format(ms, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    })
  for (const device of data.devices) {
    const label = (device.platform === 'ios' ? 'iPhone' : 'Android') + ' · ' + device.id.slice(-5)
    const card = node('div', 'linked-phone')
    const block = node('div')
    block.append(
      node('h4', null, label),
      node(
        'small',
        null,
        'Push ' + (device.enabled ? 'on' : 'off') + ' · Last active ' + dayStamp(device.seen),
      ),
      node('small', null, 'Linked ' + dayStamp(device.created)),
    )
    const unlink = button(
      'Disconnect',
      () =>
        notice(
          'Disconnect ' + label + '?',
          'This phone will need to sign in again. Alerts already sent may still arrive.',
          'Disconnect',
          async () => {
            const active = data
            const result = await api('device/revoke', {
              id: device.id,
              revision: device.revision,
              confirm: true,
            })
            if (data !== active) return
            data.devices = result.devices
            drawDevices()
            flash('Phone disconnected.')
          },
        ),
      'textlink danger',
    )
    unlink.setAttribute('aria-label', 'Disconnect ' + label)
    card.append(block, unlink)
    list.append(card)
  }
}
function drawPrefs() {
  drawDevices()
  drawFeed()
  changedSettings = false
  const m = data.preferences,
    p = data.phone || {},
    l = data.limits
  for (const key of ['welcome-zone', 'tz']) {
    if (!choices.includes(tz()) && !Array.from($(key).options).some((o) => o.value === tz()))
      $(key).add(new Option(tz(), tz()))
    $(key).value = tz()
  }
  previewZone()
  txt('settings-name', data.name || 'your account')
  txt(
    'summary-discord',
    !m.installed
      ? 'Connect'
      : m.dmState === 'blocked'
        ? 'Check access'
        : m.briefing
          ? m.briefing + ' AM briefing'
          : 'On',
  )
  const status = (on) =>
    p.unavailable ? 'Unavailable' : !p.verified ? 'Set up' : on ? 'On' : 'Off'
  txt(
    'summary-texts',
    p.smsPaused ? 'Paused' : p.sms && p.detailed ? 'On · with notes' : status(p.sms),
  )
  txt('summary-calls', p.calls ? 'Important only' : status(p.calls))
  txt(
    'delivery-summary',
    m.enabled ? 'Choose a channel to change your alerts.' : 'Delivery is paused for all channels.',
  )
  $('follow').value = String(m.follow)
  $('call-at').value = String(m.callDelay)
  $('delivery').checked = m.enabled
  $('briefing').value = m.briefing == null ? 'off' : String(m.briefing)
  $('auto-help').checked = m.timeHelp !== false
  $('dm-chat').checked = !!m.chat
  txt(
    'dm-info',
    m.dmState === 'sent'
      ? 'Your last message reached Discord.'
      : 'Check that your privacy settings let Bellmark send you reminders.',
  )
  $('test-dm').disabled = !m.installed
  const can = m.installed && m.zone && l.phone && l.verify && !p.unavailable
  txt(
    'phone-info',
    p.unavailable
      ? 'Phone setup is temporarily unavailable.'
      : p.verified
        ? 'Verified number ending in ' +
          p.last +
          ' · renew by ' +
          format(p.until, { year: 'numeric', month: 'short', day: 'numeric' })
        : !m.installed
          ? 'Add Bellmark to your Discord account first.'
          : !m.zone
            ? 'Save a time zone first.'
            : !can
              ? 'New phone alerts are paused.'
              : 'Verify your US or Canadian number by call. You can choose texts and important calls separately afterward.',
  )
  txt(
    'phone-limits',
    l.phone
      ? 'Up to ' +
          l.call +
          ' important or test call' +
          (l.call === 1 ? '' : 's') +
          ' and ' +
          l.verify +
          ' verification call' +
          (l.verify === 1 ? '' : 's') +
          ' per 24 hours. Scheduled calls are at least two minutes apart. Tests require an hour since the last call. Shared budget applies.'
      : 'Phone alerts are paused by the owner.',
  )
  updateCallSlot()
  showReceipt(p.recent?.[0])
  visible('choices', p.verified && !p.unavailable)
  visible('code-form', can && !p.verified && !p.pending)
  visible('check-form', can && !p.verified && !!p.pending)
  showRetryDelay(p.retryMs)
  visible('remove-phone', p.verified && !p.unavailable)
  drawTexts()
  for (const k of ['calls', 'urgent']) $(k).checked = !!p[k]
  visible('urgent-row', !!p.calls)
  $('extended-wait').checked = !!(p.calls && p.extendedWait)
  visible('extended-wait-row', !!p.calls)
  txt(
    'phone-zone',
    'Phone hours use ' +
      (p.zone || tz()) +
      '.' +
      (p.zone && p.zone !== tz() ? ' Save call preferences to use ' + tz() + '.' : ''),
  )
}
submit('preferences', async () => {
  await api('preferences', {
    zone: $('tz').value,
    enabled: $('delivery').checked,
  })
  await refresh(true)
  flash('Your settings were saved.')
})
submit('discord-settings', async () => {
  await api('preferences', {
    follow: +$('follow').value,
    briefing: $('briefing').value === 'off' ? null : Number($('briefing').value),
  })
  await refresh(true)
  flash('Discord settings saved.')
})
submit('ai-settings', async () => {
  await api('preferences', { timeHelp: $('auto-help').checked, chat: $('dm-chat').checked })
  await refresh(true)
  flash('AI settings saved.')
})
submit('onboard-form', async () => {
  await api('preferences', { zone: $('welcome-zone').value })
  await refresh(true)
  if (queuedDraft) {
    const payload = queuedDraft
    queuedDraft = null
    openForm(payload)
  } else if (setupNext) {
    setupNext = false
    navigate('settings')
    flash('Time zone saved. Phone alerts are optional.')
  } else {
    navigate('list')
    flash('Your time zone was saved.')
  }
})
on('test-dm', (e) =>
  run(e.currentTarget, async () => {
    const r = await api('test', {})
    if (r.jump && /^https:\/\/discord\.com\/channels\/@me\/\d{15,20}\/\d{15,20}$/.test(r.jump)) {
      $('open-test').href = r.jump
      visible('open-test', true)
    } else visible('open-test', false)
    txt(
      'test-result',
      r.result === 'sent'
        ? 'Test sent. Check your DMs and message requests.'
        : 'Discord did not accept the DM. Check your privacy settings and open the Bellmark app conversation first.',
    )
    await refresh(true)
  }),
)
