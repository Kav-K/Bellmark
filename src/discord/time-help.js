'use strict'

// Suggestions are ephemeral. No scheduling, DM, text or call is possible
// until the owner clicks an exact choice under their current installation.
const { duplicate } = require('../reminders/duplicates')
const { preview, fallback } = require('../reminders/interpretation')
const { options } = require('../reminders/time')
const { eligible, automatic, available, classifyError, interpret } = require('../assistant/access')
const { Problem, check, notice } = require('../shared/validation')
const { ORIGIN } = require('../shared/constants')
const { btn, link, row, clip, confirm, response, draftResponse, plain } = require('./components')

function timeFlow(p, uid) {
  function context(draft) {
    const { input, nap, edit } = draft
    const current = nap || edit
    const existing = current && p.read(uid, current.id, current.version)
    return {
      phrase: input.when,
      zone: p.member(uid).zone || existing?.zone,
      rule: nap ? 'once' : input.rule || 'once',
      snooze: nap ? existing.due : null,
      now: p.clock(),
    }
  }
  function commit(draft, choice, token) {
    const { input, nap, edit, src } = draft
    const when = choice?.exact || input.when
    const args = { ...input, when, rule: choice?.rule || input.rule || 'once' }
    if (nap) return confirm(p, uid, p.change(uid, { ...nap, action: 'snooze', when }), 'Snoozed')
    if (edit)
      return confirm(p, uid, p.change(uid, { ...args, ...edit, action: 'edit' }), 'Rescheduled')
    const match = duplicate(p, uid, args, src)
    if (match && draft.keepBoth !== match.other.id + ':' + match.other.version) {
      if (token) p.readDraft(uid, token, true)
      const { other, time } = match
      const key = p.draft(uid, {
        src,
        input: args,
        keepBoth: other.id + ':' + other.version,
        picks: [{ exact: time.exact, due: time.due, rule: time.rule, zone: time.zone }],
      })
      return response(
        '**You may already have this reminder**\n' +
          clip(plain(other.note), 220) +
          ' · <t:' +
          Math.floor(other.due / 1000) +
          ':F>\nNew time · ' +
          time.date +
          ' · ' +
          time.clock +
          '\nNothing added yet.',
        [
          row(
            btn('Keep existing', 'discard:' + key, 1),
            btn('Schedule both', 'pick:' + key + ':0'),
            btn('My reminders', 'list:0'),
          ),
        ],
      )
    }
    return confirm(
      p,
      uid,
      p.create(uid, args, src, token ? { once: token, draft: token } : undefined),
    )
  }
  function card(draft, times, heading, detail = '') {
    const picks = times.slice(0, 3)
    const key = p.draft(uid, {
      ...draft,
      picks: picks.map(({ due, zone, rule, exact }) => ({ due, zone, rule, exact })),
    })
    const rows = picks.map((t, i) => {
      const label =
        (picks.length === 1
          ? draft.nap
            ? 'Snooze until '
            : draft.edit
              ? 'Move to '
              : 'Set for '
          : '') + t.short
      return row(btn(clip(label, 78), 'pick:' + key + ':' + i, i === 0 ? 1 : 2))
    })
    rows.push(
      row(
        btn('Change time', 'retry:' + key),
        link('Pick a date', ORIGIN + '/app#draft=' + key),
        btn('Discard', 'discard:' + key),
      ),
    )
    const result = response('**' + heading + '**' + (detail ? '\n' + detail : ''), rows)
    result.data.embeds = [
      {
        color: 0x267261,
        fields: picks.map((t) => ({
          name: t.date,
          value:
            '**' +
            t.clock +
            '** · <t:' +
            Math.floor(t.due / 1000) +
            ':R> · ' +
            options[t.rule] +
            (t.hint ? '\n' + t.hint : '') +
            (t.estimate ? ' · Suggested time' : ''),
        })),
        footer: { text: picks[0].zone + '  •  Choose to confirm  •  Draft expires in 20 min' },
      },
    ]
    return result
  }
  function clarify(draft, problem, canAsk = false) {
    const key = p.draft(uid, { ...draft, canAsk })
    const line = canAsk
      ? '\nI can ask OpenAI about **“' +
        plain(draft.input.when) +
        '”** using your local clock. Keep private details in the note.'
      : ''
    return response(problem + line + '\nYour private draft is available for 20 minutes.', [
      row(
        canAsk && btn('Suggest times', 'assist:' + key, 1),
        btn('Change time', 'retry:' + key),
        link('Pick a date', ORIGIN + '/app#draft=' + key),
      ),
    ])
  }
  function later(draft, manual) {
    // Acknowledge immediately and run the private request only once Discord
    // accepts the deferred callback. Never serialize this closure.
    const key = p.draft(uid, draft)
    return {
      type: 5,
      data: { flags: 64 },
      finish: async () => {
        try {
          const input = p.readDraft(uid, key)
          const params = context(input)
          const picks = await interpret(p, uid, { ...params, manual })
          const current = p.readDraft(uid, key, true)
          if (!picks.length)
            return clarify(
              current,
              'I couldn’t pin down a time. Add a day or a clock time, or choose one directly.',
            )
          return card(
            current,
            picks,
            picks.length === 1 ? 'Does this time look right?' : 'Which time works?',
            'Suggested with OpenAI · Nothing has been changed yet.',
          )
        } catch (e) {
          try {
            return clarify(p.readDraft(uid, key, true), notice(e))
          } catch {
            return response('That draft is no longer available. Open /reminders to start again.')
          }
        }
      },
    }
  }
  function submit(draft, explicit = true) {
    const cx = context(draft)
    if (cx.phrase === 'picker')
      return draftResponse(p, uid, draft, 'Choose the exact date and time on the calendar.')
    let parsed
    try {
      parsed = preview(cx.phrase, cx.zone, cx.rule, cx.now, cx.snooze)
    } catch (e) {
      if (!(e instanceof Problem) || e.status !== 400) throw e
      const alternatives = typeof cx.phrase === 'string' ? fallback(cx.phrase, cx) : []
      if (alternatives.length)
        return card(
          draft,
          alternatives,
          'That time has passed or is too close.',
          'Here’s a later option. Nothing has been scheduled yet.',
        )
      const canAsk = classifyError(e) && eligible(cx.phrase) && available(p, uid)
      if (canAsk && explicit && p.member(uid).timeHelp && automatic(cx.phrase))
        return later(draft, false)
      if (canAsk) return clarify(draft, 'Let’s narrow down the time.', true)
      return draftResponse(p, uid, draft, e.message)
    }
    if (parsed.estimate && !parsed.alternatives?.length)
      return card(draft, [parsed], 'Does this hour work?', 'You can change it before saving.')
    if (parsed.alternatives?.length)
      return card(
        draft,
        [parsed, ...parsed.alternatives],
        parsed.ambiguous ? 'This hour happens twice.' : 'Which time did you mean?',
      )
    try {
      return commit(draft)
    } catch (e) {
      if (!(e instanceof Problem) || e.status !== 400) throw e
      return draftResponse(p, uid, draft, e.message)
    }
  }
  function choose(action, key, index) {
    const draft = p.readDraft(uid, key)
    check(!draft.management, 'Use the buttons in /manage.')
    if (action === 'discard') {
      p.readDraft(uid, key, true)
      return response('Draft discarded. Your reminders are unchanged.')
    }
    if (action === 'assist') {
      check(draft.canAsk, 'Try a new time.')
      p.readDraft(uid, key, true)
      return later(draft, true)
    }
    check(/^[012]$/.test(index) && draft.picks?.[+index], 'Choose an available time.')
    const pick = draft.picks[+index],
      cx = context(draft)
    check(pick.zone === cx.zone, 'Your time zone changed. Choose the time again.', 409)
    try {
      const verified = preview(pick.exact, cx.zone, pick.rule, p.clock(), cx.snooze)
      check(
        verified.due === pick.due && pick.rule === verified.rule,
        'That suggestion changed. Pick a new time.',
      )
      return commit(draft, pick, key)
    } catch (e) {
      if (!(e instanceof Problem) || e.status !== 400) throw e
      p.readDraft(uid, key, true)
      const { picks, ...original } = draft
      return clarify(original, e.message)
    }
  }
  return { submit, choose }
}
module.exports = { timeFlow }
