'use strict'
const { discordOnly, stripChannel } = require('./phone-defaults')

// Ordinary instructions use the same schedule, deduplication and Undo logic
// as the private controls. No language model decides what gets committed here.
const { id, hash } = require('../shared/crypto')
const { check, text } = require('../shared/validation')
const { MIN } = require('../shared/constants')
const { delayMinutes, zone } = require('../reminders/time')
const { timeFlow } = require('./time-help')
const {
  btn,
  row,
  plain,
  clip,
  response,
  newButton,
  manageButton,
  helpButton,
  privateList,
  recentList,
  detailCard,
  undoButton,
} = require('./components')
const { colors, card, relative } = require('./embeds')
const {
  cancelScope,
  selectReminders,
  labels,
  requestText,
  createRequest,
  targetRequest,
  cleanTarget,
} = require('./direct-language')
const changed = 'Your list or settings changed. Check My reminders and try again.'

// Capture BEFORE Discord resolves the recipient or another turn in this
// person's queue finishes. Never let a queued cancellation sweep up a later edit.
function revision(p, uid) {
  const member = p.member(uid)
  const rows = p.all(
    'SELECT id,version FROM reminders WHERE uid=? AND erase>? ORDER BY id',
    uid,
    p.clock(),
  )
  return hash(
    JSON.stringify([
      p.access.sessionVersion(uid),
      member.zone,
      member.chat,
      member.installed,
      member.enabled,
      member.follow,
      member.callDelay,
      rows.map((r) => [r.id, r.version]),
    ]),
  )
}

function scopedList(p, uid, scope, page = 0) {
  check(Object.hasOwn(labels, scope), 'Choose My reminders.')
  const zone = p.member(uid).zone
  if (!zone && ['today', 'tomorrow'].includes(scope))
    return response('Choose your time zone first.', [row(newButton(), manageButton())])
  if (scope === 'all') return privateList(p, uid, page)
  const items = selectReminders(p.list(uid), scope, zone, p.clock())
  if (scope === 'next' && items.length === 1) return detailCard(p, uid, items[0], 'Up next')
  if (!items.length)
    return response(
      'Nothing here.',
      [row(newButton(), manageButton())],
      card(labels[scope], colors.schedule, 'Nothing here.'),
    )
  return privateList(p, uid, page, { items, scope, title: labels[scope] })
}

function undoReceipt(p, uid, target) {
  const prior = target.batch ? null : p.closed(uid, target.id, target.version)
  const restored = p.undo(uid, target)
  if (restored.length === 1) {
    const heading = !prior
      ? 'Edit undone'
      : prior.undoKind === 'series'
        ? 'Series restored'
        : restored[0].rule === 'once'
          ? 'Reminder restored'
          : 'Occurrence restored'
    return detailCard(p, uid, restored[0], heading)
  }
  const quiet = restored.some((m) => !m.state.dm)
  return response(
    '**Undid ' +
      restored.length +
      ' edits.**' +
      (quiet ? ' Snooze past reminders for another alert.' : ''),
    [row(manageButton())],
    card(
      'Restored ' + restored.length + ' reminders',
      colors.restored,
      quiet ? 'Snooze past reminders for another alert.' : 'Your previous schedules are back.',
    ),
  )
}

function help() {
  const content =
    '“Remind me to water the basil in 20 minutes”\n“Move it to Friday at noon”\n“What’s due today?”'
  return response(
    content,
    [row(newButton(), manageButton(), helpButton()), row(btn('AI options', 'chat:menu'))],
    card('What would you like to do?', colors.calendar, content),
  )
}

