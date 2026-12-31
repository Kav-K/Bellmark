// DOM helpers, shared state, localized dates and the authenticated JSON client.
'use strict'
const $ = (id) => document.getElementById(id)
const on = (id, callback) => $(id).addEventListener('click', callback)
const visible = (id, yes) => ($(id).hidden = !yes)
const txt = (id, s) => {
  const el = $(id)
  if (el.textContent !== s) el.textContent = s
}
const node = (tag, cls, content) => {
  const el = document.createElement(tag)
  if (cls) el.className = cls
  if (content != null) el.textContent = content
  return el
}
function button(label, fn, cls = 'border-button') {
  const b = node('button', cls, label)
  b.type = 'button'
  b.addEventListener('click', fn)
  return b
}
const local = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
const choices = [
  ...new Set([
    local,
    'UTC',
    'America/Toronto',
    'America/Vancouver',
    'America/New_York',
    'Asia/Kolkata',
    ...(Intl.supportedValuesOf?.('timeZone') || []),
  ]),
]
for (const z of choices)
  for (const field of ['tz', 'welcome-zone'])
    $(field).add(new Option(z.replaceAll('_', ' ') + (z === local ? ' · This device' : ''), z))
let data = null,
  currentMonth,
  chosen = '',
  working = null,
  noticeTimer,
  previewTimer,
  previewID = 0,
  loadID = 0,
  lastSynced = 0,
  view = 'list'
const tz = () => data?.preferences?.zone || local
const pad = (n) => String(n).padStart(2, '0')
function format(ms, opts, t = tz()) {
  return new Intl.DateTimeFormat('en-US', { timeZone: t, ...opts }).format(new Date(ms))
}
function parts(ms) {
  const d = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: tz(),
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(ms))
      .map((x) => [x.type, x.value]),
  )
  return { day: d.year + '-' + d.month + '-' + d.day, time: d.hour + ':' + d.minute }
}
function showSeconds(at) {
  return Math.abs(at - Date.now()) < 120000 && new Date(at).getUTCSeconds() !== 0
}
function dateTitle(day) {
  return format(
    day + 'T12:00:00Z',
    { weekday: 'short', month: 'long', day: 'numeric', year: 'numeric' },
    'UTC',
  )
}
function flash(message, bad = false, edited) {
  clearTimeout(noticeTimer)
  const toast = $('toast')
  toast.replaceChildren(node('span', '', message))
  const remaining = (edited?.undoUntil || 0) - Date.now()
  if (remaining > 0) toast.append(undoControl(edited, 'Undo'))
  toast.classList.toggle('bad', bad)
  visible('toast', true)
  syncUndoButtons()
  noticeTimer = setTimeout(
    () => {
      visible('toast', false)
      toast.replaceChildren()
      syncUndoButtons()
    },
    remaining > 0 ? Math.min(10000, remaining) : bad ? 8500 : 4600,
  )
}
async function api(route, body) {
  const res = await fetch('/api/' + route, {
    method: body === undefined ? 'GET' : 'POST',
    cache: 'no-store',
    credentials: 'same-origin',
    headers:
      body === undefined
        ? {}
        : { 'Content-Type': 'application/json', 'X-Bellmark-CSRF': data?.csrf || '' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(18000),
  })
  const doc = await res.json().catch(() => null)
  if (res.status === 401) {
    for (const d of document.querySelectorAll('dialog[open]')) d.close()
    login('Sign in again to reopen your reminders.')
  }
  if (!res.ok || !doc) throw Error(doc?.error || 'Couldn’t reach Bellmark. Try again in a moment.')
  return doc
}
async function run(el, fn) {
  if (el?.disabled) return
  if (el) el.disabled = true
  try {
    await fn()
  } catch (e) {
    const msg = ['AbortError', 'TimeoutError', 'TypeError'].includes(e.name)
      ? 'Connection interrupted. Refresh to check whether the action completed.'
      : e.message
    if ($('compose').open) {
      visible('form-error', true)
      txt('form-error', msg)
    } else flash(msg, true)
  } finally {
    if (el) el.disabled = false
  }
}
function submit(id, fn) {
  $(id).onsubmit = (e) => {
    e.preventDefault()
    run(e.submitter || $(id).querySelector('button'), fn)
  }
}
function notice(title, detail, action, fn) {
  txt('confirm-title', title)
  txt('confirm-detail', detail)
  txt('confirm', action)
  $('confirm').onclick = () => {
    $('confirmation').close()
    run(null, fn)
  }
  $('confirmation').showModal()
}
