'use strict'

// Authenticated calendar writes. Consume each draft only after its corresponding edit succeeds.

const { sourceUrl } = require('../discord/links')
const { previewTime, snoozeTime } = require('../reminders/time')
const { json } = require('../shared/rpc')
const { Problem, check, dict, validId } = require('../shared/validation')

function calendarAction({ p: planner, r: route, req, uid, body, res, rate }) {
  if (route === '/api/preferences') return json(res, 200, planner.preferences(uid, body))
  if (route === '/api/preview') {
    rate(req, 'preview', 40)
    dict(body, ['when', 'rule', 'snooze'])
    if (body.snooze) {
      const row = planner.read(uid, body.snooze.id, body.snooze.version)
      return json(
        res,
        200,
        snoozeTime(body.when, planner.member(uid).zone || row.zone, row.due, planner.clock()),
      )
    }
    return json(
      res,
      200,
      previewTime(body.when, planner.member(uid).zone, body.rule, planner.clock()),
    )
  }
  if (route === '/api/draft') {
    const draft = planner.readDraft(uid, body.token)
    return json(res, 200, {
      input: draft.input,
      jump: sourceUrl(draft.src),
      edit: draft.edit,
      nap: draft.nap,
    })
  }
  if (route === '/api/create') {
    dict(body, ['draft', 'input', 'once'])
    check(validId(body.once), 'Refresh before saving.')
    const draft = body.draft ? planner.readDraft(uid, body.draft) : null
    // Edits and snoozes already consume a reminder version and its drafts.
    let item
    if (draft?.edit) item = planner.change(uid, { ...body.input, ...draft.edit, action: 'edit' })
    else if (draft?.nap)
      item = planner.change(uid, { ...draft.nap, action: 'snooze', when: body.input?.when })
    else item = planner.create(uid, body.input, draft?.src, { once: body.once, draft: body.draft })
    return json(res, 200, { item })
  }
  if (route === '/api/change') return json(res, 200, { item: planner.change(uid, body) })
  throw new Problem('Unknown action.', 404)
}

module.exports = { calendarAction }
