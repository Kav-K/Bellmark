'use strict'

// Build private responses, reminder cards and modals. Never allow note text to trigger mentions.

const { cadence } = require('../reminders/persistence')
const { clockInfo } = require('../reminders/interpretation')
const { advanced } = require('../reminders/recurrence')
const { options, repeatLabel } = require('../reminders/time')
const { ORIGIN } = require('../shared/constants')
const { colors, card, schedule, agenda, plain, clip, relative: rel } = require('./embeds')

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
const title = (reminder) => (reminder.important ? '🔔  ' : '') + plain(reminder.note)
const flag = (reminder) => (reminder.rule === 'once' ? '' : ' · ' + repeatLabel(reminder.rule))
const line = (reminder) => title(reminder) + '\n' + when(reminder.due) + flag(reminder)
const secure = { parse: [], replied_user: false }
const response = (content, components = [], embed) => ({
  type: 4,
  data: { content, components, flags: 64, allowed_mentions: secure },
  ...(embed && { embed }),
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
  label(
    'Repeat',
    select(
      'repeat',
      [
        ...(advanced(v.rule) ? [[v.rule, clip(repeatLabel(v.rule), 98)]] : []),
        ...Object.entries(options),
      ],
      v.rule || 'once',
    ),
  )
const setupButton = () => btn('Settings', 'setup')
const manageButton = () => btn('My reminders', 'list:0')
const testButton = () => btn('Send a test DM', 'test', 1)
const appLink = (path, label = 'Open calendar') => link(label, ORIGIN + '/app' + (path || ''))
const menuButton = (reminder) => btn('Manage', 'item:' + marker(reminder))
const newButton = () => btn('New reminder', 'new', 1)
const helpButton = () => btn('Discord help', 'command-help')
function commandHelp(expanded = false) {
  const title = expanded ? 'Discord says “command is outdated”?' : 'New reminder'
  const content = expanded
    ? [
        'Check **My reminders** first. Copy any unsent note, then dismiss the old command.',
        '**Windows or Linux** · Ctrl + R\n**Mac** · ⌘ + R\n**Browser** · Reload the Discord tab\n**Phone** · Swipe Discord away in the app switcher, then reopen it.',
        'Type /remind again and pick Bellmark from the menu. Or use **New reminder** below.',
      ].join('\n\n')
    : 'Set a time and write your note in the private form. No chat setup needed.'
  return response(
    content,
    [row(newButton(), manageButton(), expanded ? appLink('#new', 'Open on web') : helpButton())],
    card(title, colors.calendar, content),
  )
}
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
    toggle('Follow-up DMs', 'escalate', 'Standard follow-ups at 5 and 15 minutes.'),
    toggle('Allow phone alerts', 'phone', 'Off means Discord only.'),
  ])
}
function detailCard(planner, uid, reminder, heading = 'Reminder') {
  const local = clockInfo(reminder.due, reminder.zone)
  const due = reminder.due <= planner.clock()
  const status = heading === 'Reminder' ? (due ? 'Due' : 'Scheduled') : heading
  const deliveryInfo = [
    reminder.phone
      ? reminder.important
        ? 'Texts and calls if enabled'
        : 'Texts if enabled'
      : 'Discord only',
    reminder.persistent
      ? planner.member(uid).follow && planner.policy().limits.repeats
        ? cadence.get(reminder.persistent) + ' until done'
        : 'Persistent DMs paused'
      : reminder.escalate && planner.member(uid).follow && 'Follow-up DMs',
  ]
    .filter(Boolean)
    .join(' · ')
  const lines = [
    '**' + status + '**',
    title(reminder),
    '**' + local.date + '** · ' + local.clock + flag(reminder),
    (reminder.important ? 'Important · ' : '') + deliveryInfo,
  ]
  if (local.hint) lines.push(local.hint)
  const notices = []
  if (due && !reminder.state.dm) notices.push('Snooze to get another alert.')
  if (!planner.member(uid).enabled) notices.push('Delivery is paused. Use /setup to resume.')
  const restored = /restored|undone/.test(status)
  return response(
    [...lines, ...notices].join('\n'),
    actions(reminder, true, due),
    schedule(reminder, (restored ? '↶  ' : due ? '' : '✓  ') + status, {
      tone: restored ? colors.restored : due && !reminder.important ? colors.due : undefined,
      notices,
      footer: due && !reminder.state.dm ? undefined : deliveryInfo,
      next: true,
    }),
  )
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
      btn('Snooze', 'snooze:' + mark, due ? 1 : 2),
      btn('Reschedule', 'move:' + mark),
      jump(reminder),
      manager &&
        !due &&
        btn(reminder.persistent ? 'Change interval' : 'Repeat until done', 'persist:' + mark),
    ),
  ]
  if (!manager) a.push(row(menuButton(reminder)))
  if (manager)
    a.push(
      row(
        undoButton(reminder),
        !due && repeats && btn('Skip this one', 'skip:' + mark),
        btn(repeats ? 'Cancel series' : 'Cancel reminder', 'confirm:' + mark, 4),
        manageButton(),
        !reminder.undoUntil && appLink('#item=' + reminder.id, 'Edit on the web'),
      ),
    )
  return a
}
function delivery(reminder, kind) {
  const header =
    kind === 'nudge'
      ? 'Still due'
      : kind === 'again1'
        ? 'Still on your list · 5 min'
        : kind === 'again2'
          ? 'Last follow-up · 15 min'
          : reminder.important
            ? 'Important reminder'
            : 'Due now'
  return {
    embeds: [
      schedule(reminder, header, {
        tone: reminder.important ? colors.important : colors.due,
        next: true,
        footer: reminder.persistent ? cadence.get(reminder.persistent) + ' until done' : undefined,
      }),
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
  if (reminder.persistent)
    alerts.push(
      preferences.follow && limits.repeats
        ? cadence.get(reminder.persistent) + ' until done'
        : 'Persistent DMs paused',
    )
  else if (count) alerts.push(count === 1 ? 'Follow-up after 5 min' : 'Follow-ups after 5 & 15 min')
  if (reminder.phone && limits.phone && limits.sms && limits.allSms) alerts.push('Text if enabled')
  if (reminder.important && reminder.phone && limits.phone && limits.call && reminder.callAt) {
    alerts.push('Call if enabled and still open · ' + clockInfo(reminder.callAt, zone).clock)
  } else if (reminder.important) alerts.push('Calls off')
  if (alerts.length) lines.push(alerts.join(' · '))
  const notices = []
  if (!preferences.enabled) notices.push('**Delivery paused.** Resume it in /setup.')
  if (!preferences.zone) notices.push('Set your time zone in /setup for calendar reminders.')
  if (preferences.dmState === 'blocked')
    notices.push(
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
  return response(
    [...lines, ...notices].join('\n'),
    rows,
    schedule(reminder, '✓  ' + message, {
      zone,
      notices,
      footer: alerts.join('  ·  ') || undefined,
      tone: message === 'Snoozed' ? colors.calendar : undefined,
    }),
  )
}
function recentList(planner, uid, index) {
  const { items, page, pages, total } = planner.recent(uid, Number(index))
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
  return response(
    lines.join('\n'),
    [
      row(...buttons),
      row(
        page > 0 && btn('Previous', 'recent:' + (page - 1)),
        page + 1 < pages && btn('Next', 'recent:' + (page + 1)),
        manageButton(),
      ),
    ],
    agenda(items, { page, pages, total, removed: true, now: planner.clock() }),
  )
}
function privateList(planner, uid, page = 0, selection) {
  const items = selection?.items || planner.list(uid),
    maxPage = Math.max(Math.ceil(items.length / 4) - 1, 0)
  const pageId = (n) => (selection ? 'scope:' + selection.scope + ':' + n : 'list:' + n)
  const removed = planner.recentCount(uid)
  const recover = removed && btn('Recently removed (' + removed + ')', 'recent:0')
  page = Math.max(0, Math.min(maxPage, Number(page) || 0)) | 0
  if (!items.length)
    return response(
      removed
        ? '**No active reminders.**'
        : '**No reminders yet.** Use Apps → Remind me on any message.',
      [row(btn('New reminder', 'new', 1), recover, setupButton(), appLink())],
      card(
        'My reminders',
        colors.schedule,
        removed
          ? 'All clear. You can still restore recently removed reminders.'
          : 'Nothing scheduled. Choose **Apps → Remind me** on a message or start here.',
      ),
    )
  const slice = items.slice(4 * page, 4 * page + 4)
  const content = [
    '**' +
      (selection?.title || 'My reminders') +
      '** · ' +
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
      description: clip(repeatLabel(reminder.rule) + ' · ' + reminder.zone, 99),
    })
  }
  return response(
    content.join('\n'),
    [
      row({
        type: 3,
        custom_id: 'choose',
        placeholder: 'Choose a reminder to manage',
        options: list,
      }),
      ...(maxPage
        ? [
            row(
              page > 0 && btn('Previous', pageId(page - 1)),
              btn('Refresh', pageId(page)),
              page < maxPage && btn('Next', pageId(page + 1)),
            ),
          ]
        : []),
      row(
        btn('New', 'new', 1),
        btn('Today', 'today:0'),
        selection ? manageButton() : !maxPage && btn('Refresh', 'list:0'),
        appLink(),
        btn('Settings', 'setup'),
      ),
      ...(recover ? [row(recover)] : []),
    ],
    agenda(slice, {
      title: selection?.title,
      total: items.length,
      page,
      pages: maxPage + 1,
      now: planner.clock(),
      paused: !planner.member(uid).enabled,
    }),
  )
}
function setup(planner, uid) {
  const preferences = planner.member(uid)
  const follow = Math.min(preferences.follow, planner.policy().limits.repeats)
  const lines = [
    preferences.zone ? preferences.zone : 'Set your time zone with /timezone.',
    'Morning briefing · ' + (preferences.briefing ? preferences.briefing + ' AM' : 'Off'),
    'Follow-up DMs · ' + ['Off', '5 min', '5 & 15 min'][follow],
    planner.timeClient &&
      planner.policy().limits.ai &&
      'AI time help · ' + (preferences.timeHelp ? 'Automatic for time phrases' : 'Ask first'),
    !preferences.enabled && '**Delivery paused**',
  ]
  return response(
    lines.filter(Boolean).join('\n'),
    [
      row(newButton(), manageButton(), btn('Today', 'today:0')),
      row(btn('Chat', 'chat:menu'), btn('Phone alerts', 'ph'), testButton()),
      row(
        btn(
          preferences.enabled ? 'Pause all' : 'Resume all',
          preferences.enabled ? 'pause' : 'resume',
        ),
        helpButton(),
        appLink('#settings', 'Web settings'),
        link('Privacy', ORIGIN + '/privacy'),
      ),
    ],
    card(
      'Delivery settings',
      preferences.enabled ? colors.schedule : colors.due,
      lines.filter(Boolean).join('\n'),
    ),
  )
}
function draftResponse(planner, uid, draft, reason) {
  const token = planner.draft(uid, draft)
  return response(
    reason,
    [
      row(
        appLink('#draft=' + token, 'Pick date & time'),
        btn('Try another time', 'retry:' + token),
      ),
    ],
    card('Choose a time', colors.due, reason),
  )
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
  newButton,
  helpButton,
  commandHelp,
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
