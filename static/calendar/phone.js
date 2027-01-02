// This is a preview. The broker always checks the actual limits and local time again before calling.
const phoneHour = 60 * 60 * 1000
function nextPersonalCall(test = false) {
  const used = (data.phone?.recent || [])
    .filter((row) => row.kind === 'call')
    .map((row) => row.at)
    .sort((a, b) => b - a)
  if (!used.length || !data.limits.call) return 0
  const limit = data.limits.call
  return Math.max(
    used[0] + (test ? phoneHour : (data.limits.callSpacingMs ?? 120000)),
    used.length >= limit ? used[limit - 1] + 24 * phoneHour : 0,
  )
}
// The date picker uses whole minutes. Never suggest a minute that's still blocked.
function firstCallMinute(test = false) {
  return callTime(Math.ceil(nextPersonalCall(test) / 60000) * 60000)
}
function callTime(at, zone = tz()) {
  return format(
    at,
    {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
    },
    zone,
  )
}
function textPlan(at, allowed, jump = false) {
  const { phone, limits, preferences } = data
  if (!preferences.enabled) return 'Delivery is paused.'
  if (!allowed) return 'Discord only for this reminder.'
  if (!limits?.phone || !limits.sms || phone?.smsPaused) return 'Text delivery is paused.'
  if (!at) return 'Texts follow your saved phone hours.'
  if (at >= phone.until) return 'Renew your phone verification before this reminder to get a text.'
  const zone = phone.smsZone || phone.zone || tz()
  const hour = Number(format(at, { hour: 'numeric', hourCycle: 'h23' }, zone))
  if (hour < 8 || hour >= 21) return 'No text during quiet hours in ' + zone + '.'
  const messages = (phone.recent || []).filter(
    (r) => r.kind === 'sms' && r.at > at - 24 * phoneHour,
  )
  const roll =
    messages.length >= limits.sms
      ? messages.map((r) => r.at).sort((a, b) => b - a)[limits.sms - 1] + 24 * phoneHour
      : 0
  if (roll > at + 12 * 60000) return 'Your text allowance is full at this time.'
  const ready = Math.max(at, roll, ...messages.filter((r) => !r.signup).map((r) => r.at + 120000))
  if (
    ready >= phone.until ||
    Number(format(ready, { hour: 'numeric', hourCycle: 'h23' }, zone)) >= 21
  )
    return 'Text spacing reaches quiet hours or verification expiry.'
  const contents = !phone.detailed
    ? ''
    : jump
      ? phone.notesRequested
        ? ' Generic alert for saved messages.'
        : ' Includes the Discord link.'
      : phone.notesRequested
        ? ' Includes your note and schedule unless a link or number is detected.'
        : ' Includes your note and schedule.'
  return (
    (ready === at ? 'Text at ' : 'Text queued until at least ') +
    callTime(ready, zone) +
    '.' +
    contents +
    ' Shared limits apply.'
  )
}
function callPlan(at, allowed = true) {
  const { phone, limits, preferences } = data
  if (!preferences.enabled) return 'Delivery is paused. Resume it in Settings.'
  if (!allowed) return 'Discord only for this reminder.'
  if (!limits?.phone || !limits.call) return 'Calling is paused. Your Discord reminder is still on.'
  if (phone?.unavailable) return 'Call status is unavailable. Check Settings.'
  if (phone?.verified && !phone.calls)
    return 'Enable important calls in Settings to use your verified number.'
  if (!phone?.verified)
    return 'Discord only. To get calls, verify your number and enable important calls in Settings.'
  if (!at) return 'A call follows your saved delay if you haven’t marked this done.'
  if (at >= phone.until)
    return 'This reminder falls after phone verification expires. Renew your number in Settings first.'
  const ready = nextPersonalCall()
  if (ready > at + 25 * 60000)
    return 'No call at this time. Choose ' + firstCallMinute() + ' or later for a call.'
  if (ready > at && ready >= phone.until) return 'Call spacing reaches verification expiry.'
  const zone = phone.zone || tz()
  if (!phone.urgent) {
    const dateParts = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      weekday: 'short',
      hour: 'numeric',
      hourCycle: 'h23',
    }).formatToParts(at)
    const part = (type) => dateParts.find((entry) => entry.type === type)?.value
    const weekend = ['Sat', 'Sun'].includes(part('weekday'))
    const hour = Number(part('hour'))
    if (weekend ? hour < 10 || hour >= 18 : hour < 9 || hour >= 21)
      return 'No call. ' + callTime(at, zone) + ' falls in quiet hours.'
    if (
      ready > at &&
      Number(format(ready, { hour: 'numeric', hourCycle: 'h23' }, zone)) >= (weekend ? 18 : 21)
    )
      return 'No call. Call spacing reaches quiet hours.'
  }
  return (
    (ready > at ? 'Call queued until at least ' : 'Call at ') +
    callTime(Math.max(at, ready), zone) +
    ' if unacknowledged. ' +
    (phone.extendedWait
      ? 'You allow up to 75 minutes if the lines stay busy.'
      : 'Calls can queue for up to 25 minutes.')
  )
}
let slotTimer
function updateCallSlot() {
  clearTimeout(slotTimer)
  if (!data) return
  const wait = nextPersonalCall(true) - Date.now()
  const available =
    data.preferences.enabled && data.limits.phone && data.limits.call && data.phone?.verified
  $('test-call').disabled = !available || wait > 0
  const hint =
    available && wait > 0
      ? 'You can request another test call at ' +
        firstCallMinute(true) +
        ' or later. Test calls count toward your daily limit.'
      : ''
  txt('call-slot', hint)
  visible('call-slot', !!hint)
  if (hint) slotTimer = setTimeout(updateCallSlot, Math.min(wait + 1000, 24 * phoneHour))
}

