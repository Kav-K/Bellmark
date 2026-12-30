'use strict'

// Authorize the actor, reject duplicates, then route commands, button clicks and modal submissions.

const {
  actions,
  btn,
  confirm,
  custom,
  draftResponse,
  durations,
  label,
  line,
  link,
  manageButton,
  marker,
  modal,
  privateList,
  response,
  row,
  scheduleModal,
  select,
  setup,
  setupButton,
  values,
} = require('./components')
const { sourceUrl } = require('./links')
const { autoComplete, parseOneLine } = require('./phrases')
const { APP, HOUR, MIN, ORIGIN } = require('../shared/constants')
const { Problem, check, notice, text, validSnow } = require('../shared/validation')

function interact(planner, interaction) {
  let uid
  try {
    check(
      interaction.application_id === APP && [2, 3, 4, 5].includes(interaction.type),
      'Unexpected interaction.',
    )
    const actor = interaction.member?.user || interaction.user
    check(validSnow(actor?.id) && !actor.bot, 'Use a personal Discord account.')
    const owner = interaction.authorizing_integration_owners?.['1']
    // An ordinary bot DM button can omit the installation owner. Resolve the
    // actor independently and scope every lookup, action and draft to that actor.
    const botDm =
      !interaction.guild_id && interaction.context === 1 && [3, 5].includes(interaction.type)
    check(
      owner === actor.id || (!owner && botDm),
      'Add Bellmark to your own account first at ' + ORIGIN + '.',
    )
    check(validSnow(interaction.id), 'Invalid interaction.')
    if (!planner.claim(interaction.id)) return null
    uid = planner.uidFor(actor.id)
    const payload = interaction.data || {},
      options = Object.fromEntries((payload.options || []).map((x) => [x.name, x.value]))
    if (interaction.type === 4) {
      if (!planner.hit(uid, 'complete', 50, MIN)) return { type: 8, data: { choices: [] } }
      return autoComplete(planner, uid, options, payload.options?.find((x) => x.focused)?.name)
    }
    check(planner.hit(uid, 'action', 35, MIN), 'Wait a moment before trying another action.', 429)
    if (interaction.type === 2 && payload.name === 'version') {
      const build = planner.measure?.()
      return response(
        '**Bellmark · public source**\n' +
          (build?.checked
            ? 'Running revision ' + build.commit + '\nArchive SHA-256 ' + build.bundleSHA256
            : 'The running revision could not be verified.') +
          '\nI don’t scan your chats. I keep a link to a message you select, not its contents, attachments or author. Your own note is saved for delivery.',
        [
          row(
            link('Verify this build', ORIGIN + '/verify'),
            link('Source', 'https://github.com/Kav-K/Bellmark'),
            link('Privacy', ORIGIN + '/privacy'),
          ),
        ],
      )
    }
    uid = planner.enter(actor.id, owner === actor.id)
    function save(draft) {
      let { src, input, edit } = draft
      if (input.when === 'picker')
        return draftResponse(planner, uid, draft, 'Choose the exact date and time on the calendar.')
      try {
        if (edit)
          return confirm(
            planner,
            uid,
            planner.change(uid, { ...input, ...edit, action: 'edit' }),
            'Rescheduled',
          )
        return confirm(planner, uid, planner.create(uid, input, src))
      } catch (e) {
        if (!(e instanceof Problem) || e.status !== 400) throw e
        return draftResponse(planner, uid, draft, e.message)
      }
    }
    if (interaction.type === 2) {
      if (payload.name === 'Remind me' && payload.type === 3) {
        const src = {
          channel: interaction.channel_id,
          guild: interaction.guild_id || '@me',
          message: payload.target_id,
        }
        sourceUrl(src)
        // Discard the resolved source message, author and attachments entirely.
        return scheduleModal(planner.draft(uid, { src, input: {} }))
      }
      if (payload.name === 'setup' || payload.name === 'timezone') {
        let patch = {}
        if (options.timezone) patch.zone = options.timezone
        if (options.followups !== undefined) patch.follow = options.followups
        planner.preferences(uid, patch)
        return setup(planner, uid)
      }
      if (payload.name === 'reminders') return privateList(planner, uid)
      if (payload.name === 'remind') {
        if (options.timezone) planner.preferences(uid, { zone: options.timezone })
        const parsed = options.when
          ? { note: options.thing, when: options.when }
          : parseOneLine(text(options.thing))
        const input = {
          ...parsed,
          rule: options.repeat || 'once',
          important: options.important || false,
          phone: options.phone !== false,
        }
        if (options.escalate !== undefined) input.escalate = options.escalate
        if (!input.when || !input.note) return scheduleModal(planner.draft(uid, { input }), input)
        return save({ input })
      }
      throw new Problem('Choose /remind, /reminders or /setup.')
    }
    let [act, key, rev] = String(payload.custom_id || '').split(':')
    if (interaction.type === 5) {
      const fields = values(payload.components)
      if (act === 'nap') {
        const snoozeAt = fields.when?.trim() || fields.choice
        if (snoozeAt === 'picker')
          return draftResponse(
            planner,
            uid,
            { nap: { id: key, version: +rev }, input: {} },
            'Choose your snooze time.',
          )
        return confirm(
          planner,
          uid,
          planner.change(uid, { id: key, action: 'snooze', version: +rev, when: snoozeAt }),
          'Snoozed',
        )
      }
      check(act === 'form', 'Reopen the reminder.')
      const draft = planner.readDraft(uid, key, true)
      const important = fields.important === true || fields.important === 'true'
      if (!!draft.input.important !== important) delete draft.input.escalate
      Object.assign(draft.input, {
        note: fields.note?.trim() || '',
        when: fields.when?.trim() || fields.choice || '1h',
        rule: fields.repeat || 'once',
        important,
      })
      if (draft.edit && draft.input.escalate === undefined) draft.input.escalate = important
      return save(draft)
    }
    if (act === 'list') return privateList(planner, uid, key)
    if (act === 'setup') return setup(planner, uid)
    if (act === 'pause' || act === 'resume') {
      planner.preferences(uid, { enabled: act === 'resume' })
      return setup(planner, uid)
    }
    if (act === 'test') {
      check(
        planner.hit(uid, 'testdm', 2, HOUR) && planner.hit(uid, 'testday', 4),
        'You’ve already tested your DMs recently. Try again later.',
        429,
      )
      return { type: 5, data: { flags: 64 }, testFor: uid }
    }
    if (act === 'new') return scheduleModal(planner.draft(uid, { input: {} }))
    if (act === 'retry') {
      const draft = planner.readDraft(uid, key)
      if (draft.nap) {
        key = draft.nap.id
        rev = draft.nap.version
        act = 'snooze'
      } else
        return scheduleModal(
          key,
          {
            ...draft.input,
            when: draft.input.when === 'picker' ? '' : draft.input.when,
            jump: !!draft.src,
          },
          !!draft.edit,
        )
    }
    if (act === 'choose') {
      ;[key, rev] = String(payload.values?.[0]).split(':')
      act = 'item'
    }
    const record = planner.read(uid, key, +rev),
      reminder = planner.project(record)
    if (act === 'item')
      return response(
        '**Reminder**\n' +
          line(reminder) +
          '\n' +
          (reminder.rule === 'once' ? '' : 'Done advances one occurrence. ') +
          (reminder.phone
            ? 'Uses your saved phone preferences. Only important reminders can trigger calls.'
            : 'Discord only.'),
        actions(reminder, true),
      )
    if (act === 'confirm')
      return response(
        reminder.rule === 'once'
          ? 'Cancel this reminder?'
          : 'Cancel this reminder and all future occurrences?',
        [
          row(
            btn('Yes, cancel', 'cancel:' + marker(reminder), 4),
            btn('Keep it', 'item:' + marker(reminder)),
          ),
        ],
      )
    if (act === 'done' || act === 'cancel') {
      const next = planner.change(uid, { id: key, version: +rev, action: act })
      if (next) return confirm(planner, uid, next, 'Done · next occurrence')
      return response(
        act === 'done' ? '**Done.** This reminder has been removed.' : 'Reminder cancelled.',
        [row(manageButton())],
      )
    }
    if (act === 'snooze')
      return modal('Snooze this reminder', 'nap:' + marker(reminder), [
        label(
          'For how long?',
          select('choice', durations, '10m'),
          'A delay starts from the due time, or from now if overdue.',
        ),
        custom(),
      ])
    if (act === 'move') {
      const draft = {
        src: planner.details(record).src,
        input: {
          note: reminder.note,
          rule: reminder.rule,
          important: reminder.important,
          phone: reminder.phone,
          escalate: reminder.escalate,
        },
        edit: { id: key, version: +rev },
      }
      return scheduleModal(planner.draft(uid, draft), reminder, true)
    }
    throw new Problem('Open /reminders to get a fresh control.')
  } catch (e) {
    if (interaction.type === 4) return { type: 8, data: { choices: [] } }
    if (!(e instanceof Problem)) planner.inc('interaction_error')
    return response(notice(e), [row(manageButton(), setupButton())])
  }
}

module.exports = { interact }
