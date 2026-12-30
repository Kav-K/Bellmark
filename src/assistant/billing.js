'use strict'

// Use the same central accounting protocol as the phone broker, with
// a dedicated producer and outbox. Only the ledger worker can send it.
const { MODEL: timeModel } = require('./policy')
const { MODEL: manageModel } = require('./management')
const service = 'bellmark-ai',
  operation = 'time.parse'
function event(row, normalize) {
  const manage = row.operation === 'reminder.manage',
    MODEL = manage ? manageModel : timeModel
  const usage =
    row.input === null
      ? undefined
      : {
          input_tokens: row.input,
          output_tokens: row.output,
          input_tokens_details: { cached_tokens: row.cached },
        }
  const outcome =
    row.state === 'unknown'
      ? 'uncertain'
      : row.state === 'rejected' || row.state === 'incomplete'
        ? 'failed'
        : 'completed'
  return normalize(
    { model: MODEL, usage },
    {
      service,
      operation: manage ? 'reminder.manage' : operation,
      model: MODEL,
      fallback_uuid: row.id,
      observed_at_ms: row.at,
      duration_ms: row.elapsed ?? 0,
      outcome,
      ...(row.cost == null ? {} : { cost_usd: row.cost / 1e9 }),
    },
  )
}
function billing() {
  const base = '/opt/kaveenk-cost-accounting-vendors-v2'
  const { normalizeOpenAI } = require(base + '/node_normalizer.cjs')
  const reporter = require(base + '/node_reporter.cjs').createReporter({
    service,
    operations: [operation, 'reminder.manage'],
    spoolDir: '/var/lib/kaveenk-cost-outbox/bellmark-ai',
    autoStart: false,
  })
  return {
    ready: reporter.ready,
    async emit(row) {
      const ack = await reporter.recordProviderEvent(event(row, normalizeOpenAI))
      if (!ack?.durable) throw Error('Accounting unavailable')
    },
    close: () => reporter.close(),
  }
}
module.exports = { billing, event }