// A verification call, a one-time test and ongoing consent are independent actions.
let retryTimer
function showRetryDelay(ms = 0) {
  clearTimeout(retryTimer)
  const end = Date.now() + ms
  const update = () => {
    const seconds = Math.max(0, Math.ceil((end - Date.now()) / 1000))
    $('retry-code').disabled = seconds > 0
    txt('retry-code', seconds ? 'Try again in ' + seconds + 's' : 'Try again or change number')
    if (seconds) retryTimer = setTimeout(update, Math.min(1000, Math.max(1, end - Date.now())))
  }
  update()
}
submit('code-form', async () => {
  const result = await api('phone/code', {
    channel: 'voice',
    number: $('number').value,
    confirm: $('code-agree').checked,
  })
  $('code-form').reset()
  $('check-form').reset()
  visible('code-form', false)
  visible('check-form', true)
  $('code').focus()
  showRetryDelay(result.retryMs)
  showReceipt({
    kind: 'verify',
    at: Date.now(),
    state: result.uncertain ? 'uncertain' : 'accepted',
  })
  flash(
    result.uncertain
      ? 'The carrier hasn’t confirmed the call. Wait before trying again.'
      : 'Your verification call is on its way.',
  )
})
function showReceipt(a) {
  visible('delivery-note', !!a)
  if (!a) {
    txt('phone-receipt', '')
    return
  }
  const kind =
    a.kind === 'sms'
      ? a.signup
        ? 'Text signup'
        : 'Reminder text'
      : a.kind === 'verify'
        ? 'Verification call'
        : a.sample
          ? 'Test call'
          : 'Important call'
  const status = {
    accepted: 'requested',
    queued: 'queued',
    ringing: 'ringing',
    'in-progress': 'connected',
    completed: 'completed',
    sent: a.kind === 'sms' ? 'sent to carrier' : 'processed',
    sending: 'sending',
    delivered: 'delivered',
    undelivered: 'undelivered',
    failed: 'failed',
    'no-answer': 'no answer',
    busy: 'busy',
    canceled: 'cancelled',
    blocked: 'blocked',
    uncertain: 'unconfirmed',
  }
  txt(
    'phone-receipt',
    kind +
      ' · ' +
      (status[a.status] || status[a.state] || 'pending') +
      ' · ' +
      format(a.at, { hour: 'numeric', minute: '2-digit' }),
  )
}
on('refresh-receipt', (e) =>
  run(e.currentTarget, async () => {
    const fresh = await api('me')
    if (!fresh.authenticated) return login()
    data.phone = fresh.phone
    data.limits = fresh.limits
    showReceipt(fresh.phone?.recent?.[0])
    updateCallSlot()
    drawTexts(true)
  }),
)
on('test-call', () =>
  notice(
    'Call now?',
    'Bellmark will call your verified number ending in ' +
      data.phone.last +
      ' once, even during quiet hours. This uses one important call from today’s limit and leaves your subscription unchanged.',
    'Call now',
    async () => {
      const result = await api('phone/sample', { confirm: true })
      showReceipt({ sample: true, state: result.state, at: Date.now() })
      const accepted = ['sent', 'accepted'].includes(result.state)
      // The sample consumes a call even when the carrier has not returned a final status.
      if (accepted || result.state === 'uncertain') {
        data.phone.recent = [
          { kind: 'call', sample: true, at: Date.now(), state: result.state },
          ...(data.phone.recent || []),
        ]
        updateCallSlot()
      }
      flash(
        accepted
          ? 'Test call requested. Check your phone.'
          : result.state === 'uncertain'
            ? 'The carrier did not confirm. Check status before retrying.'
            : 'Call unavailable. Check your number and call settings.',
        !accepted,
      )
    },
  ),
)
on('retry-code', () => {
  $('check-form').reset()
  visible('code-form', true)
  visible('check-form', false)
  $('number').focus()
})
submit('check-form', async () => {
  await api('phone/verify', { code: $('code').value })
  $('check-form').reset()
  await refresh(true)
  flash('Number verified. Choose the alerts you want, then save.')
})
$('calls').onchange = () => {
  visible('urgent-row', $('calls').checked)
  visible('extended-wait-row', $('calls').checked)
  if (!$('calls').checked) {
    $('urgent').checked = false
    $('extended-wait').checked = false
  }
}
submit('choices', async () => {
  await api('phone/choices', {
    calls: $('calls').checked,
    callDelay: +$('call-at').value,
    urgent: $('urgent').checked,
    extendedWait: $('calls').checked && $('extended-wait').checked,
    confirm: true,
  })
  await refresh(true)
  flash('Call preferences saved.')
})
// A saved notes permission never grants links. If the available format changes
// while someone is filling in the form, clear their unsaved selection.
// In the iPhone sheet mount the same unchecked agreement as on the web.
// Existing subscribers can manage delivery and formatting in the app.
function drawAgreement() {
  const { phone: p, preferences: m } = data
  const masked = p.verified && /^\d{4}$/.test(p.last)
  const identified = masked && !!p.revision && !p.unavailable
  const enrolled = p.sms || p.smsPaused || p.smsPending
  const ready = identified && m.zone && m.installed && m.enabled
  visible('sms-sheet', true)
  $('sms-account').replaceChildren(data.name, masked ? ' · ••• ••• ' : '', masked ? p.last : '')
  if ($('text-choices').parentNode !== $('sms-agreement'))
    $('sms-agreement').append($('text-choices'))
  drawTexts()
  visible('text-choices', !!ready && !enrolled)
  txt(
    'sms-next',
    p.unavailable
      ? 'Phone settings are unavailable. Please refresh in a moment.'
      : !p.verified
        ? 'Verify your number in Bellmark first. Wrong account? Sign out here and try again.'
        : !identified
          ? 'Refresh to confirm your phone before continuing.'
          : p.smsPending
            ? 'Confirmation is pending. Refresh to check again or return to Bellmark.'
            : p.smsPaused
              ? 'Texts are paused. Close this page to resume them in the app.'
              : p.sms
                ? 'You’re subscribed. Close this page to return to Bellmark.'
                : !ready
                  ? 'Add Bellmark, set a time zone and resume delivery in the app first.'
                  : 'Wrong account? Sign out above and try again.',
  )
}
on('sms-check', (e) => run(e.currentTarget, () => refresh(true)))
function availableFormat(p) {
  if (!p) return false
  if (p.notesRequested || (!p.detailsAvailable && (p.sms || p.notesAvailable)))
    return 'bellmark-notes-v1'
  return p.detailsAvailable ? 'bellmark-details-v1' : false
}
let shownFormat = false
function drawTexts(keepInput = false) {
  const { phone: p, limits: l, preferences: m } = data
  const shown = !!p?.verified && !p.unavailable
  visible('text-choices', shown)
  if (!shown) {
    shownFormat = false
    $('text-detail').checked = false
    $('text-agree').checked = false
    return
  }
  const available = !!(p.smsAvailable && l.phone && l.sms && m.enabled && m.installed)
  const subscribed = p.sms || p.smsPaused
  const format = availableFormat(p)
  const notesOnly = format === 'bellmark-notes-v1'
  const canChoose = !!(format && !p.smsPending && (available || p.detailed || p.notesRequested))
  const current = canChoose ? format : false
  if (current !== shownFormat) keepInput = false
  shownFormat = current
  txt(
    'text-mode-title',
    notesOnly ? 'Include my typed reminder and time' : 'Include details in my texts',
  )
  $('text-disclosure').replaceChildren(
    notesOnly
      ? p.notesAvailable
        ? 'Send my note and local due time, including for reminders already set. '
        : 'Pending carrier review. Until approved, you’ll keep getting generic alerts. Once approved, send my note and local due time for upcoming reminders. '
      : 'Send a Discord link for saved messages, or my note and schedule for other reminders. This includes alerts I’ve already set. ',
    notesOnly
      ? 'Saved messages and notes with possible links or phone numbers get generic alerts. '
      : '',
    'Twilio and my carrier can see these details. They may appear on my lock screen. Long texts may use several SMS segments.',
  )
  visible('text-mode', canChoose)
  visible('save-format', canChoose && subscribed)
  if (!keepInput || !canChoose)
    $('text-detail').checked = !!(canChoose && (p.detailed || p.notesRequested))
  if (canChoose && subscribed) textFormatChanged()
  visible('text-form', available && !subscribed && !p.smsPending)
  visible('text-off', subscribed || p.smsPending)
  visible('text-pause', subscribed && (p.sms || available))
  txt('text-pause', p.smsPaused ? 'Resume SMS' : 'Pause SMS')
  if (!keepInput || subscribed || !available) $('text-agree').checked = false
  const status = p.smsPending
    ? 'Sending your signup confirmation…'
    : p.smsPaused
      ? 'SMS paused. Your subscription and format are saved. Missed texts won’t be sent later.'
      : p.sms
        ? available
          ? p.detailed
            ? p.notesRequested
              ? 'Texts include your typed reminder and local due time.'
              : 'Text reminders include details.'
            : p.notesRequested
              ? 'Notes requested. Alerts stay generic pending carrier review.'
              : 'Text reminders are on. Alerts are generic.'
          : 'You’re subscribed. Text delivery is paused.'
        : !available
          ? 'Text signup is paused.'
          : p.smsStopped
            ? 'The carrier blocked texts. Reply START to the same number, then sign up here again.'
            : 'Get a text when a reminder is due.'
  txt('text-status', status)
  const zone = subscribed ? p.smsZone || p.zone || tz() : tz()
  $('text-hours').replaceChildren(
    subscribed ? 'Reply STOP to unsubscribe or HELP for help. ' : '',
    ...(l.sms
      ? [
          'Up to ',
          String(l.sms),
          l.sms === 1 ? ' text' : ' texts',
          ' per 24 hours, including signup. ',
        ]
      : []),
    'Reminder texts run from 8 AM to 9 PM in ',
    zone,
    ', at least two minutes apart. Nearby texts can queue for up to 12 minutes. Shared limits apply.',
  )
}
function textFormatChanged() {
  if (!data?.phone) return
  $('save-format').disabled =
    $('text-detail').checked === !!(data.phone.detailed || data.phone.notesRequested)
}
$('text-detail').onchange = textFormatChanged
function textFormat() {
  if (!$('text-detail').checked || !shownFormat || availableFormat(data.phone) !== shownFormat)
    return false
  return shownFormat
}
on('save-format', (e) =>
  run(e.currentTarget, async () => {
    const details = textFormat()
    $('text-detail').disabled = true
    try {
      data.phone = await api('phone/format', { details, confirm: !!details })
    } finally {
      $('text-detail').disabled = false
    }
    drawPrefs()
    flash(
      data.phone.detailed
        ? data.phone.notesRequested
          ? 'Upcoming texts will include your typed reminder and local due time.'
          : 'Your upcoming texts will include details.'
        : data.phone.notesRequested
          ? 'Preference saved. Alerts stay generic pending carrier review.'
          : 'Your upcoming texts will be generic.',
    )
  }).finally(textFormatChanged),
)
submit('text-form', async () => {
  const result = await api('phone/texts', {
    enabled: true,
    confirm: $('text-agree').checked,
    policy: 'bellmark-sms-v1',
    revision: data.phone.revision,
    details: textFormat(),
  })
  data.phone = result
  drawPrefs()
  if (!smsSheet) {
    showReceipt(result.recent?.[0])
    updateCallSlot()
  }
  if (result.smsPending) return flash('Signup confirmation pending. Check again shortly.')
  flash(
    result.sms
      ? 'Text reminders are on. Check your phone for the confirmation.'
      : 'Text reminders are off.',
    !result.sms,
  )
})
on('text-pause', (e) =>
  run(e.currentTarget, async () => {
    const paused = !data.phone.smsPaused
    data.phone = await api('phone/delivery', { paused, revision: data.phone.revision })
    drawPrefs()
    flash(paused ? 'SMS paused. You’re still subscribed.' : 'SMS resumed for future reminders.')
  }),
)
on('text-off', (e) =>
  run(e.currentTarget, async () => {
    data.phone = await api('phone/texts', { enabled: false, revision: data.phone.revision })
    drawPrefs()
    flash('Text reminders are off. Your call preferences are unchanged.')
  }),
)
on('remove-phone', () =>
  notice(
    'Remove this phone?',
    'This turns off phone alerts. To add a number later, verify it again.',
    'Remove phone',
    async () => {
      await api('phone/remove', {})
      await refresh(true)
      flash('Number and phone alerts removed.')
    },
  ),
)