// Only versioned references live here. A missing time or zone is a normal
// encrypted, account-bound draft. Never keep raw DM text in this map.
const sessions = new WeakMap()
function directActions(p) {
  if (sessions.has(p)) return sessions.get(p)
  const pointers = new Map()
  function forget(uid) {
    const current = pointers.get(uid)
    if (!current) return
    clearTimeout(current.timer)
    pointers.delete(uid)
    if (current.key) p.run('DELETE FROM drafts WHERE uid=? AND id=?', uid, current.key)
  }
  function keep(uid, info) {
    const now = p.clock()
    if (pointers.size >= 2048) {
      for (const [owner, s] of pointers) if (s.until <= now) pointers.delete(owner)
      if (pointers.size >= 2048) pointers.delete(pointers.keys().next().value)
    }
    clearTimeout(pointers.get(uid)?.timer)
    const timer = setTimeout(() => pointers.delete(uid), 5 * MIN)
    timer.unref()
    pointers.set(uid, {
      ...info,
      timer,
      until: now + 5 * MIN,
      session: p.access.sessionVersion(uid),
      revision: revision(p, uid),
    })
  }
  function previous(uid) {
    const last = pointers.get(uid)
    if (
      last &&
      last.until > p.clock() &&
      last.session === p.access.sessionVersion(uid) &&
      (!last.key ||
        p.one('SELECT 1 FROM drafts WHERE uid=? AND id=? AND expires>?', uid, last.key, p.clock()))
    )
      return last
    forget(uid)
  }
  function rememberMenu(uid, result, scope) {
    forget(uid)
    if (scope === 'next') {
      const next = p.list(uid).find((m) => m.due > p.clock())
      if (next) keep(uid, { focus: [next.id] })
      return
    }
    const options =
      result.data.components?.flatMap((r) => r.components).find((c) => c.custom_id === 'choose')
        ?.options || []
    // Paginated controls may have been advanced on another client.
    if (
      options.length &&
      !result.data.components.some((r) => r.components.some((b) => b.label === 'Next'))
    )
      keep(uid, { focus: options.map((o) => o.value.split(':')[0]) })
  }
  function close(uid, targets, action, scope) {
    if (!targets.length)
      return response(
        'Nothing to cancel.',
        [row(newButton(), manageButton())],
        card('All clear', colors.schedule, 'No pending reminders matched.'),
      )
    const occurrenceOnly = ['today', 'tomorrow', 'overdue'].includes(scope)
    const group = targets.length > 1 ? { id: id(), count: targets.length } : null
    const { saved, receipts } = p.tx(() => {
      check(
        p.one('SELECT count(*) n FROM reminders WHERE uid=?', uid).n <= p.policy().limits.active,
        'Review your active reminders first.',
      )
      const saved = targets.map(({ id, version, rule, due }) => {
        // A day-specific request is about one occurrence, not the whole series.
        const kind =
          occurrenceOnly && rule !== 'once' ? (due > p.clock() ? 'skip' : 'done') : action
        return p.change(uid, { action: kind, id, version }, group)
      })
      const receipts = targets.map((m, i) => saved[i] ?? p.closed(uid, m.id, m.version + 1))
      // A mass action must be reversible as a whole. A nearly expired
      // reminder must never turn it into a partial or unrecoverable write.
      if (group)
        check(
          receipts.every((r) => r?.undoUntil > p.clock() + 15000),
          'Use My reminders to review expiring items first.',
        )
      return { saved, receipts }
    })
    const first = receipts[0],
      target = group
        ? { batch: group.id }
        : first?.undoUntil
          ? { id: first.id, version: first.version }
          : null
    if (target) keep(uid, { undo: target })
    if (!group && saved[0])
      return detailCard(
        p,
        uid,
        saved[0],
        action === 'skip' || occurrenceOnly
          ? 'Skipped · Next occurrence'
          : 'Done · Next occurrence',
      )
    const series = targets.filter((m) => m.rule !== 'once').length
    const title = group
      ? 'Cancelled ' + targets.length + ' reminders'
      : action === 'done'
        ? 'Done'
        : series
          ? 'Series cancelled'
          : 'Reminder cancelled'
    const deadline = target && Math.min(...receipts.map((r) => r.undoUntil))
    const lines = [
      !group && clip(plain(targets[0].note), 200),
      group &&
        series > 0 &&
        (occurrenceOnly
          ? 'Only these occurrences were removed. Repeats continue.'
          : 'Includes ' + series + ' recurring series.'),
      deadline && 'Undo expires ' + relative(deadline),
    ].filter(Boolean)
    const undo = group ? btn('Undo all', 'undoBatch:' + group.id, 1) : undoButton(first)
    p.inc('dm_direct_change')
    return response(
      [title, ...lines].join('\n'),
      [row(undo, manageButton())],
      card(title, action === 'cancel' ? colors.cancel : colors.schedule, lines.join('\n')),
    )
  }

  function save(uid, draft) {
    const { input, nap, edit } = draft
    const { zone } = p.member(uid)
    const mode =
      nap || edit
        ? null
        : !input.note
          ? 'note'
          : !input.when
            ? 'time'
            : !zone && delayMinutes(input.when) === null
              ? 'zone'
              : null
    if (mode) {
      const key = p.draft(uid, draft, 5 * MIN)
      keep(uid, { key, mode })
      const [question, hint] = {
        time: ['When should I remind you?', 'Reply with a time like “tomorrow at noon”.'],
        note: ['What should I remind you about?', 'Reply with the task, like “return the books”.'],
        zone: [
          'Which time zone?',
          'Reply with your city or time zone, like “Toronto” or “Europe/Paris”. I’ll save it for your reminders.',
        ],
      }[mode]
      const showing = mode === 'note' ? input.when : input.note
      return response(
        question + ' ' + hint,
        [
          row(
            mode === 'time' && btn('Choose time', 'retry:' + key),
            btn('Discard', 'discard:' + key),
          ),
        ],
        card(
          question,
          colors.calendar,
          clip(plain(showing), 220) + '\n' + hint,
          'Reply within 5 minutes',
        ),
      )
    }
    let m
    const result = timeFlow(p, uid, (item) => {
      m = item
    }).submit(draft, false)
    if (m) {
      keep(uid, {
        focus: [m.id],
        ...(!nap && !edit && { created: { id: m.id, version: m.version } }),
        ...(m.undoUntil && { undo: { id: m.id, version: m.version } }),
      })
      p.inc('dm_direct_save')
    }
    return result
  }

  function candidates(uid, target, last) {
    const items = p.list(uid),
      name = cleanTarget(target)
    const ordinal = /^(?:the )?(first|second|third|fourth|[1-4])(?: one| reminder)?$/.exec(name)
    const pronoun = /^(?:it|this|that|that one|this one|the reminder|my reminder)$/.test(name)
    if (pronoun || ordinal) {
      if (!last?.focus) return {}
      check(last.revision === revision(p, uid), changed)
      const n = ordinal
        ? ['first', 'second', 'third', 'fourth'].indexOf(ordinal[1]) + 1 || Number(ordinal[1])
        : 1
      if (pronoun && last.focus.length !== 1) return {}
      return { exact: items.find((i) => i.id === last.focus[n - 1]) }
    }
    const exact = items.filter((i) => [name, target.toLowerCase()].includes(i.note.toLowerCase()))
    if (exact.length === 1) return { exact: exact[0] }
    const choices =
      exact.length || name.length < 3
        ? exact
        : items.filter((i) => i.note.toLowerCase().includes(name))
    return { choices }
  }
  function perform(uid, action, target) {
    if (!action.when) return close(uid, [target], action.action)
    const key = { id: target.id, version: target.version }
    const draft = action.action === 'snooze' ? { nap: key } : { edit: key }
    return save(uid, {
      ...draft,
      input: { when: text(action.when, 100), ...(draft.edit && { rule: target.rule }) },
    })
  }
  function askWhich(uid, action, items) {
    if (items.length > 4)
      return response(
        'Several reminders match. Choose one in My reminders or send its full name.',
        [row(manageButton())],
      )
    const verb = {
      done: 'Complete',
      cancel: 'Cancel',
      skip: 'Skip',
      edit: 'Move',
      snooze: 'Snooze',
    }[action.action]
    const key = p.draft(
      uid,
      {
        prompt: 'direct-match',
        revision: revision(p, uid),
        operation: { action: action.action, when: action.when },
        ids: items.map((m) => m.id),
      },
      5 * MIN,
    )
    keep(uid, { key, mode: 'target' })
    const choices = items.map(
      (m, i) =>
        i +
        1 +
        '. ' +
        clip(plain(m.note), 145) +
        ' · <t:' +
        Math.floor(m.due / 1000) +
        ':f>' +
        (m.rule === 'once' ? '' : ' · recurring'),
    )
    const copy = choices.join('\n')
    return response(
      verb + ' which reminder?\n' + copy,
      [
        row(
          ...items.map((m, i) =>
            btn(
              verb + ' ' + (i + 1),
              'direct-pick:' + key + ':' + i,
              action.action === 'cancel' ? 4 : 2,
            ),
          ),
          btn('Dismiss', 'discard:' + key),
        ),
      ],
      card(
        verb + ' which reminder?',
        colors.calendar,
        copy,
        'Choose a button or reply with a number.',
      ),
    )
  }
  function pick(uid, key, choice) {
    return p.tx(() => {
      const d = p.readDraft(uid, key)
      check(d.prompt === 'direct-match' && d.revision === revision(p, uid), changed)
      check(/^[0-3]$/.test(String(choice)) && d.ids[choice], 'Choose a listed reminder.')
      const target = p.project(p.read(uid, d.ids[choice]))
      p.readDraft(uid, key, true)
      if (pointers.get(uid)?.key === key) forget(uid)
      return perform(uid, d.operation, target)
    })
  }
  function run(uid, message, seen, at, defaults = {}) {
    const request = requestText(message)
    const scope = cancelScope(request)
    const member = p.member(uid)
    const last = previous(uid)
    const undo =
      /^(?:undo(?: (?:that|all|last change|cancellation))?|restore (?:them|those|all))$/i.test(
        request,
      )
    // A user's previously opted-in AI conversation still handles freeform
    // follow-ups. Explicit cancel-all and undo never depend on a model.
    if (member.chat && !scope && !(undo && last?.undo)) return null
    const checkState = () => {
      check(seen === revision(p, uid), changed)
      check(
        Number.isFinite(at) && Math.abs(p.clock() - at) < 2 * MIN,
        'That message arrived late. Please send your request again.',
      )
    }
    if (undo) {
      if (last?.created && /^undo(?: that)?$/i.test(request)) {
        checkState()
        const item = p.project(p.read(uid, last.created.id, last.created.version))
        forget(uid)
        return close(uid, [item], 'cancel')
      }
      if (!last?.undo) return recentList(p, uid, 0)
      checkState()
      const result = undoReceipt(p, uid, last.undo)
      forget(uid)
      return result
    }
    if (scope) {
      checkState()
      if (last?.mode === 'note')
        return response(
          'Is that the task or a new command? Send “discard” to leave this draft before cancelling reminders.',
          [row(btn('Discard', 'discard:' + last.key), manageButton())],
        )
      check(
        member.zone || !['today', 'tomorrow'].includes(scope),
        'Set a time zone first with /setup.',
      )
      const targets = selectReminders(p.list(uid), scope, member.zone, p.clock())
      if (!targets.length) return close(uid, [], 'cancel')
      if (member.chat) p.chat.begin(uid, true)
      forget(uid)
      return close(uid, targets, 'cancel', scope)
    }
    if (/^(?:cancel|nevermind|never mind|discard)$/i.test(request)) {
      forget(uid)
      return response(last?.key ? 'Draft discarded.' : 'No changes made.', [row(manageButton())])
    }

    const create = createRequest(stripChannel(request))
    if (create) {
      checkState()
      const note = create.note ? text(create.note, 240) : undefined
      forget(uid)
      return save(uid, {
        input: { ...create, note, phone: !!(defaults.sms && member.enabled), rule: 'once' },
      })
    }
    // When we have just asked for the task, a reply like “cancel gym”
    // supplies the new note. Never use it to remove a different reminder.
    if (last?.key && last.mode !== 'target') {
      checkState()
      check(last.revision === seen, changed)
      const draft = p.readDraft(uid, last.key)
      if (!draft.edit && !draft.nap && discordOnly(message)) draft.input.phone = false
      if (last.mode === 'note') {
        draft.input.note = text(message, 240)
      } else if (last.mode === 'zone') {
        const city = request.replace(/^(?:my time ?zone is |i(?:'|’)m in |i am in )/i, '')
        const z = zone(city)
        check(!member.zone, changed)
        p.preferences(uid, { zone: z })
      } else {
        draft.input.when = text(stripChannel(request), 100)
      }
      forget(uid)
      return save(uid, draft)
    }

    const action = targetRequest(request)
    if (action) {
      checkState()
      if (/\b(except|unless|apart from|excluding|but|only if|instead of)\b/i.test(action.target))
        return null
      const { exact, choices } = candidates(uid, action.target, last)
      if (!exact && !choices?.length) return null
      forget(uid)
      return exact ? perform(uid, action, exact) : askWhich(uid, action, choices)
    }
    if (last?.mode === 'target') {
      const choice = /^(?:the )?(first|second|third|fourth|[1-4])(?: one)?$/i.exec(request)
      if (!choice) return null
      checkState()
      const i = ['first', 'second', 'third', 'fourth'].indexOf(choice[1].toLowerCase())
      return pick(uid, last.key, i === -1 ? Number(choice[1]) - 1 : i)
    }
    return null
  }
  const service = { run, rememberMenu, forget, pick, awaiting: (uid) => !!previous(uid)?.key }
  sessions.set(p, service)
  return service
}
module.exports = { directActions, revision, undoReceipt, scopedList, help }
