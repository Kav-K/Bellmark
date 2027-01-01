'use strict'

// Authorize the actor, reject duplicates, then route commands, button clicks and modal submissions.

const {
  detailCard,
  editModal,
  field,
  commandHelp,
  newButton,
  helpButton,
  line,
  btn,
  confirm,
  custom,
  durations,
  label,
  link,
  manageButton,
  marker,
  modal,
  privateList,
  recentList,
  undoButton,
  response,
  row,
  scheduleModal,
  select,
  setup,
  setupButton,
  values,
} = require('./components')
const { today } = require('../reminders/briefing')
const { chatSettings } = require('./chat')
const { manage } = require('./manage')
const { colors, card, schedule, relative } = require('./embeds')
const { timeFlow } = require('./time-help')
const { sourceUrl } = require('./links')
const { autoComplete, parseOneLine } = require('./phrases')
const { APP, ORIGIN } = require('../shared/constants')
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
      if (planner.access.read(uid)?.suspended) return { type: 8, data: { choices: [] } }
      if (!planner.allow(uid, 'complete')) return { type: 8, data: { choices: [] } }
      return autoComplete(planner, uid, options, payload.options?.find((x) => x.focused)?.name)
    }
    check(planner.allow(uid, 'action'), 'Wait a moment before trying another action.', 429)
    if (interaction.type === 2 && payload.name === 'version') {
      const build = planner.measure?.()
      return response(
        '**Bellmark · public source**\n' +
          (build?.checked
            ? 'Running revision ' + build.commit + '\nArchive SHA-256 ' + build.bundleSHA256
            : 'The running revision could not be verified.') +
          '\nI receive messages you send directly to me. I can’t browse other chats. For a selected message, I keep the link and your own note.',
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
    if (planner.access.read(uid)?.suspended)
      return response(
        '**Bellmark is suspended for this account.**\nReminders and phone delivery are stopped. Open your account for help or removal.',
        [row(link('Account help', ORIGIN + '/app'))],
      )
    if (
      (interaction.type === 2 && payload.name === 'chat') ||
      (interaction.type === 3 && payload.custom_id?.startsWith('chat:'))
    )
      return chatSettings(planner, uid, payload.custom_id)
    if (
      interaction.type === 2 &&
      payload.name === 'manage' &&
      !String(options.request ?? '').trim()
    )
      return privateList(planner, uid)
    if (
      (interaction.type === 2 && payload.name === 'manage') ||
      ([3, 5].includes(interaction.type) && /^mgr/.test(payload.custom_id))
    )
      return manage(planner, uid, payload, interaction.type)
    if (
      (interaction.type === 2 && payload.name === 'phone') ||
      ([3, 5].includes(interaction.type) && /^ph(?:$|:)/.test(payload.custom_id))
    ) {
      check(planner.phoneControls, 'Phone settings are unavailable. Try /phone later.', 503)
      return planner.phoneControls(uid, payload, interaction.type)
    }
    const { submit: save, choose } = timeFlow(planner, uid)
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
        if (options.briefing !== undefined) patch.briefing = options.briefing || null
        if (options.followups !== undefined) patch.follow = options.followups
        planner.preferences(uid, patch)
        return setup(planner, uid)
      }
      if (payload.name === 'today') return today(planner, uid)
      if (payload.name === 'reminders') return privateList(planner, uid)
      if (payload.name === 'remind') {
        if (options.timezone) planner.preferences(uid, { zone: options.timezone })
        // Discord can forward a partial option list. Ask for missing
        // fields in the form, without submitting an incomplete reminder.
        const note = typeof options.thing === 'string' ? options.thing.trim() : ''
        const parsed =
          options.when || !note ? { note, when: options.when } : parseOneLine(text(note))
        const input = {
          ...parsed,
          rule: options.repeat || 'once',
          important: options.important || false,
          phone: options.phone !== false,
        }
        if (options.persistent !== undefined) input.persistent = options.persistent
        if (options.escalate !== undefined) input.escalate = options.escalate
        if (!input.when || !input.note) return scheduleModal(planner.draft(uid, { input }), input)
        return save({ input }, !!options.when)
      }
      throw new Problem('Choose /remind, /reminders or /setup.')
    }
    let [act, key, rev] = String(payload.custom_id || '').split(':')
    if (interaction.type === 5) {
      const fields = values(payload.components)
      if (act === 'start-zone') {
        const draft = planner.readDraft(uid, key, true)
        const member = planner.member(uid)
        check(
          member.installed &&
            !member.zone &&
            draft.prompt === 'start-zone' &&
            draft.session === planner.access.sessionVersion(uid),
          'Your settings changed. Start again.',
        )
        planner.preferences(uid, { zone: text(fields.city, 65) })
        return response('Time zone saved · ' + planner.member(uid).zone, [
          row(newButton(), manageButton()),
        ])
      }
      if (act === 'cadence') {
        check(/^[0-9]{1,4}$/.test(fields.persistent), 'Choose an interval.')
        const item = planner.change(uid, {
          id: key,
          version: +rev,
          action: 'edit',
          persistent: +fields.persistent,
        })
        return detailCard(planner, uid, item, 'Follow-ups updated')
      }
      if (act === 'details') {
        const previous = planner.project(planner.read(uid, key, +rev))
        const choice = (name) => {
          check(typeof fields[name] === 'boolean', 'A setting was missing. Reopen Edit details.')
          return fields[name]
        }
        check(
          typeof fields.repeat === 'string' && typeof fields.note === 'string',
          'Reopen Edit details.',
        )
        const input = {
          id: key,
          version: +rev,
          action: 'edit',
          note: fields.note.trim(),
          rule: fields.repeat,
          important: choice('important'),
          escalate: choice('escalate'),
          phone: choice('phone'),
        }
        if (
          input.note === previous.note &&
          ['rule', 'important', 'escalate', 'phone'].every((k) => previous[k] === input[k])
        )
          return detailCard(planner, uid, previous, 'No changes')
        const updated = planner.change(uid, input)
        return detailCard(planner, uid, updated, 'Saved · time unchanged')
      }
      if (act === 'nap') {
        const snoozeAt = fields.when?.trim() || fields.choice
        return save({ nap: { id: key, version: +rev }, input: { when: snoozeAt } })
      }
      check(act === 'form', 'Reopen the reminder.')
      const draft = planner.readDraft(uid, key, true)
      check(!draft.management && draft.input, 'Reopen the reminder.')
      delete draft.keepBoth
      delete draft.picks
      delete draft.canAsk
      const important = fields.important === true || fields.important === 'true'
      if (!!draft.input.important !== important) delete draft.input.escalate
      Object.assign(draft.input, {
        note: fields.note?.trim() || '',
        when: fields.when?.trim() || fields.choice || (draft.edit ? 'keep' : '1h'),
        rule: fields.repeat || 'once',
        important,
      })
      if (draft.edit && draft.input.escalate === undefined) draft.input.escalate = important
      if (draft.edit && draft.input.when === 'keep') {
        delete draft.input.when
        const updated = planner.change(uid, { ...draft.edit, ...draft.input, action: 'edit' })
        const heading =
          updated.version === draft.edit.version ? 'No changes' : 'Saved · time unchanged'
        return detailCard(planner, uid, updated, heading)
      }
      return save(draft)
    }
    if (['pick', 'assist', 'discard'].includes(act)) return choose(act, key, rev)
    if (act === 'undo' || act === 'undoBatch') {
      const kind = act === 'undo' && planner.closed(uid, key, +rev)?.undoKind
      const restored = planner.undo(
        uid,
        act === 'undo' ? { id: key, version: +rev } : { batch: key },
      )
      if (restored.length === 1) {
        const heading = !kind
          ? 'Edit undone'
          : kind === 'series'
            ? 'Series restored'
            : restored[0].rule === 'once'
              ? 'Reminder restored'
              : 'Occurrence restored'
        return detailCard(planner, uid, restored[0], heading)
      }
      const quiet = restored.some((m) => !m.state.dm)
      return response(
        '**Undid ' +
          restored.length +
          ' edits.**' +
          (quiet ? ' Snooze past reminders for another alert.' : ''),
        [row(manageButton())],
      )
    }
    if (act === 'recent') return recentList(planner, uid, key)
    if (act === 'today') return today(planner, uid, key)
    if (act === 'list') return privateList(planner, uid, key)
    if (act === 'setup') return setup(planner, uid)
    if (act === 'pause' || act === 'resume') {
      planner.preferences(uid, { enabled: act === 'resume' })
      return setup(planner, uid)
    }
    if (act === 'test') {
      check(
        planner.allow(uid, 'testdm') && planner.allow(uid, 'testday'),
        'You’ve already tested your DMs recently. Try again later.',
        429,
      )
      return { type: 5, data: { flags: 64 }, testFor: uid }
    }
    if (act === 'command-help') return commandHelp(true)
    if (act === 'new') {
      const member = planner.member(uid)
      check(member.installed, 'Add Bellmark to your Discord account first.')
      if (!member.zone) {
        const key = planner.draft(uid, {
          prompt: 'start-zone',
          session: planner.access.sessionVersion(uid),
        })
        return modal('Set your time zone', 'start-zone:' + key, [
          label(
            'City or time zone',
            field('city', 'Toronto or Europe/London', 65, true),
            'Used for your reminders and daily briefing.',
          ),
        ])
      }
      return scheduleModal(planner.draft(uid, { input: {} }))
    }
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
    if (act === 'persist') {
      const { cadence } = require('../reminders/persistence')
      return modal('Repeat until done', 'cadence:' + marker(reminder), [
        label(
          'Follow-up DMs',
          select(
            'persistent',
            [...cadence].map(([n, s]) => [String(n), s]),
            String(reminder.persistent || 0),
          ),
          'Replaces standard follow-ups. Stops at Done, the next occurrence or expiry. No extra calls or texts.',
        ),
      ])
    }
    if (act === 'item') return detailCard(planner, uid, reminder)
    if (act === 'edit') {
      if (reminder.due <= planner.clock())
        return detailCard(planner, uid, reminder, 'Reschedule this past reminder before editing')
      return editModal(reminder)
    }
    if (act === 'confirm')
      return response(
        reminder.rule === 'once'
          ? 'Cancel this reminder?\n' + line(reminder)
          : 'Cancel this reminder and all future occurrences?\n' + line(reminder),
        [
          row(
            btn('Yes, cancel', 'cancel:' + marker(reminder), 4),
            btn('Keep it', 'item:' + marker(reminder)),
          ),
        ],
        schedule(
          reminder,
          reminder.rule === 'once' ? 'Cancel this reminder?' : 'Cancel the entire series?',
          {
            tone: colors.cancel,
            notices: reminder.rule === 'once' ? [] : ['This stops all future occurrences.'],
          },
        ),
      )
    if (act === 'done' || act === 'cancel' || act === 'skip') {
      const next = planner.change(uid, { id: key, version: +rev, action: act })
      if (next)
        return confirm(
          planner,
          uid,
          next,
          (act === 'skip' ? 'Skipped' : 'Done') + ' · next occurrence',
        )
      const receipt = planner.closed(uid, key, +rev + 1)
      const message =
        act === 'done'
          ? '**Done.**'
          : reminder.rule === 'once'
            ? 'Reminder cancelled.'
            : 'Series cancelled.'
      return response(
        message,
        [row(undoButton(receipt), manageButton())],
        card(
          message.replace(/[*\.]/g, ''),
          act === 'done' ? colors.restored : colors.cancel,
          receipt && 'Undo expires ' + relative(receipt.undoUntil),
        ),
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
          persistent: reminder.persistent || 0,
        },
        edit: { id: key, version: +rev },
      }
      return scheduleModal(planner.draft(uid, draft), reminder, true)
    }
    return response('This control has changed. Choose a fresh one below.', [
      row(newButton(), manageButton(), helpButton()),
    ])
  } catch (e) {
    if (interaction.type === 4) return { type: 8, data: { choices: [] } }
    if (!(e instanceof Problem)) planner.inc('interaction_error')
    return response(notice(e), [row(manageButton(), setupButton())])
  }
}

module.exports = { interact }
