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
  manageButton,
  newButton,
  helpButton,
  commandHelp,
} = require('./components')
const { colors, card, present } = require('./embeds')
const { conversation, manage } = require('./manage')
const { phoneDefaults, stripChannel } = require('./phone-defaults')
const { listRequest, requestText, createRequest } = require('./direct-language')
const { directActions, revision, scopedList, help } = require('./direct-actions')
const { available } = require('../assistant/access')
const { today } = require('../reminders/briefing')

function incoming(m) {
  if (
    !m ||
    m.guild_id ||
    m.webhook_id ||
    m.application_id ||
    m.message_snapshots?.length ||
    m.message_reference?.type === 1 ||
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
  return {
    user: m.author.id,
    id: m.id,
    channel: m.channel_id,
    content: m.content.slice(0, 501),
    at: m.timestamp === undefined ? undefined : Date.parse(m.timestamp),
  }
}
function chatSettings(p, uid, custom = 'chat:menu') {
  const [, action, k] = String(custom).split(':')
  const member = p.member(uid)
  if (action === 'off' || action === 'forget') directActions(p).forget(uid)
  if (action === 'off') {
    p.preferences(uid, { chat: false })
    return response('AI off. Recent context cleared. You can still send reminder requests.', [
      row(newButton(), manageButton(), helpButton()),
    ])
  }
  if (action === 'forget') {
    if (member.chat) p.chat.begin(uid, true)
    return response('Recent context cleared. Your reminders are unchanged.')
  }
  if (action === 'enable') {
    const consent = p.readDraft(uid, k, true)
    check(
      consent.prompt === 'chat' && consent.session === p.access.sessionVersion(uid),
      'Open /chat to start again.',
    )
    check(available(p, uid), 'Choose a time zone in /setup first, or try again later.')
    directActions(p).forget(uid)
    p.preferences(uid, { chat: true })
    const intro =
      'Ask a question like “Which of my reminders are about travel?” Review AI suggestions before saving.'
    return response(
      intro,
      [row(btn('Chat settings', 'chat:menu'))],
      card('AI chat is on', colors.schedule, intro, 'Type “forget” to start fresh'),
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
    : 'You can already set, list, move and cancel reminders by DM. AI is optional for more complex requests.'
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
        ? row(btn('Forget context', 'chat:forget'), btn('Turn off AI', 'chat:off'))
        : row(btn('Use AI for chat', 'chat:enable:' + token)),
    ],
    card(enabled ? 'AI chat is on' : 'Optional AI chat', colors.calendar, copy),
  )
}
function directChat(p, { open, reply, typing }) {
  const waiting = new Map()
  const local = directActions(p)
  async function handle(m, uid, intakeVersion, verifiedChannel) {
    const valid = () =>
      p.access.read(uid)?.handle === intakeVersion.handle &&
      p.access.read(uid)?.version === intakeVersion.version &&
      !p.access.read(uid).suspended
    if (!valid()) return
    const member = p.member(uid)
    if (!member.installed) return
    const channel = verifiedChannel || (await open(m.user))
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
      const message = text(m.content, 500)
      if (/^(forget|clear context|start over)[!.]?$/i.test(message)) {
        return send(chatSettings(p, uid, 'chat:forget'))
      }
      if (/^(stop|chat off|turn off chat|stop chat)[!.]?$/i.test(message)) {
        return send(chatSettings(p, uid, 'chat:off'))
      }
      if (/^(chat|settings|privacy|ai options)[?.!]?$/i.test(message))
        return send(chatSettings(p, uid))
      if (/^(?:help|hello|hi|hey)[?.!]?$/i.test(message)) return send(help())
      // A preference change during channel verification must not upgrade a
      // private, non-AI request to an OpenAI conversation, or vice versa.
      check(enabled === m.ai, 'Your AI setting changed. Please send the message again.')
      const askingTime = !enabled && local.awaiting(uid) && /^(today|tomorrow)[.!]?$/i.test(message)
      const scope = !askingTime && listRequest(requestText(message))
      if (scope) {
        const result = scope === 'today' ? today(p, uid) : scopedList(p, uid, scope)
        if (!enabled) {
          local.rememberMenu(uid, result, scope)
          return send(result)
        }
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
      let defaults = {}
      if (!enabled && createRequest(stripChannel(requestText(message)))) {
        defaults = await phoneDefaults(p, uid, message)
        if (!valid() || p.member(uid).chat !== m.ai) return
      }
      const handled = local.run(uid, message, m.revision, m.at, defaults)
      if (handled) return send(handled)
      if (!enabled) {
        // Preserve an uncommon instruction for one scoped review, never turn
        // on persistent sharing or silently send the member's list to OpenAI.
        if (
          /\b(?:remind(?:er)?s?|cancel|snooze|mark|shift|move|reschedule|update|schedule|delete|postpone|done|change|tomorrow|upcoming|next week)\b/i.test(
            message,
          )
        ) {
          if (available(p, uid) && p.timeClient.manage)
            return send(manage(p, uid, { options: [{ name: 'request', value: message }] }, 2))
          return send(
            response('I couldn’t tell which reminder you meant. Choose one below.', [
              row(manageButton(), newButton()),
            ]),
          )
        }
        if (p.hit(uid, 'chat-intro', 2, 5 * MIN)) return send(help())
        return
      }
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
  // A Discord-only install has no web callback. Before creating the
  // account, bind the signed proof to a fresh event in the user's own DM.
  const joining = new Map()
  async function firstMessage(m, uid) {
    if (!p.installs.fresh(m.at)) return
    const pending = joining.get(uid)
    if (pending) {
      if (
        pending.length < 3 &&
        pending[0].channel === m.channel &&
        !pending.some((x) => x.id === m.id)
      )
        pending.push(m)
      return
    }
    if (joining.size >= 512) return
    const batch = [m]
    joining.set(uid, batch)
    try {
      const at = await p.installs.wait(uid)
      if (at === undefined || m.at < at || !p.installs.fresh(m.at)) return
      if ((await open(m.user)) !== m.channel) return
      if (!p.installs.redeem(m.user, at, m.at)) return
      const session = p.access.read(uid)
      return Promise.all(
        batch
          .filter((x) => x.at >= at && p.installs.fresh(x.at))
          .map((x) => dispatch(x, uid, session, m.channel)),
      )
    } finally {
      joining.delete(uid)
    }
  }
  function direct(raw) {
    const m = incoming(raw)
    if (!m) return
    const uid = p.uidFor(m.user)
    const session = p.access.read(uid)
    if (session?.suspended) return
    if (!session || !p.member(uid).installed) return firstMessage(m, uid)
    // An event replay must not act on a new account with the same Discord ID.
    if (m.at !== undefined && (!p.installs.fresh(m.at) || p.installs.predatesAccount(uid, m.at)))
      return
    return dispatch(m, uid, session)
  }
  function dispatch(m, uid, session, verifiedChannel) {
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
    m.at ??= p.clock()
    m.revision = revision(p, uid)
    m.ai = p.member(uid).chat
    const previous = waiting.get(uid)
    if (previous?.depth >= 3 && !urgent) return
    if (urgent && previous) previous.queue.cancelled = true
    const queue = previous && !urgent ? previous.queue : { cancelled: false }
    const start = previous && !urgent ? previous.task : Promise.resolve()
    const task = start
      .then(() => {
        if (!queue.cancelled) return handle(m, uid, session, verifiedChannel)
      })
      .catch(() => p.inc('chat_error'))
      .finally(() => {
        if (waiting.get(uid)?.task === task) waiting.delete(uid)
      })
    waiting.set(uid, { task, depth: urgent ? 1 : (previous?.depth || 0) + 1, queue })
    return task
  }
  return direct
}
module.exports = { directChat, chatSettings, incoming }
