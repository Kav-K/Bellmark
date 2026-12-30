'use strict'
// A model never receives a usable identifier or a mutation API. Translate
// display indices against a versioned list, then recheck it when applying.
const { check, text, dict, notice } = require('../shared/validation')
const { hash } = require('../shared/crypto')
const { DAY } = require('../shared/constants')
const { allowances } = require('../assistant/policy')
const { available } = require('../assistant/access')
const { verbs } = require('../assistant/management')
const { guards } = require('../reminders/limits')
const { DT, options } = require('../reminders/time')
const { preview, stamp } = require('../reminders/interpretation')
const { matching } = require('../reminders/duplicates')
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
  const state = snapshot(p, uid)
  check(
    state.revision === d.revision,
    'Your list or time zone changed. Start /manage again to review the latest version.',
    409,
  )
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
function delivery(phone, important, escalate) {
  const extra = escalate ? ' · Follow-up DMs' : ''
  return (
    extra +
    (phone ? (important ? ' · Text and call if enabled' : ' · Text if enabled') : ' · Discord only')
  )
}
function prepare(plan, state, now) {
  const { zone, items } = state
  const at = (t) =>
    DT(t, zone).setLocale('en-US').toFormat('ccc, LLL d, yyyy · h:mm a ZZZZ') +
    ' (<t:' +
    Math.floor(t / 1000) +
    ':R>)'
  const seen = new Set(),
    changes = [],
    lines = [],
    created = []
  check(
    Array.isArray(plan.actions) &&
      plan.actions.length > 0 &&
      plan.actions.length <= 10 &&
      !plan.question,
  )
  const showing = plan.actions[0].action === 'show'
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
        (a.repeat === 'keep' || Object.hasOwn(options, a.repeat)),
    )
    const note = text(a.note, 240, true)
    check(typeof a.at === 'string' && (!a.at || /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(a.at)))
    const title = plain(item?.note || note)
    const rule = a.repeat === 'keep' ? item?.rule || 'once' : a.repeat
    const action = a.action,
      important = a.priority === 'keep' ? item?.important || false : a.priority === 'important'
    const input = isNew ? {} : { action, id: item.id, version: item.version }
    const before = isNew
      ? ''
      : at(item.due) +
        ' · ' +
        options[item.rule] +
        (item.important ? ' · Important' : '') +
        delivery(item.phone, item.important, item.escalate)
    let after = '',
      duplicate = false
    if (['cancel', 'done', 'show'].includes(action)) {
      check(!note && !a.at && a.repeat === 'keep' && a.priority === 'keep')
      after =
        action === 'cancel'
          ? item.rule === 'once'
            ? 'Remove reminder'
            : 'Remove entire series'
          : action === 'done'
            ? item.rule === 'once'
              ? 'Mark done'
              : 'Complete this occurrence'
            : ''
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
      const due = time?.due ?? item.due
      check(due >= now + 15000, 'That time has passed or is too close. Try a later time.')
      if (action !== 'snooze') {
        if (note) input.note = note
        if (isNew) {
          input.phone = false
          input.escalate = important
        }
        input.important = important
        input.rule = rule
        if (item && important !== item.important) input.escalate = important
        check(
          isNew ||
            due !== item.due ||
            rule !== item.rule ||
            important !== item.important ||
            (note && note !== item.note),
          'That reminder already matches your request.',
        )
      }
      const target = {
        note: note || item.note,
        due,
        jump: item?.jump,
        id: item?.id || 'new-' + lines.length,
      }
      duplicate = !!matching([...items, ...created], target, item?.id)
      created.push(target)
      after =
        (note && !isNew && note !== item.note ? plain(note) + '\n' : '') +
        at(due) +
        ' · ' +
        options[rule] +
        (important ? ' · Important' : '') +
        delivery(!isNew && item.phone, important, input.escalate ?? item?.escalate) +
        (duplicate ? '\n⚠ Possible duplicate. Applying keeps both.' : '')
    }
    changes.push({ isNew, input, duplicate })
    const heading = {
      create: 'Add',
      edit: 'Update',
      cancel: 'Cancel',
      done: 'Complete',
      show: 'Reminder',
      snooze: 'Snooze',
    }[action]
    const name = heading + ' · ' + title
    const value = [before, after].filter(Boolean).join('\n→ ')
    lines.push(
      name.length <= 256 ? { name, value } : { name: heading, value: title + '\n' + value },
    )
    check(
      lines.at(-1).value.length <= 1024,
      'Please shorten this note so the entire change is visible.',
    )
  }
  check(
    JSON.stringify(lines).length < 5400,
    'Please split this into two smaller requests so every change is visible.',
  )
  return { showing, changes, lines }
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
    return response(
      '**Review your request**\n' +
        plain(question) +
        '\n\nContinue to share this request, follow-up answers and your ' +
        state.items.length +
        ' active reminder notes, local times, repeat and priority with OpenAI for this conversation. Bellmark excludes original chat messages, jump links and phone settings. Check your notes for sensitive details. Nothing changes without approval.',
      [row(btn('Continue with AI', 'mgrrun:' + k, 1), cancel(k), manageButton())],
    )
  }
  const d = p.readDraft(uid, key)
  check(d.management, 'Open /manage again.')
  if (act === 'mgrcancel') {
    p.readDraft(uid, key, true)
    return response('Discarded. Your reminders are unchanged.')
  }
  const state = checked(p, uid, d)
  if (act === 'mgrapply') {
    check(kind === 3 && d.step === 'review')
    const count = p.tx(() => {
      checked(p, uid, d)
      p.readDraft(uid, key, true)
      for (const c of d.changes) {
        if (c.isNew) p.create(uid, c.input)
        else p.change(uid, c.input)
      }
      return d.changes.length
    })
    return response(
      '**Saved ' +
        count +
        (count === 1 ? ' change' : ' changes') +
        '** · Your reminders are up to date.',
      [row(manageButton())],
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
        check(
          p.hit(uid, 'time-burst', ...guards['time-burst']) &&
            p.hit(uid, 'time-suggest', limits.ai, DAY),
          'AI limit reached. Use /reminders.',
          429,
        )
        const r = await p.timeClient.manage({ limits, session }).catch(() => null)
        checked(p, uid, d)
        check(
          r?.plan,
          'I couldn’t prepare a reliable plan. Try a shorter request or /reminders. Nothing changed.',
        )
        if (r.plan.question) {
          check(turns.length < 7, 'Please restart with the exact reminder name and time.')
          const q = text(r.plan.question, 500)
          const k = save({ step: 'ask', revision: d.revision, turns: [...turns, q] })
          return response(
            '**A quick question**\n' +
              plain(q) +
              '\n\nYour answer goes to OpenAI. Nothing has changed.',
            [row(btn('Answer', 'mgrreply:' + k, 1), cancel(k))],
          )
        }
        const { changes, lines, showing } = prepare(r.plan, current, p.clock())
        const k = showing ? null : save({ step: 'review', revision: d.revision, changes })
        const responseCard = response(
          showing
            ? '**Matching reminders** · ' + current.zone
            : '**Review changes** · ' +
                current.zone +
                '\nNothing saved yet. Check the dates, series and delivery settings. This proposal expires in 20 minutes.',
          [
            showing
              ? row(manageButton())
              : row(
                  btn(
                    changes.some((c) => c.duplicate)
                      ? 'Apply and keep both'
                      : 'Apply ' + changes.length + (changes.length === 1 ? ' change' : ' changes'),
                    'mgrapply:' + k,
                    changes.some((c) => c.input.action === 'cancel') ? 4 : 1,
                  ),
                  cancel(k),
                ),
          ],
        )
        responseCard.data.embeds = [{ color: 0x286351, fields: lines }]
        return responseCard
      } catch (e) {
        return response(notice(e), [row(manageButton())])
      }
    },
  }
}
module.exports = { manage, requestFor, prepare }
