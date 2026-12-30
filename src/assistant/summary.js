'use strict'

// The time service works in nanodollars, independently of the phone budget.
// Use its actual hold for the last request. A nonzero balance can still
// be too small to safely admit another request.
const { CENT, HOLD, enabled } = require('./policy')
const usd = (n) => '$' + (n / 1e9).toFixed(n % 10000000 === 0 ? 2 : 5)
function timeCapacity(limits, stats, personal) {
  const rows = [],
    alerts = []
  const flag = (level, key, message) => alerts.push({ level, key, message })
  if (!stats) {
    if (enabled(limits))
      flag('critical', 'timeService', 'Time service unavailable. Local times still work.')
    return { rows, alerts }
  }
  if (stats.review)
    flag('full', 'timePricing', 'Check the OpenAI rate. Time suggestions have stopped.')
  if (stats.cooling) flag('warn', 'timeCooling', 'OpenAI time suggestions are temporarily paused.')
  if (stats.unknown)
    flag(
      'warn',
      'timeUnknown',
      stats.unknown + ' unconfirmed OpenAI request(s) still count against the budget.',
    )
  if (stats.pending > stats.running)
    flag('warn', 'timeAccounting', 'Time receipts are waiting for the cost ledger.')
  for (const [key, label, used] of [
    ['aiDayCents', 'AI budget · 24 hours', stats.day],
    ['aiCapCents', 'AI budget · lifetime', stats.committed],
    ['allAi', 'Time requests across Bellmark', stats.recent],
    ['ai', 'Most time requests for one person', personal],
  ]) {
    const money = key.endsWith('Cents'),
      fmt = money ? usd : String
    const limit = limits[key] * (money ? CENT : 1),
      left = Math.max(0, limit - used)
    const level = !limit
      ? 'paused'
      : left < (money ? HOLD : 1)
        ? 'full'
        : used * 10 >= limit * 9
          ? 'critical'
          : used * 4 >= limit * 3
            ? 'warn'
            : 'ok'
    const reading = fmt(used) + ' of ' + fmt(limit)
    const detail =
      level === 'paused'
        ? 'Paused'
        : level === 'full'
          ? 'Local times still work'
          : fmt(left) + ' left'
    rows.push({
      key,
      label,
      reading,
      detail,
      used,
      limit,
      level,
      unit: money ? 'nanoUSD' : 'count',
    })
    if (level !== 'ok' && level !== 'paused')
      flag(level, key, label + ' · ' + reading + ' · ' + detail)
  }
  return { rows, alerts }
}
module.exports = { timeCapacity }
