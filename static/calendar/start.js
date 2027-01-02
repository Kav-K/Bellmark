// Resume a draft after sign-in and refresh only while the calendar is idle.
const validReturn =
  /^#(?:settings(?:\/(?:general|discord|texts(?:\/app)?|calls|devices|ai|account|calendar))?|phone|new|(?:draft|item)=[A-Za-z0-9_-]{22})$/
function rememberReturn(dest) {
  if (validReturn.test(dest))
    try {
      sessionStorage.setItem(
        'bellmark-return',
        JSON.stringify({ dest, until: Date.now() + 20 * MIN_MS }),
      )
    } catch {}
}
function isShortcut(dest) {
  return (
    validReturn.test(dest) && (dest === '#new' || dest === '#phone' || dest.startsWith('#settings'))
  )
}
function openShortcut(dest) {
  if (dest === smsTarget) {
    history.replaceState(null, '', '/app#settings/texts/app')
    return location.reload()
  }
  if (dest === '#new') {
    navigate('list', false)
    history.replaceState(null, '', '/app')
    if (data.preferences.installed) openForm()
    else flash('Add Bellmark to your Discord account to create reminders.')
    return
  }
  const section =
    dest === '#phone' ? (data.phone?.verified ? 'texts' : 'calls') : dest.split('/')[1] || 'general'
  navigate('settings', true, section)
}

// A link to a different section in the same tab does not reload the page.
// Keep an open reminder intact and let users cancel a settings change.
function followShortcut() {
  const dest = location.hash
  if (smsSheet && dest !== smsTarget) return location.reload()
  if (!isShortcut(dest)) return
  if (!data && dest === smsTarget && !smsSheet) return location.reload()
  if (!data) return rememberReturn(dest)
  if (data.suspended) return
  const busy = document.querySelector('dialog[open]')
  if (busy || (view === 'settings' && changedSettings)) {
    const previous =
      view === 'settings'
        ? '#settings' + (currentSection === 'general' ? '' : '/' + currentSection)
        : ''
    history.replaceState(null, '', '/app' + previous)
    if (busy) return
    return withSavedSettings(() => {
      if (data && !data.suspended) openShortcut(dest)
    })
  }
  openShortcut(dest)
}
window.addEventListener('hashchange', followShortcut)
async function start() {
  const result = new URL(location.href).searchParams.get('signin')
  const problem = {
    expired: 'Your sign-in expired. Start again below.',
    cancelled: 'Sign-in cancelled. You can start again.',
    deleted: 'Your schedule and account were removed.',
    invalid: 'Discord could not complete sign-in. Please retry.',
  }[result]
  let dest = location.hash
  // Discord redirects to /app after sign-in. Restore the narrow enrollment
  // view before making a request, so this sheet never fetches the agenda.
  if (!dest) {
    try {
      const target = JSON.parse(sessionStorage.getItem('bellmark-return'))
      if (target?.until > Date.now() && target.dest === smsTarget) dest = smsTarget
    } catch {}
  }
  smsSheet = dest === smsTarget
  if (smsSheet) {
    document.title = 'Set up texts — Bellmark'
    txt('loading', 'Opening text preferences…')
    document.querySelector('#login h1').textContent = 'Set up texts'
  }
  rememberReturn(dest)
  if (problem) history.replaceState(null, '', '/app')
  await refresh(true)
  if (!data) return login(problem)
  try {
    const d = JSON.parse(sessionStorage.getItem('bellmark-return'))
    if (!dest && d?.until > Date.now() && validReturn.test(d.dest)) dest = d.dest
    sessionStorage.removeItem('bellmark-return')
  } catch {}
  if (data.suspended) return
  if (smsSheet) {
    history.replaceState(null, '', '/app#settings/texts/app')
    return
  }
  setupNext = !data.preferences.zone
  if (isShortcut(dest)) return openShortcut(dest)
  navigate('list', false)
  if (dest.startsWith('#draft=')) {
    const token = dest.slice(7),
      draft = await api('draft', { token })
    const item = draft.nap ? data.items.find((i) => i.id === draft.nap.id) : null
    if (draft.nap && (!item || item.version !== draft.nap.version))
      throw Error('This reminder has already changed.')
    openForm({ token, draft, nap: !!draft.nap })
  } else if (dest.startsWith('#item=')) {
    const item = data.items.find((i) => i.id === dest.slice(6))
    if (item) openForm({ item })
  }
}
start().catch((e) => {
  if (!data) login('Unable to open your session. Please sign in again.')
  flash(e.message, true)
})
let syncing = false
async function updateIfIdle() {
  if (
    syncing ||
    !data ||
    document.hidden ||
    view !== 'list' ||
    document.querySelector('dialog[open]') ||
    Date.now() - lastSynced < 1500
  )
    return
  syncing = true
  try {
    await refresh()
  } catch {
    /* The next visibility change or refresh will retry. */
  } finally {
    syncing = false
  }
}
window.addEventListener('pageshow', (e) => {
  if (e.persisted) location.reload()
})
document.addEventListener('visibilitychange', updateIfIdle)
window.addEventListener('focus', updateIfIdle)
window.addEventListener('online', updateIfIdle)
setInterval(updateIfIdle, 45000)
