'use strict'

// Only ordinary private messages addressed to this app are candidates.
// No guild, shared conversation, attachment or quoted message enters chat.
const { validSnow, text, notice, check } = require('../shared/validation')
const { APP, MIN } = require('../shared/constants')
const { id } = require('../shared/crypto')
const {
  row,
  btn,
  response,
  privateList,
  manageButton,
  newButton,
  helpButton,
  commandHelp,
} = require('./components')
const { colors, card, present } = require('./embeds')
const { conversation } = require('./manage')
const { available } = require('../assistant/access')
const { today } = require('../reminders/briefing')

function incoming(m) {
  if (
    !m ||
    m.guild_id ||
    m.webhook_id ||
    m.application_id ||
    m.author?.bot ||
    m.author?.system ||
    m.author?.id === APP ||
    ![0, 19].includes(m.type) ||
    !validSnow(m.author?.id) ||
    !validSnow(m.id) ||
    !validSnow(m.channel_id) ||
    typeof m.content !== 'string' ||
    !m.content.trim()
  )
    return
  return { user: m.author.id, id: m.id, channel: m.channel_id, content: m.content.slice(0, 501) }
}
function chatSettings(p, uid, custom = 'chat:menu') {
  const [, action, k] = String(custom).split(':')
  const member = p.member(uid)
  if (action === 'off') {
    p.preferences(uid, { chat: false })
    return response('Chat off. Recent context cleared.', [
      row(newButton(), manageButton(), helpButton()),
    ])
  }
  if (action === 'forget') {
    p.chat.begin(uid, true)
    return response('Recent context cleared. Your reminders are unchanged.')
  }
  if (action === 'enable') {
    const consent = p.readDraft(uid, k, true)
    check(
      consent.prompt === 'chat' && consent.session === p.access.sessionVersion(uid),
      'Open /chat to start again.',
    )
    check(available(p, uid), 'Choose a time zone in /setup first, or try again later.')
    p.preferences(uid, { chat: true })
    const intro =
      'Send a message here, like “Remind me to water the plants Friday at 4”. I’ll check with you before saving.'
    return response(
      intro,
      [row(btn('Chat settings', 'chat:menu'))],
      card('Chat is on', colors.schedule, intro, 'Type “forget” to start fresh'),
    )
  }
  if (!member.installed) return response('Add Bellmark to your Discord account first.')
  if (!member.zone)
    return response('Choose New reminder to set your time zone and get started.', [
      row(newButton(), helpButton()),
    ])
  const enabled = member.chat
  const message = enabled
    ? 'Try “What’s due tomorrow?” then “Move the second one to Friday.”'
    : 'Use New reminder without chat, or enable chat to schedule by conversation.'
  const privacy =
    'OpenAI receives what you type to this bot, recent context, your local time and active reminders. Context clears after 20 minutes or when you type “forget”.'
  const copy = message + '\n\n' + privacy
  const token = enabled
    ? null
    : p.draft(uid, { prompt: 'chat', session: p.access.sessionVersion(uid) })
  return response(
    copy,
    [
      row(newButton(), manageButton(), helpButton()),
      enabled
        ? row(btn('Forget context', 'chat:forget'), btn('Turn off', 'chat:off'))
        : row(btn('Enable chat', 'chat:enable:' + token)),
    ],
    card(enabled ? 'Chat is on' : 'Chat with Bellmark', colors.calendar, copy),
  )
}
function directChat(p, { open, reply, typing }) {
  const waiting = new Map()
  async function handle(m, uid, intakeVersion) {
    const valid = () =>
      p.access.read(uid)?.handle === intakeVersion.handle &&
      p.access.read(uid)?.version === intakeVersion.version &&
      !p.access.read(uid).suspended
    if (!valid()) return
    const member = p.member(uid)
    if (!member.installed) return
    const channel = await open(m.user)
    if (!valid() || channel !== m.channel) return
    const send = async (r, epoch) => {
      const current = () => valid() && (!epoch || p.chat.valid(uid, epoch))
      if (!current()) return
      const { content, embeds, components } = present(r, false).data
      await reply(
        uid,
        { content, embeds, components },
        id(),
        current,
        p.clock() + 20 * MIN,
        epoch ? 'chat:' + epoch : 'chat',
      )
      p.inc('chat_replies')
    }
    let epoch
    try {
      // These exact shortcuts use Discord buttons. A stale command can fail
      // before reaching our gateway, and chat consent is not needed to recover.
      const shortcut = m.content.trim()
      const recovery =
        /^(?:[!/]?refresh|outdated|discord help|(?:this )?command is outdated(?:,? please try again in a few minutes)?)[.!?]?$/i.test(
          shortcut,
        )
      if (recovery || /^[!/]?(?:remind(?: me)?|new reminder)$/i.test(shortcut)) {
        if (p.hit(uid, 'manual-menu', 6, 5 * MIN)) {
          p.inc(recovery ? 'command_help' : 'manual_menu')
          await send(commandHelp(recovery))
        }
        return
      }
      const enabled = p.member(uid).chat
      if (!enabled) {
        if (p.hit(uid, 'chat-intro', 2, 5 * MIN)) await send(chatSettings(p, uid))
        return
      }
      const message = text(m.content, 500)
      if (/^(forget|clear context|start over)[!.]?$/i.test(message))
        return send(chatSettings(p, uid, 'chat:forget'))
      if (/^(stop|chat off|turn off chat|stop chat)[!.]?$/i.test(message))
        return send(chatSettings(p, uid, 'chat:off'))
      if (/^(help|chat|settings|privacy)[?.!]?$/i.test(message)) return send(chatSettings(p, uid))
      if (/^(list|my reminders|reminders|today)[?.!]?$/i.test(message)) {
        const result = /^today/i.test(message) ? today(p, uid) : privateList(p, uid)
        // The select menu has exactly the visible order, including pagination
        // and overdue grouping. A follow-up like “the second one” refers to it.
        const choices =
          result.data.components
            ?.flatMap((row) => row.components)
            .find((item) => item.custom_id === 'choose')?.options || []
        const focus = choices.map(({ value }) => {
          const [id, version] = value.split(':')
          return { id, version: Number(version) }
        })
        const context = p.chat.begin(uid)
        epoch = context.epoch
        p.chat.remember(uid, epoch, {
          turns: [message, 'Displayed the reminders in focus, in that order.'],
          focus,
        })
        return send(result, epoch)
      }
      // Never treat chat as a place to enter phone verification codes or tokens.
      if (
        /^\d{6}$|https?:\/\/(?:www\.)?discord(?:app)?\.com\/channels\/|<@|<#|(?:\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}\b|(?:sk|ghp|xoxb)[_-][\w-]{12}/i.test(
          message,
        )
      )
        return send(
          response(
            'Leave codes, phone numbers, mentions and Discord links out of chat. For a message, choose Apps → Remind me.',
          ),
        )
      check(
        available(p, uid) && p.timeClient.manage,
        'Chat is unavailable right now. Use /reminders.',
      )
      const turn = conversation(p, uid, message)
      epoch = turn.epoch
      void typing(m.channel).catch(() => {})
      const result = await turn.finish()
      return send(result, epoch)
    } catch (err) {
      return send(response(notice(err), [row(manageButton())]), epoch)
    }
  }
  return function direct(raw) {
    const m = incoming(raw)
    if (!m) return
    const uid = p.uidFor(m.user)
    const session = p.access.read(uid)
    if (
      !session ||
      session.suspended ||
      !p.member(uid).installed ||
      !p.claim('dm/' + m.id) ||
      !p.allow(uid, 'action')
    )
      return
    // A follow-up must see the previous answer. Backpressure is per account.
    // Opt-out and Forget take priority even while a model request is in flight.
    const urgent =
      /^(forget|clear context|start over|stop|stop chat|chat off|turn off chat)[!.]?$/i.test(
        m.content.trim(),
      )
    const previous = waiting.get(uid)
    if (previous?.depth >= 3 && !urgent) return
    if (urgent && previous) previous.queue.cancelled = true
    const queue = previous && !urgent ? previous.queue : { cancelled: false }
    const start = previous && !urgent ? previous.task : Promise.resolve()
    const task = start
      .then(() => {
        if (!queue.cancelled) return handle(m, uid, session)
      })
      .catch(() => p.inc('chat_error'))
      .finally(() => {
        if (waiting.get(uid)?.task === task) waiting.delete(uid)
      })
    waiting.set(uid, { task, depth: urgent ? 1 : (previous?.depth || 0) + 1, queue })
    return task
  }
}
module.exports = { directChat, chatSettings, incoming }
