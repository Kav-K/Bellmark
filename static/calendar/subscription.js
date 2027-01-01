// Never save the subscription link in localStorage, the page URL or a cookie.
// Fresh credentials are shown only in the pane that issued them.
function forgetFeed() {
  $('feed-url').value = ''
  $('feed-url').type = 'password'
  $('feed-apple').removeAttribute('href')
  visible('feed-key', false)
}
function drawFeed(url = '') {
  const sub = data?.subscription
  forgetFeed()
  visible('feed-active', !!sub)
  txt(
    'feed-active',
    sub
      ? (sub.titles ? 'Sharing times and titles' : 'Sharing times only') +
          ' · Active since ' +
          format(sub.created, { month: 'short', day: 'numeric', year: 'numeric' })
      : '',
  )
  $('feed-titles').checked = !!sub?.titles
  txt('feed-create', sub ? 'Replace link' : 'Create private link')
  visible('feed-revoke', !!sub)
  if (url && /^https:\/\/remind\.kaveenk\.com\/calendar\/[a-zA-Z0-9_-]{43}\.ics$/.test(url)) {
    $('feed-url').value = url
    $('feed-apple').href = url.replace('https:', 'webcal:')
    visible('feed-key', true)
    $('feed-copy').focus()
  }
}
async function setFeed(action) {
  const current = data
  const titles = $('feed-titles').checked
  const result = await api('subscription', {
    action,
    titles,
    confirm: true,
    revision: current.subscription?.revision,
  })
  if (data !== current) return
  changedSettings = false
  data.subscription = result.subscription
  drawFeed(view === 'settings' && currentSection === 'calendar' ? result.url : '')
  flash(
    action === 'revoke'
      ? 'Link revoked.'
      : 'Private link ready. Copy it before leaving this section.',
  )
}
on('feed-create', (e) => {
  if (!data.subscription) return run(e.currentTarget, () => setFeed('create'))
  notice(
    'Replace this subscription?',
    'The current link will stop refreshing. Add the new link to each calendar.',
    'Replace link',
    () => setFeed('rotate'),
  )
})
on('feed-revoke', () =>
  notice(
    'Revoke calendar access?',
    'Calendar apps can keep old events until you unsubscribe there. This link will stop working immediately.',
    'Revoke link',
    () => setFeed('revoke'),
  ),
)
on('feed-copy', async () => {
  const input = $('feed-url')
  if (!input.value) return
  try {
    await navigator.clipboard.writeText(input.value)
    flash('Subscription link copied.')
  } catch {
    input.type = 'text'
    input.focus()
    input.select()
    flash('Copy the selected link to your calendar.')
  }
})
window.addEventListener('pagehide', forgetFeed)
