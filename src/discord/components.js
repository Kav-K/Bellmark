'use strict'

// Build private responses, reminder cards and modals. Never allow note text to trigger mentions.

const { clockInfo } = require('../reminders/interpretation')
const { options } = require('../reminders/time')
const { ORIGIN } = require('../shared/constants')

const row = (...components) => ({ type: 1, components: components.filter(Boolean) })
const btn = (label, custom_id, style = 2) => ({ type: 2, label, style, custom_id })
const link = (label, url) => ({ type: 2, label, style: 5, url })
const jump = (reminder) => reminder.jump && link('Jump to message', reminder.jump)
const label = (label, component, description) => ({
  type: 18,
  label,
  component,
  ...(description && { description }),
})
const field = (custom_id, placeholder, max_length = 100, required = false, value = '') => ({
  type: 4,
  style: 1,
  custom_id,
  placeholder,
  required,
  max_length,
  ...(value && { value }),
})
const select = (custom_id, choices, pick) => ({
  type: 3,
  custom_id,
  options: choices.map(([value, label]) => ({ label, value, default: value === pick })),
  min_values: 1,
  max_values: 1,
  required: true,
})
const marker = (reminder) => reminder.id + ':' + reminder.version
const undoLabels = {
  done: 'Undo',
  complete: 'Undo completion',
  skip: 'Undo skip',
  cancel: 'Undo cancellation',
  series: 'Restore series',
}
const undoButton = (reminder) =>
  reminder?.undoUntil &&
  btn(undoLabels[reminder.undoKind] || 'Undo edit', 'undo:' + marker(reminder))
