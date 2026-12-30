// This is a preview. The broker always checks the actual limits and local time again before calling.
const phoneHour = 60 * 60 * 1000
function nextPersonalCall() {
  const used = (data.phone?.recent || [])
    .filter((row) => row.kind === 'call')
    .map((row) => row.at)
    .sort((a, b) => b - a)
  if (!used.length || !data.limits.call) return 0
  const limit = data.limits.call
  return Math.max(used[0] + phoneHour, used.length >= limit ? used[limit - 1] + 24 * phoneHour : 0)
}
// The date picker uses whole minutes. Never suggest a minute that's still blocked.
function firstCallMinute() {
  return callTime(Math.ceil(nextPersonalCall() / 60000) * 60000)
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
function callPlan(at, allowed = true) {
  const { phone, limits, preferences } = data
  if (!preferences.enabled) return 'Delivery is paused. Resume it in Settings.'
  if (!allowed) return 'Discord only for this reminder.'
  if (!limits?.phone || !limits.call) return 'Calling is paused. Your Discord reminder is still on.'
  if (phone?.unavailable) return 'Call status is unavailable. Check Settings.'
  if (phone?.verified && !phone.calls)
    return 'Discord only. Enable important calls in Settings to use your verified number.'
  if (!phone?.verified)
    return 'Discord only. To get calls, verify your number and enable important calls in Settings.'
  if (!at) return 'A call follows your saved delay if you haven’t marked this done.'
  if (at >= phone.until)
    return 'This reminder falls after phone verification expires. Renew your number in Settings first.'
  if (at < nextPersonalCall())
    return 'Discord only at this time. Choose ' + firstCallMinute() + ' or later for a call.'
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
      return 'Discord only. ' + callTime(at, zone) + ' falls in quiet hours.'
  }
  return 'Call at ' + callTime(at, zone) + ' if still unacknowledged. Shared limits apply.'
}
let slotTimer
function updateCallSlot() {
  clearTimeout(slotTimer)
  if (!data) return
  const wait = nextPersonalCall() - Date.now()
  const available =
    data.preferences.enabled && data.limits.phone && data.limits.call && data.phone?.verified
  $('test-call').disabled = !available || wait > 0
  const hint =
    available && wait > 0
      ? 'You can schedule another call for ' +
        firstCallMinute() +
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
  const kind = a.kind === 'verify' ? 'Verification call' : a.sample ? 'Test call' : 'Important call'
  const status = {
    accepted: 'requested',
    queued: 'queued',
    ringing: 'ringing',
    'in-progress': 'connected',
    completed: 'completed',
    sent: 'processed',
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
  if (!$('calls').checked) $('urgent').checked = false
}
submit('choices', async () => {
  await api('phone/choices', {
    sms: false,
    calls: $('calls').checked,
    urgent: $('urgent').checked,
    confirm: true,
  })
  await refresh(true)
  flash('Phone preferences saved.')
})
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
