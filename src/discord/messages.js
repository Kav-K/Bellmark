'use strict'

// Discord delivery, private interaction responses and removal of expired bot messages.

const { delivery, secure } = require('./components')
const { present, testDM } = require('./embeds')
const { directChat } = require('./chat')
const { interact } = require('./interactions')
const { APP, MIN } = require('../shared/constants')
const { id, vault } = require('../shared/crypto')
const { check, validSnow } = require('../shared/validation')

function classify(error) {
  if ([50007, 50001, 50013, 50278, 10013].includes(+error?.code) || error?.status === 403)
    return 'blocked'
  return !error?.status || error.status === 429 || error.status >= 500 ? 'retry' : 'failed'
}
// Update only our own ephemeral cards. Ordinary DMs, first responses and
// modals without a private parent always get a new private response.
function callback(interaction, result, deferred) {
  if (!interaction.privateCard || ![3, 5].includes(interaction.type)) return result
  const waiting = result.type === 5 && deferred
  if (!waiting && (result.type !== 4 || result.data.flags !== 64)) return result
  const { content, components, embeds } = result.data
  return {
    type: 7,
    data: {
      content: waiting ? 'Checking…' : content,
      components: components || [],
      embeds: embeds || [],
      allowed_mentions: secure,
    },
  }
}
function messenger(planner, rest, key) {
  const storage = vault(key)
  planner.db.exec(
    'CREATE TABLE IF NOT EXISTS receipts(k TEXT PRIMARY KEY,rid TEXT,version INTEGER,addr TEXT,at INTEGER,tries INTEGER DEFAULT 0,ready INTEGER)',
  )
  function metric(err, path) {
    const code = Number(err?.code)
    planner.inc(
      path +
        '_' +
        (Number.isInteger(code) && code >= 1000 && code < 1000000 ? String(code) : classify(err)),
    )
  }
  async function open(recipient) {
    const channel = await rest.post('/users/@me/channels', { body: { recipient_id: recipient } })
    check(
      validSnow(channel.id) &&
        channel.type === 1 &&
        (!channel.recipients || channel.recipients.some((x) => x.id === recipient)),
      'Private channel unavailable.',
    )
    return channel.id
  }
  async function send(uid, body, nonce, ok = () => true) {
    const access = planner.access.guard(uid)
    const channel = { id: await open(planner.who(uid)) }
    const latest = planner.access.guard(uid)
    check(
      access.handle === latest.handle && access.version === latest.version,
      'This account changed.',
      409,
    )
    if (!ok()) return null
    const reply = await rest.post('/channels/' + channel.id + '/messages', {
      body: { ...body, nonce, enforce_nonce: true, allowed_mentions: secure },
    })
    check(
      validSnow(reply.id) && reply.channel_id === channel.id && reply.author?.id === APP,
      'Unable to confirm private delivery.',
    )
    return { channel: channel.id, message: reply.id }
  }
  async function dm(job, reminder) {
    try {
      const address = await send(job.uid, delivery(reminder, job.kind), job.job, () =>
        planner.isCurrent(job),
      )
      if (!address) return 'off'
      planner.run(
        'INSERT OR IGNORE INTO receipts(k,rid,version,addr,at,ready) VALUES (?,?,?,?,?,?)',
        job.job,
        job.rid,
        job.version,
        storage.seal('receipt/' + job.job, address),
        planner.clock(),
        planner.clock(),
      )
      return 'sent'
    } catch (e) {
      metric(e, 'dm_error')
      return classify(e)
    }
  }
  async function briefing(uid, body, nonce, ok, until, scope = 'briefing') {
    const addr = await send(uid, body, nonce, ok)
    if (addr)
      planner.run(
        'INSERT INTO receipts(k,rid,version,addr,at,ready) VALUES(?,?,0,?,?,?)',
        nonce,
        scope,
        storage.seal('receipt/' + nonce, addr),
        planner.clock(),
        until,
      )
    return !!addr
  }
  async function clean() {
    const now = planner.clock()
    // Delete only copies that this very bot delivered. Never touch a selected source.
    const pending = planner.all(
      // A newer chat reply supersedes the previous review and its controls.
      // Do not accelerate failed deletes, reminders or morning briefings.
      `SELECT t.* FROM receipts t
       WHERE (ready<=? OR (tries=0 AND substr(t.rid,1,5)='chat:' AND
           NOT EXISTS (SELECT 1 FROM chat_settings c WHERE c.epoch=substr(t.rid,6))))
       AND NOT EXISTS (SELECT 1 FROM reminders r WHERE r.id=t.rid AND r.version=t.version)
       ORDER BY t.ready LIMIT 6`,
      now,
    )
    for (const t of pending) {
      const a = storage.open('receipt/' + t.k, t.addr)
      try {
        check(validSnow(a.message) && validSnow(a.channel))
        await rest.delete('/channels/' + a.channel + '/messages/' + a.message)
        planner.inc('dm_cleaned')
      } catch (e) {
        if (e?.status !== 404 && e?.code !== 10008 && t.tries < 5) {
          planner.run(
            'UPDATE receipts SET ready=?,tries=tries+1 WHERE k=?',
            now + [1, 3, 10, 60, 300][t.tries] * MIN,
            t.k,
          )
          continue
        }
        if (e?.status !== 404) planner.inc('dm_cleanup_error')
      }
      planner.run('DELETE FROM receipts WHERE k=?', t.k)
    }
  }
  async function dispatch(interaction) {
    let result
    try {
      result = interact(planner, interaction)
      if (!result) return
      const { testFor, finish, ...reply } = result
      const body = callback(interaction, present(reply, interaction.textOnly), !!finish)
      await rest.post('/interactions/' + interaction.id + '/' + interaction.token + '/callback', {
        body,
        auth: false,
      })
      if (finish) {
        const followup = await finish()
        const { content, components, embeds } = present(followup, interaction.textOnly).data
        await rest.patch('/webhooks/' + APP + '/' + interaction.token + '/messages/@original', {
          body: { content, components, embeds: embeds || [], allowed_mentions: secure },
          auth: false,
        })
      }
      if (testFor) {
        let state = 'sent'
        try {
          await send(testFor, testDM(), id())
        } catch (e) {
          metric(e, 'test')
          state = classify(e) === 'blocked' ? 'blocked' : 'failed'
        }
        planner.run('UPDATE members SET dmState=? WHERE uid=?', state, testFor)
        planner.inc('test_' + state)
        const content =
          state === 'sent'
            ? 'A private test message was accepted by Discord. Check your DMs and message requests.'
            : 'Discord didn’t accept the DM. Check that Bellmark is installed on your account, open a DM with the app, review your privacy settings, then retry.'
        await rest.patch('/webhooks/' + APP + '/' + interaction.token + '/messages/@original', {
          body: { content, allowed_mentions: secure },
          auth: false,
        })
      }
    } catch (e) {
      metric(e, 'callback')
    }
  }
  const direct = directChat(planner, {
    open,
    reply: briefing,
    typing: (channel) => rest.post('/channels/' + channel + '/typing'),
  })
  return { send, dm, clean, dispatch, briefing, direct }
}

module.exports = { classify, messenger }