const when = (ms) => '<t:' + Math.floor(ms / 1000) + ':F>'
const rel = (ms) => '<t:' + Math.floor(ms / 1000) + ':R>'
const plain = (t) => t.replace(/([\\*~|_>\x60#\[\]<])/g, '\\$1').replace(/@/g, '@\u200b')
const clip = (t, count) => (t.length > count ? t.slice(0, count - 1) + '…' : t)
const title = (reminder) => (reminder.important ? '🔔  ' : '') + plain(reminder.note)
const flag = (reminder) => (reminder.rule === 'once' ? '' : ' · ' + options[reminder.rule])
const line = (reminder) => title(reminder) + '\n' + when(reminder.due) + flag(reminder)
const secure = { parse: [], replied_user: false }
const response = (content, components = []) => ({
  type: 4,
  data: { content, components, flags: 64, allowed_mentions: secure },
})
const modal = (title, custom_id, components) => ({
  type: 9,
  data: { title, custom_id, components },
})
const picker = () => ['picker', 'Choose a date on the calendar']
const durations = [
  ['10m', 'In 10 minutes'],
  ['30m', 'In 30 minutes'],
  ['1h', 'In 1 hour'],
  ['3h', 'In 3 hours'],
  ['tomorrow at 9am', 'Tomorrow at 9 AM'],
  ['today at midnight', 'Midnight tonight'],
  ['in 1 week', 'In 1 week'],
  picker(),
]
const custom = (v = {}) =>
  label(
    'Or type a time',
    field('when', 'Tonight at midnight or after lunch Friday', 100, false, v.when || ''),
    'Overrides the preset. OpenAI may suggest a time. Keep personal details in the note.',
  )
const repeatPicker = (v) =>
  label('Repeat', select('repeat', Object.entries(options), v.rule || 'once'))
const setupButton = () => btn('Settings', 'setup')
const manageButton = () => btn('My reminders', 'list:0')
const testButton = () => btn('Send a test DM', 'test', 1)
const appLink = (path, label = 'Open calendar') => link(label, ORIGIN + '/app' + (path || ''))
const menuButton = (reminder) => btn('Manage', 'item:' + marker(reminder))
function scheduleModal(token, initial = {}, edit = false) {
  return modal(edit ? 'Reschedule reminder' : 'Remind me', 'form:' + token, [
    label(
      'When?',
      edit
        ? select('choice', [['keep', 'Keep the scheduled time'], ...durations], 'keep')
        : select('choice', durations, '1h'),
    ),
    custom(initial),
    label(
      edit ? 'Reminder' : 'A note for yourself',
      field('note', 'What to come back to', 240, !!edit && !initial.jump, initial.note || ''),
    ),
    repeatPicker(initial),
    label(
      'Important',
      { type: 23, custom_id: 'important', default: !!initial.important },
      'Allow calls if enabled.',
    ),
  ])
}
// The manual editor has no time input. An edit must leave even a repeated
// wall-clock hour, a snoozed occurrence and its series anchor untouched.
function editModal(reminder) {
  const local = clockInfo(reminder.due, reminder.zone)
  const toggle = (labelText, key, description) =>
    label(labelText, { type: 23, custom_id: key, default: reminder[key] }, description)
  return modal('Edit reminder details', 'details:' + marker(reminder), [
    label(
      'Reminder',
      field('note', 'Your reminder', 240, !reminder.jump, reminder.note),
      'Time stays at ' + local.clock + ' on ' + local.date + '.',
    ),
    repeatPicker(reminder),
    toggle('Important', 'important', 'Allows a call if enabled.'),
    toggle('Follow-up DMs', 'escalate', 'Repeat until done, per your settings.'),
    toggle('Allow phone alerts', 'phone', 'Off means Discord only.'),
  ])
}
function detailCard(planner, uid, reminder, heading = 'Reminder') {
  const local = clockInfo(reminder.due, reminder.zone)
  const due = reminder.due <= planner.clock()
  const lines = [
    '**' + (heading === 'Reminder' ? (due ? 'Due' : 'Scheduled') : heading) + '**',
    title(reminder),
    '**' + local.date + '** · ' + local.clock + flag(reminder),
    [
      reminder.important && 'Important',
      reminder.phone
        ? reminder.important
          ? 'Texts and calls if enabled'
          : 'Texts if enabled'
        : 'Discord only',
      reminder.escalate && planner.member(uid).follow && 'Follow-up DMs',
    ]
      .filter(Boolean)
      .join(' · '),
  ]
  if (local.hint) lines.push(local.hint)
  if (due && !reminder.state.dm) lines.push('Snooze to get another alert.')
  if (!planner.member(uid).enabled) lines.push('Delivery is paused. Use /setup to resume.')
  return response(lines.join('\n'), actions(reminder, true, due))
}
function values(components) {
  const out = Object.create(null)
  for (const entry of components || []) {
    const c = entry.component || entry.components?.[0] || entry
    if (c.custom_id) out[c.custom_id] = c.values?.[0] ?? c.value
  }
  return out
}
function actions(reminder, manager = false, due = true) {
  const mark = marker(reminder)
  const repeats = reminder.rule !== 'once'
  const a = [
    row(
      due
        ? btn(repeats ? 'Done this time' : 'Done', 'done:' + mark, 3)
        : btn('Edit details', 'edit:' + mark, 1),
      btn('Snooze', 'snooze:' + mark, 1),
      btn('Reschedule', 'move:' + mark),
      jump(reminder),
      manager && undoButton(reminder),
    ),
  ]
  if (!manager) a.push(row(menuButton(reminder), manageButton()))
  if (manager)
    a.push(
      row(
        !due && repeats && btn('Skip this one', 'skip:' + mark),
        btn(repeats ? 'Cancel series' : 'Cancel reminder', 'confirm:' + mark, 4),
        manageButton(),
        appLink('#item=' + reminder.id, 'Edit on the web'),
      ),
    )
  return a
}
function delivery(reminder, kind) {
  const header =
    kind === 'again1'
      ? 'Still on your list · 5 min'
      : kind === 'again2'
        ? 'Last follow-up · 15 min'
        : reminder.important
          ? 'Important reminder'
          : 'Reminder'
  const extra = reminder.rule === 'once' ? '' : '\nNext · ' + when(reminder.next)
  return {
    embeds: [
      {
        title: header,
        description: plain(reminder.note),
        color: reminder.important ? 0xd95d29 : 0x20705b,
        fields: [{ name: 'Scheduled for', value: when(reminder.due) + flag(reminder) + extra }],
      },
    ],
    components: actions(reminder),
    allowed_mentions: secure,
  }
}
function confirm(planner, uid, reminder, message = 'Scheduled') {
  const preferences = planner.member(uid),
    limits = planner.policy().limits
  const count = reminder.escalate ? Math.min(limits.repeats, preferences.follow) : 0
  const zone = message === 'Snoozed' ? preferences.zone || reminder.zone : reminder.zone
  const local = clockInfo(reminder.due, zone)
  const lines = [
    '**' + message + '** · ' + rel(reminder.due),
    title(reminder),
    '**' + local.date + '** · ' + local.clock + flag(reminder),
    ...(local.hint ? [local.hint] : []),
  ]
  const alerts = []
  if (count) alerts.push(count === 1 ? 'Follow-up after 5 min' : 'Follow-ups after 5 & 15 min')
  if (reminder.phone && limits.phone && limits.sms && limits.allSms) alerts.push('Text if enabled')
  if (reminder.important && reminder.phone && limits.phone && limits.call && reminder.callAt) {
    alerts.push('Call if enabled and still open · ' + clockInfo(reminder.callAt, zone).clock)
  } else if (reminder.important) alerts.push('Calls off')
  if (alerts.length) lines.push(alerts.join(' · '))
  if (!preferences.enabled) lines.push('**Delivery paused.** Resume it in /setup.')
  if (!preferences.zone) lines.push('Set your time zone in /setup for calendar reminders.')
  if (preferences.dmState === 'blocked')
    lines.push(
      '**Discord blocked your last DM.** Check your app and privacy settings, then use /setup to test.',
    )
  const buttons = [
    undoButton(reminder),
    menuButton(reminder),
    btn('Edit details', 'edit:' + marker(reminder)),
    btn('Reschedule', 'move:' + marker(reminder)),
    jump(reminder),
    (!preferences.enabled || !preferences.zone || preferences.dmState === 'blocked') &&
      setupButton(),
  ].filter(Boolean)
  const rows = [row(...buttons.slice(0, 5))]
  if (buttons.length > 5) rows.push(row(...buttons.slice(5)))
  return response(lines.join('\n'), rows)
}
function recentList(planner, uid, index) {
  const { items, page, pages } = planner.recent(uid, Number(index))
  if (!items.length) return response('Nothing left to restore.', [row(manageButton())])
  const lines = [
    '**Recently removed**' + (pages > 1 ? ' · Page ' + (page + 1) + ' of ' + pages : ''),
  ]
  const buttons = items.map((m, i) => {
    const why =
      m.undoKind === 'series' ? 'Series cancelled' : m.undoKind === 'done' ? 'Done' : 'Cancelled'
    lines.push(
      i +
        1 +
        '. ' +
        clip(plain(m.note), 150) +
        '\n' +
        when(m.due) +
        flag(m) +
        '\n' +
        why +
        ' · Undo expires ' +
        rel(m.undoUntil),
    )
    return btn('Restore ' + (i + 1), 'undo:' + marker(m))
  })
  return response(lines.join('\n'), [
    row(...buttons),
    row(
      page > 0 && btn('Previous', 'recent:' + (page - 1)),
      page + 1 < pages && btn('Next', 'recent:' + (page + 1)),
      manageButton(),
    ),
  ])
}
function privateList(planner, uid, page = 0) {
  const items = planner.list(uid),
    maxPage = Math.max(Math.ceil(items.length / 4) - 1, 0)
  const removed = planner.recentCount(uid)
  const recover = removed && btn('Recently removed (' + removed + ')', 'recent:0')
  page = Math.max(0, Math.min(maxPage, Number(page) || 0)) | 0
  if (!items.length)
    return response(
      removed
        ? '**No active reminders.**'
        : '**No reminders yet.** Use Apps → Remind me on any message.',
      [row(btn('New reminder', 'new', 1), recover, setupButton(), appLink())],
    )
  const slice = items.slice(4 * page, 4 * page + 4)
  const content = [
    '**My reminders** · ' +
      items.length +
      (maxPage ? ' · Page ' + (page + 1) + ' of ' + (maxPage + 1) : '') +
      (planner.member(uid).enabled ? '' : ' · Delivery paused'),
  ]
  const list = []
  for (const [i, reminder] of slice.entries()) {
    let extra = ''
    if (['failed', 'missed', 'paused', 'limit', 'blocked'].includes(reminder.state.dm))
      extra = ' · DM ' + reminder.state.dm
    content.push(
      i +
        1 +
        '. ' +
        clip(title(reminder), 155) +
        '\n' +
        when(reminder.due) +
        flag(reminder) +
        extra,
    )
    list.push({
      label: i + 1 + '. ' + clip(reminder.note, 86),
      value: marker(reminder),
      description: options[reminder.rule] + ' · ' + reminder.zone,
    })
  }
  return response(content.join('\n'), [
    row({
      type: 3,
      custom_id: 'choose',
      placeholder: 'Choose a reminder to manage',
      options: list,
    }),
    row(
      page > 0 && btn('Previous', 'list:' + (page - 1)),
      page < maxPage && btn('Next', 'list:' + (page + 1)),
      btn('New', 'new', 1),
      appLink(),
      btn('Settings', 'setup'),
    ),
    ...(recover ? [row(recover)] : []),
  ])
}
function setup(planner, uid) {
  const preferences = planner.member(uid)
  const follow = Math.min(preferences.follow, planner.policy().limits.repeats)
  const lines = [
    preferences.zone ? '**' + preferences.zone + '**' : 'Set your time zone with /timezone.',
    'Morning briefing · ' + (preferences.briefing ? preferences.briefing + ' AM' : 'Off'),
    'Follow-up DMs · ' + ['Off', '5 min', '5 & 15 min'][follow],
    planner.timeClient &&
      planner.policy().limits.ai &&
      'OpenAI time suggestions · ' +
        (preferences.timeHelp ? 'Automatic for time phrases' : 'Ask first'),
    !preferences.enabled && '**Delivery paused**',
  ]
  return response(lines.filter(Boolean).join('\n'), [
    row(
      btn('Phone alerts', 'ph'),
      testButton(),
      btn(
        preferences.enabled ? 'Pause all' : 'Resume all',
        preferences.enabled ? 'pause' : 'resume',
      ),
    ),
    row(manageButton(), appLink('#settings', 'Web settings'), link('Privacy', ORIGIN + '/privacy')),
  ])
}
function draftResponse(planner, uid, draft, reason) {
  const token = planner.draft(uid, draft)
  return response(reason, [
    row(appLink('#draft=' + token, 'Pick date & time'), btn('Try another time', 'retry:' + token)),
  ])
}

module.exports = {
  row,
  plain,
  field,
  rel,
  btn,
  link,
  label,
  select,
  marker,
  clip,
  line,
  secure,
  response,
  modal,
  durations,
  custom,
  setupButton,
  manageButton,
  undoButton,
  scheduleModal,
  editModal,
  detailCard,
  values,
  actions,
  delivery,
  confirm,
  privateList,
  recentList,
  setup,
  draftResponse,
}
