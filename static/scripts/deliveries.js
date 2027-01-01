'use strict'
function ownerHistory({ $, tag, network, monitor, text, date }) {
  const section = $('delivery')
  if (!section) return { paint() {} }
  const history = $('history'),
    filter = $('delivery-filter'),
    kind = $('delivery-kind')
  const names = {
    dm: 'Discord',
    nudge: 'Persistent',
    again1: 'First follow-up',
    again2: 'Second follow-up',
    sms: 'Text',
    call: 'Call',
    briefing: 'Briefing',
    push: 'App',
  }
  const states = {
    sent: 'Sent',
    accepted: 'Accepted',
    blocked: 'Blocked',
    expired: 'Expired',
    limit: 'Limit reached',
    missed: 'Window missed',
    off: 'Turned off',
    paused: 'Paused',
    quiet: 'Quiet hours',
    unverified: 'Unverified',
    failed: 'Failed',
    uncertain: 'Unconfirmed',
    busy: 'Busy',
    completed: 'Completed',
    delivered: 'Delivered',
    undelivered: 'Undelivered',
    canceled: 'Canceled',
    'no-answer': 'No answer',
    queued: 'Queued',
    'in-progress': 'In progress',
    ringing: 'Ringing',
    scheduled: 'Scheduled',
    sending: 'Sending',
  }
  let entries = [],
    pages = [0],
    request = 0,
    signature = '',
    more = false
  const issues = () =>
    entries
      .filter((r) => r.outcome === 'issue' && !r.reviewed)
      .map(({ seq, changed }) => ({ seq, changed }))
  const link = $('delivery-link')
  function totals(s) {
    const stat = [s.unreviewed, s.failed, s.sent, s.pending, s.total, s.latest].join('|')
    if (stat === signature) return
    signature = stat
    section.hidden = false
    text(
      'delivery-summary',
      s.sent +
        ' sent  ·  ' +
        s.pending +
        ' pending  ·  ' +
        s.failed +
        ' ' +
        (s.failed === 1 ? 'issue' : 'issues') +
        '  ·  ' +
        (s.total - s.sent - s.pending - s.failed) +
        ' skipped',
    )
    section.dataset.issue = s.unreviewed ? 'yes' : 'no'
    text(
      'delivery-alert',
      s.unreviewed
        ? s.unreviewed +
            ' to review  ·  ' +
            s.byChannel.map((r) => (names[r.kind] || r.kind) + ' ' + r.n).join('  ·  ')
        : 'No open alerts',
    )
  }
  async function read(review) {
    if (!history.open || monitor || section.hidden) return
    const thisRequest = ++request
    $('delivery-read').disabled = $('delivery-back').disabled = $('delivery-next').disabled = true
    const page = pages.length
    try {
      const data = await network('/api/owner/deliveries', {
        kind: kind.value,
        filter: filter.value,
        before: pages.at(-1),
        review,
      })
      if (thisRequest !== request) return
      totals(data.summary)
      entries = data.entries
      more = data.more
      const list = $('delivery-list')
      list.replaceChildren()
      for (const r of entries) {
        const item = tag('li')
        item.dataset.severity = r.reviewed ? 'seen' : r.outcome
        item.append(
          tag('span', names[r.kind] || r.kind),
          tag(
            'span',
            r.kind === 'push' && r.state === 'sent'
              ? 'Provider accepted'
              : states[r.state] || r.state,
          ),
          tag('time', date(r.at)),
        )
        const delay = Math.round((r.at - r.due) / 1000)
        item.append(
          tag(
            'small',
            [
              delay > 2 ? '+' + delay + 's' : null,
              r.tries > 1 ? r.tries + ' attempts' : null,
              r.reviewed ? 'Reviewed' : null,
            ]
              .filter(Boolean)
              .join(' · '),
          ),
        )
        list.append(item)
      }
      text(
        'delivery-status',
        !entries.length
          ? 'No matching deliveries.'
          : review
            ? 'Reviewed. Notifications were left unchanged.'
            : '',
      )
      text('delivery-page', 'Page ' + page)
      $('delivery-back').disabled = page <= 1
      $('delivery-next').disabled = !more
      $('delivery-read').hidden = !issues().length
      $('delivery-read').disabled = false
    } catch {
      if (request === thisRequest) {
        $('delivery-list').replaceChildren()
        text('delivery-status', 'Couldn’t refresh the history. Try refreshing this page.')
      }
    }
  }
  function reset() {
    pages = [0]
    read()
  }
  if (!monitor) {
    link.onclick = (e) => {
      e.preventDefault()
      filter.value = section.dataset.issue === 'yes' ? 'new' : 'all'
      kind.value = 'all'
      history.open = true
      reset()
      history.scrollIntoView({ block: 'nearest' })
    }
    history.hidden = false
    history.ontoggle = () => {
      if (history.open) reset()
      else {
        request++
        entries = []
        $('delivery-list').replaceChildren()
      }
    }
    kind.onchange = filter.onchange = reset
    $('delivery-back').onclick = () => {
      if (pages.length > 1) pages.pop()
      read()
    }
    $('delivery-next').onclick = () => {
      if (more && entries.length) pages.push(entries.at(-1).seq)
      read()
    }
    $('delivery-read').onclick = () => {
      const review = issues()
      if (review.length) {
        if (filter.value === 'new') pages = [0]
        read(review)
      }
    }
    if (location.hash === '#history') {
      history.open = true
    }
  }
  return {
    paint(s) {
      if (!s) {
        section.hidden = true
        signature = ''
        return
      }
      totals(s)
      if (!monitor && history.open) read()
    },
  }
}
