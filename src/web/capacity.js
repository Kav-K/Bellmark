'use strict'

// One calculation for Monitor, its mobile client and the Bellmark owner page.
// Rolling amounts are reservations, not estimates of a carrier invoice.
const { CALL_WINDOW, BUSY_CALL_WINDOW, SMS_WINDOW } = require('../shared/constants')
const { timeCapacity } = require('../assistant/summary')
const categories = [
  ['capCents', 'Phone budget · lifetime'],
  ['dayCents', 'Phone budget · 24 hours'],
  ['allCall', 'Calls across Bellmark'],
  ['allSms', 'Texts across Bellmark'],
  ['call', 'Most calls for one user or number'],
  ['sms', 'Most texts for one user or number'],
  ['allVerify', 'Verification calls across Bellmark'],
  ['verify', 'Verification calls · highest personal use'],
]
const levels = ['ok', 'past', 'warn', 'critical', 'full']
const dollars = (amount) => '$' + (amount / 1e6).toFixed(2)
function capacity({
  delivery,
  limits,
  phone,
  callQueue,
  textQueue,
  pushQueue,
  push,
  assistant,
  maxTimeRequests = 0,
}) {
  const rows = [],
    alerts = []
  const flag = (level, message, key) => alerts.push({ key, level, message })
  if (!phone?.usage) flag('critical', 'Phone usage unavailable. Check the broker.', 'unavailable')
  else {
    if (phone.stopped) flag('full', 'Price review required. Phone delivery has stopped.', 'stopped')
    else if (!limits.phone) flag('warn', 'Phone delivery is paused.', 'paused')
    else if (!phone.smsEnabled && limits.sms && limits.allSms)
      flag('critical', 'Text sender unavailable.', 'sender')
    // Both channels draw from the same money. Show how far each would
    // stretch on its own, using the same standard holds as the broker.
    const remaining = Math.max(
      0,
      Math.min(
        limits.dayCents * 10000 - phone.usage.dayCents.used,
        limits.capCents * 10000 - phone.committed,
      ),
    )
    const channels = {
      allCall: {
        cost: phone.reservations.call,
        unit: 'standard calls',
        enabled: limits.call,
        queue: callQueue,
      },
      allSms: {
        cost: phone.reservations.sms,
        unit: 'one-part texts',
        enabled: limits.sms && phone.smsEnabled,
        queue: textQueue,
      },
    }
    for (const [key, label] of categories) {
      const money = key.endsWith('Cents'),
        fmt = money ? dollars : String
      const limit = limits[key] * (money ? 10000 : 1)
      const { used, peak } =
        key === 'capCents' ? { used: phone.committed, peak: phone.committed } : phone.usage[key]
      const left = Math.max(0, limit - used)
      // Flag when even a standard single-part text or call cannot fit.
      const smallest = Math.min(phone.reservations.sms, phone.reservations.call)
      const level = !limit
        ? 'paused'
        : used >= limit || (money && left < smallest)
          ? 'full'
          : used * 10 >= limit * 9 || (money && left < phone.reservations.call)
            ? 'critical'
            : used * 4 >= limit * 3
              ? 'warn'
              : peak * 4 >= limit * 3
                ? 'past'
                : 'ok'
      const reading = fmt(used) + ' of ' + fmt(limit)
      const high = fmt(peak)
      const note =
        level === 'paused'
          ? 'Paused'
          : level === 'full'
            ? money
              ? 'No standard delivery fits'
              : key.startsWith('all')
                ? 'Shared allowance used'
                : key === 'verify'
                  ? 'At the limit for one account or number'
                  : 'Personal allowance used'
            : fmt(left) + ' left'
      let detail = level === 'past' ? 'Reached ' + high + ' in the past 24 hours' : note
      const channel = channels[key]
      if (left && channel?.enabled && limits.phone && !phone.stopped) {
        const funded = Math.floor(remaining / channel.cost)
        if (funded < left)
          detail += ' · Up to ' + funded + ' ' + channel.unit + ' if all funds go here'
        // Waiting jobs are rechecked at dispatch and have no hold yet.
        const waiting = channel.queue?.waiting || 0
        if (waiting > Math.min(left, funded)) {
          flag(
            'critical',
            label +
              ' · ' +
              waiting +
              ' waiting, room for up to ' +
              Math.min(left, funded) +
              ' right now',
            key + 'Pending',
          )
        }
      }
      rows.push({
        key,
        label,
        reading,
        detail,
        used,
        limit,
        peak,
        level,
        unit: money ? 'microUSD' : 'count',
      })
      // Verification retries are a local abuse guard. Show the highest
      // personal use in its own row. Only the shared pool, budget or service
      // health can trigger a verification warning across the dashboard.
      if (key !== 'verify' && level !== 'ok' && level !== 'paused') {
        const suffix =
          level === 'past'
            ? detail + ' · ' + reading + ' now'
            : reading + ' · ' + note + (peak > used ? ' · peak ' + high : '')
        flag(level, label + ' · ' + suffix, key)
      }
    }
    const awaiting = (key) => {
      const ch = channels[key]
      return ch.enabled && limits[key] ? (ch.queue?.waiting || 0) * ch.cost : 0
    }
    const calls = awaiting('allCall'),
      texts = awaiting('allSms')
    if (
      limits.phone &&
      !phone.stopped &&
      calls &&
      texts &&
      calls <= remaining &&
      texts <= remaining &&
      calls + texts > remaining
    ) {
      flag(
        'critical',
        'Calls and texts waiting may need ' +
          dollars(calls + texts) +
          ' in standard holds. ' +
          dollars(remaining) +
          ' available now.',
        'pendingBudget',
      )
    }
  }
  for (const [queue, window, label, key] of [
    [callQueue, CALL_WINDOW, 'Call', 'callQueue'],
    [textQueue, SMS_WINDOW, 'Text', 'textQueue'],
  ]) {
    if (!queue?.waiting) continue
    const ratio = (queue.oldestSeconds * 1000) / window
    if (ratio >= 0.75)
      flag(
        ratio >= 0.9 ? 'critical' : 'warn',
        label +
          ' queue · oldest wait ' +
          Math.floor(queue.oldestSeconds / 60) +
          ' min · ' +
          (key === 'callQueue'
            ? CALL_WINDOW / 60000 +
              ' min standard, ' +
              BUSY_CALL_WINDOW / 60000 +
              ' with longer wait'
            : window / 60000 + ' min limit'),
        key,
      )
  }
  if (push) {
    if (!push.ios)
      flag('critical', 'Apple push is unavailable. Check the APNs certificate.', 'apns')
    else if (Number.isFinite(push.appleDays) && push.appleDays <= 30)
      flag(
        push.appleDays <= 7 ? 'critical' : 'warn',
        'Renew the Apple push certificate within ' + push.appleDays + ' days.',
        'apns',
      )
    if (!push.android)
      flag('critical', 'Android push is unavailable. Check Firebase delivery settings.', 'fcm')
  }
  if (pushQueue?.waiting && pushQueue.oldestSeconds >= 60) {
    flag(
      pushQueue.oldestSeconds >= 180 ? 'critical' : 'warn',
      'Mobile push · ' +
        pushQueue.waiting +
        ' still waiting · oldest wait ' +
        Math.floor(pushQueue.oldestSeconds / 60) +
        ' min',
      'pushQueue',
    )
  }
  if (delivery?.unreviewed)
    flag(
      delivery.unreviewed >= 3 ? 'critical' : 'warn',
      delivery.unreviewed +
        ' delivery ' +
        (delivery.unreviewed === 1 ? 'issue' : 'issues') +
        ' to review · last 24 hours',
      'delivery',
    )
  const time = timeCapacity(limits, assistant, maxTimeRequests)
  alerts.push(...time.alerts)
  alerts.sort((a, b) => levels.indexOf(b.level) - levels.indexOf(a.level))
  return { level: alerts[0]?.level || 'ok', alerts, rows, timeRows: time.rows }
}
module.exports = { capacity }
