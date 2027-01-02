'use strict'
const { phoneDefaults } = require('./phone-defaults')
// A model never receives a usable identifier or a mutation API. Translate
// display indices against a versioned list, then recheck it when applying.
const { check, text, dict, notice } = require('../shared/validation')
const { hash, id } = require('../shared/crypto')
const { DAY } = require('../shared/constants')
const { allowances } = require('../assistant/policy')
const { available } = require('../assistant/access')
const { verbs } = require('../assistant/management')
const { guards } = require('../reminders/limits')
const { advancedIntent } = require('../reminders/patterns')
const { confirmedSeries } = require('../assistant/recurring')
const { DT, options } = require('../reminders/time')
const { preview, stamp } = require('../reminders/interpretation')
const { matching } = require('../reminders/duplicates')
const { timing, reviewLine } = require('./review')
const { card, colors, schedule, relative } = require('./embeds')
const {
  row,
  btn,
  response,
  plain,
  clip,
  modal,
  label,
  values,
  manageButton,
  undoButton,
  marker,
} = require('./components')

function snapshot(p, uid) {
  const zone = p.member(uid).zone,
    items = p.list(uid)
  const revision = hash(
    JSON.stringify([zone, p.access.sessionVersion(uid), items.map((m) => [m.id, m.version])]),
  )
  return { zone, items, revision }
}
function checked(p, uid, d) {
  if (d.chat) check(p.chat.valid(uid, d.chat), 'Chat changed. Send a new message.', 409)
  const state = snapshot(p, uid)
  check(state.revision === d.revision, 'Your list or time zone changed. Try /manage again.', 409)
  return state
}
function requestFor(state, turns, now) {
  const { items, zone } = state
  return {
    clock: DT(now, zone).setLocale('en-US').toFormat('ccc yyyy-MM-dd HH:mm:ss'),
    turns,
    rows: items.map((m) => ({
      note: m.note,
      due: stamp(DT(m.due, zone)),
      repeat: m.rule,
      important: m.important,
    })),
  }
}
// A full batch can be intentional, particularly after the user narrows
// a larger request. Never infer consent to a partial result from a date.
function needsScope(plan, state, request = '') {
  if (plan.actions?.length !== 10 || state.items.length <= 10 || plan.actions[0].action === 'show')
    return false
  const range = /^(?:the )?(?:items? )?(\d{1,3})\s*(?:-|–|to|through)\s*(\d{1,3})[.!]?$/i.exec(
    request,
  )
  const explicitTen =
    /\b(?:first|next|last|only|these|those|earliest|latest) (?:10|ten)\b(?!\s*(?:am|pm|min|hour|day|week|month|year|:))/i.test(
      request,
    )
  return !(explicitTen || (range && +range[2] - +range[1] === 9))
}
function prepare(plan, state, now, request, defaults = {}) {
  const { zone, items } = state
  const seen = new Set(),
    entries = []
  check(
    Array.isArray(plan.actions) &&
      plan.actions.length > 0 &&
      plan.actions.length <= 10 &&
      !plan.question,
  )
  const showing = plan.actions[0].action === 'show'
  // The provider can stop at the schema bound even when more items match.
  // Never offer a potentially truncated mutation as a complete batch.
  check(!needsScope(plan, state, request), 'Choose a smaller group so no reminders get missed.')
  for (const a of plan.actions) {
    dict(a, ['action', 'row', 'note', 'at', 'repeat', 'priority'])
    const isNew = a.action === 'create'
    check(verbs.includes(a.action) && showing === (a.action === 'show') && Number.isInteger(a.row))
    const item = items[a.row - 1]
    check(
      isNew ? a.row === 0 : !!item && !seen.has(a.row),
      'I couldn’t match that request safely. Try naming the reminders.',
    )
    seen.add(a.row)
    check(
      ['keep', 'normal', 'important'].includes(a.priority) &&
        (a.repeat === 'keep' || a.repeat === 'custom' || Object.hasOwn(options, a.repeat)),
    )
    const note = text(a.note, 240, true)
    // A date in a simple weekly/monthly slot loses weekdays, bounds or
    // completion semantics. Do not suggest a silently simplified schedule.
    if (
      plan.actions.length === 1 &&
      (isNew || a.action === 'edit') &&
      a.repeat !== 'custom' &&
      advancedIntent(request || '') &&
      /\b(until|through|ending|except|excluding|holidays?|between|after completion|mark.*done|first|third|fourth|fifth|last|mwf|starting|\d+ (?:days?|months?|minutes?|hours?))\b|(?:days?|mon|tue|wed|thu|fri|sat|sun)[ ,/]+(?:and |plus |& )?(?:mon|tue|wed|thu|fri|sat|sun)/i.test(
        request,
      )
    ) {
      check(false, 'Please give the exact days and time for that repeat.')
    }
    if (a.repeat === 'custom') {
      check(['create', 'edit'].includes(a.action))
      const series = confirmedSeries(request, a.at, zone, now)
      check(series, 'Please give the exact days and time for that repeat.')
      a.repeat = series.rule
      a.at = stamp(DT(series.due, zone))
    }
    check(typeof a.at === 'string' && (!a.at || /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?$/.test(a.at)))
    if (item && !showing) {
      check(
        !items.some((m) => m.id !== item.id && m.note === item.note && m.due === item.due),
        'Two reminders have the same name and time. Choose one in /reminders.',
      )
    }
    const rule = a.repeat === 'keep' ? item?.rule || 'once' : a.repeat
    const action = a.action,
      important = a.priority === 'keep' ? item?.important || false : a.priority === 'important'
    const input = isNew ? {} : { action, id: item.id, version: item.version }
    let due = item?.due
    if (['cancel', 'done', 'show'].includes(action)) {
      check(!note && !a.at && a.repeat === 'keep' && a.priority === 'keep')
    } else {
      if (isNew) check(note && a.at, 'Please specify a reminder and its time.')
      if (action === 'snooze') check(a.at && !note && a.repeat === 'keep' && a.priority === 'keep')
      const time = a.at
        ? preview(
            a.at,
            zone,
            action === 'snooze' ? 'once' : rule,
            now,
            action === 'snooze' ? item.due : null,
          )
        : null
      if (time) {
        check(
          !time.ambiguous && !time.alternatives?.length,
          'That hour repeats. Pick the exact occurrence in /reminders.',
        )
        input.when = time.exact
      }
      due = time?.due ?? item.due
      check(due >= now + 15000, 'That time has passed or is too close. Try a later time.')
      if (action !== 'snooze') {
        if (note && note !== item?.note) input.note = note
        if (item && due === item.due) delete input.when
        if (isNew) {
          input.phone = !!(defaults.sms || (important && defaults.calls))
          input.escalate = important
        }
        input.important = important
        input.rule = rule
        if (item && important !== item.important) input.escalate = important
        // Skip unchanged rows instead of aborting an otherwise valid batch.
        if (
          item &&
          !input.when &&
          !input.note &&
          rule === item.rule &&
          important === item.important
        )
          continue
      }
    }
    entries.push({ isNew, input, action, item, due, note, rule, important })
  }
  check(entries.length > 0, 'Already up to date.')
  const dates = timing(zone, now)
  const changes = [],
    lines = [],
    labels = []
  // Compare with the proposed final list, so exchanging two times doesn't
  // mistake the old occurrence for a duplicate.
  const replaced = new Set(entries.map((e) => e.item?.id))
  const remaining = items.filter((m) => !replaced.has(m.id))
  for (const entry of entries) {
    const { item, action, due, note, input, isNew } = entry
    let duplicate = false
    if (['create', 'edit', 'snooze'].includes(action)) {
      const target = {
        note: note || item.note,
        due,
        jump: item?.jump,
        id: item?.id || 'new-' + lines.length,
      }
      duplicate = !!matching(remaining, target, item?.id)
      remaining.push(target)
    }
    const { field, label } = reviewLine({ ...entry, duplicate }, dates, entries.length > 1)
    changes.push({ isNew, input, duplicate })
    lines.push(field)
    labels.push(label)
  }
  check(JSON.stringify(lines).length < 5400, 'Split this into smaller groups so every change fits.')
  const hasCancel = changes.some((c) => c.input.action === 'cancel')
  const hasDuplicate = changes.some((c) => c.duplicate)
  const primary = hasDuplicate
    ? hasCancel
      ? 'Apply and keep duplicates'
      : 'Apply and keep both'
    : changes.length > 1
      ? 'Apply ' + changes.length + ' changes'
      : labels[0]
  return { showing, changes, lines, primary, hasCancel }
}
function focusOn(items) {
  return items.filter(Boolean).map(({ id, version }) => ({ id, version }))
}
// Resolve "that one" against the CURRENT snapshot before sharing row numbers.
// Internal reminder IDs and prior versions are never given to the model.
function conversation(p, uid, message) {
  const current = snapshot(p, uid)
  const { epoch, context } = p.chat.begin(uid)
  const turns = [...(context.turns || []), text(message, 500)]
  const focus = context.focus || []
  p.chat.remember(uid, epoch, context)
  const key = p.draft(uid, {
    management: true,
    step: 'start',
    revision: current.revision,
    turns,
    chat: epoch,
    focus,
  })
  const request = manage(p, uid, { custom_id: 'mgrrun:' + key }, 3)
  return { epoch, finish: request.finish }
}
function manage(p, uid, payload, kind) {
  const [act, key] = String(payload.custom_id || '').split(':')
  const save = (data) => p.draft(uid, { management: true, ...data })
  const cancel = (k) => btn('Discard', 'mgrcancel:' + k)
  if (kind === 2) {
    check(
      available(p, uid) && p.timeClient.manage,
      'Set a time zone with /setup first. If AI is paused, use /reminders.',
    )
    const question = text(payload.options?.find((o) => o.name === 'request')?.value, 500)
    const state = snapshot(p, uid)
    const k = save({ step: 'start', revision: state.revision, turns: [question] })
    const count = state.items.length
    const shared = count
      ? ', replies, local time and ' +
        count +
        ' active reminder' +
        (count === 1 ? '' : 's') +
        ' (notes, times, repeats, priority)'
      : ', replies and local time'
    const consent = 'Share your request' + shared + ' with OpenAI? No chat history.'
    return response(
      consent,
      [row(btn('Continue with AI', 'mgrrun:' + k, 1), cancel(k))],
      card('Manage with AI', colors.review, consent),
    )
  }
  const d = p.readDraft(uid, key)
  check(d.management, 'Open /manage again.')
  if (act === 'mgrcancel') {
    p.readDraft(uid, key, true)
    if (d.chat && p.chat.valid(uid, d.chat)) p.chat.begin(uid, true)
    return response('Discarded.')
  }
  const state = checked(p, uid, d)
  if (act === 'mgrapply') {
    check(kind === 3 && d.step === 'review')
    const group = d.changes.length > 1 ? { id: id(), count: d.changes.length } : null
    const saved = p.tx(() => {
      checked(p, uid, d)
      p.readDraft(uid, key, true)
      const result = d.changes.map((c) =>
        c.isNew ? p.create(uid, c.input) : p.change(uid, c.input, group),
      )
      if (d.chat)
        p.chat.remember(uid, d.chat, {
          turns: [...d.turns, 'Saved those changes. The current affected rows are in focus.'],
          focus: focusOn(result),
        })
      return result
    })
    const [item] = saved
    // Removed reminders have a receipt but no live item. Offer group Undo only
    // when every change, including a deletion, can be restored together.
    const handles = saved.map((m, i) => {
      const { id, version } = d.changes[i].input
      return m ?? p.closed(uid, id, version + 1)
    })
    const receipt =
      saved.length > 1
        ? '**Saved ' + saved.length + ' changes**'
        : item
          ? (d.changes[0].input.action === 'done' ? '**Done** · Next ' : '**Saved** · ') +
            timing(state.zone, p.clock()).at(item.due) +
            '\n' +
            plain(item.note)
          : handles[0]?.undoKind === 'series'
            ? 'Series cancelled.'
            : d.changes[0].input.action === 'cancel'
              ? 'Reminder cancelled.'
              : 'Done.'
    const newReminder = saved.length === 1 && d.changes[0].isNew
    const undo = group
      ? handles.every((m, i) => m?.undoUntil && m.version > d.changes[i].input.version) &&
        btn(
          'Undo ' + saved.length + (handles.some((m) => m.undoKind) ? ' changes' : ' edits'),
          'undoBatch:' + group.id,
        )
      : undoButton(handles[0])
    const deadline = undo && Math.min(...handles.map((m) => m.undoUntil))
    const result =
      !group && item
        ? schedule(
            item,
            d.changes[0].input.action === 'done' ? 'Done  ·  Next occurrence' : '✓  Saved',
            {
              zone: state.zone,
              footer: newReminder
                ? item.phone
                  ? 'Saved phone alerts'
                  : 'Discord only'
                : undefined,
            },
          )
        : card(
            receipt.replace(/[*\.]/g, ''),
            colors.restored,
            deadline && 'Undo expires ' + relative(deadline),
          )
    return response(
      receipt,
      [row(undo, newReminder && btn('Edit details', 'edit:' + marker(item)), manageButton())],
      result,
    )
  }
  if (act === 'mgrreply') {
    check(kind === 3 && d.step === 'ask')
    return modal('Clarify your request', 'mgranswer:' + key, [
      label(
        'Your answer',
        { type: 4, style: 2, custom_id: 'answer', max_length: 500, required: true },
        clip(d.turns.at(-1), 100),
      ),
    ])
  }
  check(
    (kind === 3 && act === 'mgrrun' && d.step === 'start') ||
      (kind === 5 && act === 'mgranswer' && d.step === 'ask'),
  )
  const turns = [...d.turns]
  if (kind === 5) turns.push(text(values(payload.components).answer, 500))
  p.readDraft(uid, key, true)
  return {
    type: 5,
    data: { flags: 64 },
    finish: async () => {
      try {
        const current = checked(p, uid, d)
        check(
          available(p, uid) && p.timeClient.manage,
          'AI management is paused. Use /reminders instead.',
        )
        const limits = allowances(p.policy().limits)
        const session = requestFor(current, turns, p.clock())
        if (d.chat) {
          session.focus = (d.focus || []).map(
            (f) => current.items.findIndex((x) => x.id === f.id && x.version === f.version) + 1,
          )
          // Never shift “second” to a different task after the first is gone.
          if (session.focus.includes(0)) {
            p.chat.remember(uid, d.chat, {})
            return response('That list changed. Type “list” again or use the reminder name.', [
              row(manageButton()),
            ])
          }
        }
        check(
          p.hit(uid, 'time-burst', ...guards['time-burst']) &&
            p.hit(uid, 'time-suggest', limits.ai, DAY),
          'AI limit reached. Use /reminders.',
          429,
        )
        const r = await p.timeClient.manage({ limits, session }).catch(() => null)
        checked(p, uid, d)
        check(r?.plan, 'I couldn’t match that. Try /reminders.')
        const tooMany = needsScope(r.plan, current, turns.at(-1))
        if (r.plan.question || tooMany) {
          check(d.chat || turns.length < 7, 'Please restart with the exact reminder name and time.')
          const q = tooMany
            ? 'Which smaller group should I change first?'
            : text(r.plan.question, 500)
          const nextTurns = [...turns, q].slice(-6)
          const k = save({
            step: 'ask',
            revision: d.revision,
            turns: nextTurns,
            ...(d.chat && { chat: d.chat, focus: d.focus }),
          })
          if (d.chat) p.chat.remember(uid, d.chat, { turns: nextTurns, focus: d.focus }, k)
          return response(
            plain(q),
            [row(btn('Answer', 'mgrreply:' + k, 1), cancel(k))],
            card(
              'One detail',
              colors.review,
              plain(q),
              d.chat ? 'Reply here or tap Answer' : undefined,
            ),
          )
        }
        let defaults = {}
        if (r.plan.actions?.some((a) => a.action === 'create')) {
          defaults = await phoneDefaults(p, uid, turns.join(' '))
          checked(p, uid, d)
          if (!p.member(uid).enabled) defaults = {}
        }
        const { changes, lines, showing, primary, hasCancel } = prepare(
          r.plan,
          current,
          p.clock(),
          turns.at(-1),
          defaults,
        )
        const k = showing
          ? null
          : save({
              step: 'review',
              revision: d.revision,
              changes,
              ...(d.chat && { chat: d.chat, turns }),
            })
        if (d.chat) {
          const focus = focusOn(r.plan.actions.map((a) => current.items[a.row - 1]))
          const context = showing
            ? 'Showed the reminders in focus.'
            : 'Preview only. No changes saved. ' + clip(JSON.stringify(r.plan.actions), 420)
          p.chat.remember(uid, d.chat, { turns: [...turns, context], focus }, k)
        }
        const limited = showing && lines.length === 10 && current.items.length > 10
        const responseCard = response(
          showing ? (limited ? '**First 10 matches**' : '**Matching reminders**') : '',
          [
            showing
              ? row(manageButton())
              : row(
                  btn(primary, 'mgrapply:' + k, hasCancel ? 4 : 1),
                  hasCancel
                    ? btn(changes.length === 1 ? 'Keep it' : 'Discard', 'mgrcancel:' + k)
                    : cancel(k),
                ),
          ],
        )
        responseCard.data.embeds = [
          {
            ...card(
              showing
                ? 'Your search'
                : changes.length === 1
                  ? 'Review change'
                  : 'Review ' + changes.length + ' changes',
              hasCancel ? colors.cancel : colors.review,
            ),
            fields: lines,
          },
        ]
        return responseCard
      } catch (e) {
        return response(notice(e), [row(manageButton())])
      }
    },
  }
}
module.exports = { manage, requestFor, prepare, conversation }
