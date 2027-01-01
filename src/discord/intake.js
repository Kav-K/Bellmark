'use strict'

// Interaction handoff. Direct messages have a separate boundary in chat.js. Keep a
// positive list. Never copy an interaction wholesale, even for diagnostics.
// No message object (including the resolved target), attachment, author of the
// selected message, channel contents, guild name, or profile goes downstream.
const commandFields = new Set([
  'thing',
  'request',
  'briefing',
  'when',
  'important',
  'repeat',
  'phone',
  'escalate',
  'persistent',
  'timezone',
  'followups',
])
const formFields = new Set([
  'answer',
  'when',
  'choice',
  'note',
  'repeat',
  'important',
  'phone',
  'escalate',
  'persistent',
])
// Only the corresponding private modal may submit phone fields. Do not
// forward a number or code to any command, reminder editor or AI handler.
const phoneFields = new Map([
  ['request', new Set(['mobile', 'owned'])],
  ['verify', new Set(['digits'])],
  ['enable', new Set(['calls'])],
  ['zone', new Set(['city'])],
])
function intake(raw) {
  const user = raw.member?.user || raw.user
  const data = raw.data || {}
  const event = {
    id: raw.id,
    type: raw.type,
    application_id: raw.application_id,
    // Discord requires this one-use reply handle. It is never persisted.
    token: raw.token,
    context: raw.context,
    channel_id: raw.channel_id,
    guild_id: raw.guild_id,
    user: { id: user?.id, bot: !!user?.bot },
    authorizing_integration_owners: { 1: raw.authorizing_integration_owners?.['1'] },
    data: { type: data.type, name: data.name },
  }
  if (
    raw.guild_id &&
    typeof raw.app_permissions === 'string' &&
    /^\d{1,24}$/.test(raw.app_permissions)
  )
    event.textOnly = (BigInt(raw.app_permissions) & (1n << 14n)) === 0n
  // A component may originate on a lasting DM or a private interaction.
  // Carry one bit for in-place updates. Never inspect the message on a
  // context-menu command or pass its text or other fields to the scheduler.
  if (raw.type === 3 || raw.type === 5) {
    const source = raw.message
    event.privateCard = !!(
      source?.flags & 64 &&
      source.author?.id === raw.application_id &&
      (!source.interaction_metadata?.user || source.interaction_metadata.user.id === user?.id)
    )
  }
  if (raw.type === 2 && data.type === 3) {
    event.data.target_id = data.target_id
  } else if (raw.type === 2 || raw.type === 4) {
    event.data.options = (data.options || [])
      .filter((o) => commandFields.has(o.name))
      .map((o) => ({ name: o.name, value: o.value, focused: !!o.focused }))
  } else if (raw.type === 3) {
    event.data.custom_id = data.custom_id
    event.data.values = data.values?.slice(0, 1)
  } else if (raw.type === 5) {
    event.data.custom_id = data.custom_id
    event.data.components = []
    const [area, action] = String(data.custom_id).split(':')
    const allowed =
      area === 'ph'
        ? phoneFields.get(action)
        : area === 'start-zone'
          ? phoneFields.get('zone')
          : formFields
    for (const row of data.components || []) {
      const c = row.component || row.components?.[0] || row
      if (allowed?.has(c.custom_id))
        event.data.components.push({
          custom_id: c.custom_id,
          value: c.value,
          values: c.values?.slice(0, 1),
        })
    }
  }
  return event
}

module.exports = { intake }
