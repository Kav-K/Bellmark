'use strict'

// Write only provider facts. The platform normalizer converts a provider resource
// identifier into its non-reversible receipt ID. No raw resource IDs leave the broker.
const BASE = '/opt/kaveenk-cost-accounting-vendors-v2'
const operations = ['twilio.verify', 'twilio.sms', 'twilio.call']
const service = 'bellmark'
function billing(spoolDir = '/var/lib/kaveenk-cost-outbox/bellmark') {
  const normalizer = require(BASE + '/node_normalizer.cjs')
  const reporter = require(BASE + '/node_reporter.cjs').createReporter({
    service,
    operations,
    spoolDir,
    autoStart: false,
  })
  async function emit(row) {
    const native = row.sid?.slice(0, 2).toUpperCase() + row.sid?.slice(2).toLowerCase()
    const event = normalizer.makeProviderEvent({
      provider: 'twilio',
      service,
      operation: 'twilio.' + row.kind,
      ...(row.sid ? { response_id: native } : { request_id: 'bellmark.' + row.job }),
      observed_at_ms: row.at,
      usage: { status: 'unavailable', ...(row.segments != null && { sms_segments: row.segments }) },
      model: 'unknown',
      outcome:
        row.state === 'sent'
          ? 'completed'
          : ['failed', 'blocked'].includes(row.state)
            ? 'failed'
            : 'uncertain',
    })
    if (row.price !== null) event.cost_usd = row.price / 1000000
    const ack = await reporter.recordProviderEvent(event)
    if (!ack?.durable) throw Error('Receipt unavailable')
  }
  return {
    ready: reporter.ready,
    emit,
    health: () => reporter.getHealth(),
    close: () => reporter.close(),
  }
}

module.exports = { billing }
