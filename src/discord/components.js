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
    'Overrides the preset. OpenAI may suggest a time. Leave personal details in the note.',
  )
const repeatPicker = (v) =>
  label('Repeat', select('repeat', Object.entries(options), v.rule || 'once'))
const setupButton = () => link('Time zone & phone', ORIGIN + '/app#settings')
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
      'Use your important notification settings, including calls if enabled.',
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
      'Time stays at ' + local.clock + ' on ' + local.date + '. Use Reschedule to move it.',
    ),
    repeatPicker(reminder),
    toggle(
      'Important',
      'important',
      'Allows a call if phone alerts and important calls are enabled.',
    ),
    toggle(
      'Follow-up DMs',
      'escalate',
      'Use your saved follow-up schedule until you mark this done.',
    ),
    toggle(
      'Allow phone alerts',
      'phone',
      'Use your existing text and call settings. Uncheck for Discord only.',
    ),
  ])
}
function detailCard(planner, uid, reminder, heading = 'Reminder') {
  const local = clockInfo(reminder.due, reminder.zone)
  const lines = [
    '**' + heading + '**',
    title(reminder),
    '**' + local.date + '** · ' + local.clock + ' · ' + reminder.zone,
    rel(reminder.due) + ' · ' + options[reminder.rule] + (reminder.important ? ' · Important' : ''),
    reminder.phone
      ? reminder.important
        ? 'Texts and calls if enabled.'
        : 'Texts if enabled. Calls are off.'
      : 'Discord only.',
  ]
  if (reminder.escalate && planner.member(uid).follow)
    lines.push('Follow-up DMs if unacknowledged.')
  if (reminder.rule !== 'once')
    lines.push('Done advances one occurrence. Cancel series removes future reminders.')
  if (!planner.member(uid).enabled) lines.push('Delivery is paused. Use /setup to resume.')
  return response(lines.join('\n'), actions(reminder, true))
}
function values(components) {
  const out = Object.create(null)
  for (const entry of components || []) {
    const c = entry.component || entry.components?.[0] || entry
    if (c.custom_id) out[c.custom_id] = c.values?.[0] ?? c.value
  }
  return out
}
function actions(reminder, manager = false) {
  const mark = marker(reminder)
  const a = [
    row(
      btn('Done', 'done:' + mark, 3),
      btn('Snooze', 'snooze:' + mark, 1),
      btn('Reschedule', 'move:' + mark),
      jump(reminder),
    ),
  ]
  if (!manager) a.push(row(menuButton(reminder), manageButton()))
  if (manager)
    a.push(
      row(
        btn('Edit details', 'edit:' + mark, 1),
        btn(reminder.rule === 'once' ? 'Cancel reminder' : 'Cancel series', 'confirm:' + mark, 4),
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
  const extra =
    reminder.rule === 'once'
      ? ''
      : '\nDone marks this occurrence complete. Next ' + when(reminder.next) + '.'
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
    '**' + local.date + '**\n' + local.clock + ' · ' + zone + flag(reminder),
    ...(local.hint ? [local.hint] : []),
    'On your device · ' + when(reminder.due),
  ]
  if (count)
    lines.push(
      'If unacknowledged, I’ll DM again after ' +
        (count === 1 ? '5 minutes.' : '5 and 15 minutes.'),
    )
  if (reminder.phone && limits.phone && limits.sms && limits.allSms)
    lines.push('If you opted into texts, I can text you when due. Hours and limits apply.')
  if (reminder.important && reminder.phone && limits.phone && limits.call && reminder.callAt)
    lines.push(
      'With a verified number and calls enabled, I can call at ' +
        when(reminder.callAt) +
        ' if it’s still unacknowledged. Quiet hours and limits apply. The usual wait limit is 25 minutes, or up to 75 if you opted in to a longer wait on busy lines.',
    )
  else if (reminder.important) lines.push('Calls are off for this reminder.')
  if (!preferences.enabled) lines.push('**Delivery paused.** Resume it in /setup.')
  if (!preferences.zone) lines.push('Set your time zone in /setup for calendar reminders.')
  if (preferences.dmState === 'blocked')
    lines.push(
      '**Discord blocked your last DM.** Check your app and privacy settings, then use /setup to test.',
    )
  return response(lines.join('\n'), [
    row(
      menuButton(reminder),
      btn('Edit details', 'edit:' + marker(reminder)),
      btn('Reschedule', 'move:' + marker(reminder)),
      jump(reminder),
      setupButton(),
    ),
  ])
}
function privateList(planner, uid, page = 0) {
  const items = planner.list(uid),
    maxPage = Math.max(Math.ceil(items.length / 4) - 1, 0)
  page = Math.max(0, Math.min(maxPage, Number(page) || 0)) | 0
  if (!items.length)
    return response(
      '**Your list is clear.**\nUse New reminder or choose **Apps → Bellmark → Remind me** on a message.',
      [row(btn('New reminder', 'new', 1), setupButton(), appLink())],
    )
  const slice = items.slice(4 * page, 4 * page + 4)
  const content = [
    '**My reminders** · ' +
      items.length +
      (maxPage ? ' · Page ' + (page + 1) + ' of ' + (maxPage + 1) : '') +
      (planner.member(uid).enabled ? '' : ' · Delivery paused') +
      '\nChoose a reminder below to edit its details, move it, snooze or mark it done.',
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
  return response(content.join('\n\n'), [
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
  ])
}
function setup(planner, uid) {
  const preferences = planner.member(uid)
  return response(
    '**Your Bellmark settings**\n' +
      'Morning briefing · ' +
      (preferences.briefing ? preferences.briefing + ':00 AM' : 'Off') +
      ' · Change with /setup\n' +
      (preferences.zone
        ? 'New reminders use **' + preferences.zone + '**.'
        : 'Set a time zone with /timezone or use your browser’s local time below.') +
      '\n' +
      [
        'No repeat DMs.',
        'One follow-up DM after 5 minutes.',
        'Follow-up DMs after 5 and 15 minutes.',
      ][Math.min(preferences.follow, planner.policy().limits.repeats)] +
      (planner.timeClient && planner.policy().limits.ai
        ? '\nTime help · ' +
          (preferences.timeHelp
            ? 'OpenAI can suggest times for unfamiliar calendar phrases.'
            : 'Ask before using OpenAI.') +
          ' Change this in Settings.'
        : '') +
      '\nSend a test DM to confirm delivery. Verify your number by call in Settings. You can choose reminder texts and important calls separately.' +
      (preferences.enabled ? '' : '\n**All delivery is paused.**'),
    [
      row(
        setupButton(),
        testButton(),
        btn(
          preferences.enabled ? 'Pause all' : 'Resume all',
          preferences.enabled ? 'pause' : 'resume',
        ),
      ),
      row(manageButton(), appLink(), link('Privacy', ORIGIN + '/privacy')),
    ],
  )
}
function draftResponse(planner, uid, draft, reason) {
  const token = planner.draft(uid, draft)
  return response(reason + ' Your draft stays private for 20 minutes.', [
    row(appLink('#draft=' + token, 'Pick date & time'), btn('Try another time', 'retry:' + token)),
  ])
}

module.exports = {
  row,
  plain,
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
  scheduleModal,
  editModal,
  detailCard,
  values,
  actions,
  delivery,
  confirm,
  privateList,
  setup,
  draftResponse,
}
