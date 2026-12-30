// Render delivery choices and save time zone and follow-up preferences.
function drawPrefs() {
  const m = data.preferences,
    p = data.phone || {},
    l = data.limits
  for (const key of ['welcome-zone', 'tz']) {
    if (!choices.includes(tz()) && !Array.from($(key).options).some((o) => o.value === tz()))
      $(key).add(new Option(tz(), tz()))
    $(key).value = tz()
  }
  $('follow').value = String(m.follow)
  $('call-at').value = String(m.callDelay)
  $('delivery').checked = m.enabled
  $('briefing').value = m.briefing == null ? 'off' : String(m.briefing)
  $('auto-help').checked = m.timeHelp !== false
  txt(
    'dm-info',
    m.dmState === 'sent'
      ? 'Discord accepted your last DM. Send another test to check your notifications.'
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
    follow: +$('follow').value,
    callDelay: +$('call-at').value,
    enabled: $('delivery').checked,
    timeHelp: $('auto-help').checked,
    briefing: $('briefing').value === 'off' ? null : Number($('briefing').value),
  })
  await refresh(true)
  flash('Your settings were saved.')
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
