'use strict'

// Authenticated calendar writes. Consume each draft only after its corresponding edit succeeds.

const { duplicate } = require('../reminders/duplicates')
const { sourceUrl } = require('../discord/links')
const { preview, fallback } = require('../reminders/interpretation')
const { eligible, available, classifyError, interpret } = require('../assistant/access')
const { json } = require('../shared/rpc')
const { Problem, check, dict, validId, text } = require('../shared/validation')

function calendarAction({ p: planner, r: route, req, uid, body, res, rate, privateResult }) {
  if (route === '/api/preferences') return json(res, 200, planner.preferences(uid, body))
  if (route === '/api/preview' || route === '/api/time-suggestions') {
    rate(req, 'preview', 60)
    dict(body, ['when', 'rule', 'snooze'])
    const phrase = text(body.when, 100)
    let zone = planner.member(uid).zone,
      snooze = null
    if (body.snooze) {
      dict(body.snooze, ['id', 'version'])
      const item = planner.read(uid, body.snooze.id, body.snooze.version)
      zone = zone || item.zone
      snooze = item.due
    }
    const cx = {
      zone,
      snooze,
      now: planner.clock(),
      rule: body.snooze ? 'once' : body.rule || 'once',
    }
    let error
    try {
      const t = preview(phrase, cx.zone, cx.rule, cx.now, cx.snooze, true)
      return json(
        res,
        200,
        route === '/api/preview' ? t : { choices: [t, ...(t.alternatives || [])] },
      )
    } catch (e) {
      if (!(e instanceof Problem) || e.status !== 400) throw e
      error = e
    }
    const choices = fallback(phrase, cx)
    const canAsk =
      !choices.length && classifyError(error) && eligible(phrase) && available(planner, uid)
    if (route === '/api/preview') {
      if (body.rule !== undefined && (canAsk || choices.length))
        return json(res, 200, {
          unresolved: true,
          reason: error.message,
          canAsk: !!canAsk,
          choices,
        })
      throw error
    }
    if (choices.length) return privateResult({ choices })
    check(canAsk, 'Choose a valid time or pick a date.')
    rate(req, 'time-help', 35)
    return interpret(planner, uid, { ...cx, phrase, manual: true }).then((picks) => {
      if (body.snooze) planner.read(uid, body.snooze.id, body.snooze.version)
      return privateResult({ choices: picks })
    })
  }
  if (route === '/api/draft') {
    const draft = planner.readDraft(uid, body.token)
    check(!draft.management, 'Use the buttons in /manage.')
    return json(res, 200, {
      input: draft.picks?.length ? { ...draft.input, when: 'picker' } : draft.input,
      initial: draft.picks?.[0]?.zone === planner.member(uid).zone ? draft.picks[0] : undefined,
      jump: sourceUrl(draft.src),
      edit: draft.edit,
      nap: draft.nap,
    })
  }
  if ((route === '/api/create' || route === '/api/change') && Object.hasOwn(body, 'expectedZone')) {
    check(
      planner.member(uid).zone === body.expectedZone,
      'Your time zone changed. Refresh before saving.',
      409,
    )
    delete body.expectedZone
  }
  if (route === '/api/create') {
    dict(body, ['draft', 'input', 'once', 'keepBoth'])
    check(validId(body.once), 'Refresh before saving.')
    const draft = body.draft ? planner.readDraft(uid, body.draft) : null
    check(!draft?.management, 'Use the buttons in /manage.')
    // Edits and snoozes already consume a reminder version and its drafts.
    let item
    if (draft?.edit) item = planner.change(uid, { ...body.input, ...draft.edit, action: 'edit' })
    else if (draft?.nap)
      item = planner.change(uid, { ...draft.nap, action: 'snooze', when: body.input?.when })
    else {
      check(body.input && typeof body.input === 'object')
      if (!planner.submitted(uid, body.once)) {
        const conflict = duplicate(planner, uid, body.input, draft?.src)
        if (conflict) {
          const { id, version, note, due } = conflict.other
          if (body.keepBoth !== id + ':' + version)
            return json(res, 200, { duplicate: { note, due, mark: id + ':' + version } })
        }
      }
      item = planner.create(uid, body.input, draft?.src, { once: body.once, draft: body.draft })
    }
    return json(res, 200, { item })
  }
  if (route === '/api/change') {
    const item = planner.change(uid, body)
    return json(res, 200, {
      item,
      ...(!item && { undo: planner.closed(uid, body.id, body.version + 1) }),
    })
  }
  if (route === '/api/recent') {
    dict(body, ['page'])
    return privateResult(planner.recent(uid, body.page))
  }
  if (route === '/api/undo') {
    dict(body, ['id', 'version'])
    const [item] = planner.undo(uid, body)
    return json(res, 200, { item })
  }
  throw new Problem('Unknown action.', 404)
}

module.exports = { calendarAction }
