'use strict'

// All phone surfaces are ephemeral. New SMS agreements stay on the registered
// web form. Discord only manages delivery under a current subscription.
const { row, btn, link, label, field, modal, response, rel, setupButton } = require('./components')
const { ORIGIN } = require('../shared/constants')
const { textAllowed } = require('../reminders/limits')
const { colors, card } = require('./embeds')

const openPhone = () => btn('Phone alerts', 'ph')
const web = (name = 'Use website') => link(name, ORIGIN + '/app#phone')
const privacy = () => link('Privacy', ORIGIN + '/privacy')
const box = (name, id, description) =>
  label(name, { type: 23, custom_id: id, default: false }, description)
function prompt(action, issue, zone) {
  switch (action) {
    case 'timezone':
      return modal('Your time zone', issue('zone'), [
        label(
          'City or time zone',
          field('city', 'Toronto or America/Los_Angeles', 65, true),
          'Sets the local time for new reminders and phone alerts.',
        ),
      ])
    case 'number':
      return modal('Verify your phone', issue('request'), [
        label(
          'US or Canadian mobile number',
          field('mobile', 'Your own number', 24, true),
          'Discord processes this form. Use the website to keep your number off Discord.',
        ),
        box(
          'Call me with a code',
          'owned',
          'This is my number. I request one automated Bellmark call now. Rates may apply.',
        ),
      ])
    case 'digits':
      return modal('Verify your phone', issue('verify'), [
        label(
          'Six digits from the Bellmark call',
          { ...field('digits', '6 digits', 6, true), min_length: 6 },
          'Only enter a Bellmark phone code here. Discord processes this form. Never enter a login code.',
        ),
      ])
    case 'calls':
      return modal('Important calls', issue('enable'), [
        box(
          'Turn on automated calls',
          'calls',
          'Call my verified number for important reminders I haven’t marked done. Rates may apply.',
        ),
        {
          type: 10,
          content:
            'Weekdays 9 AM–9 PM · Weekends 10 AM–6 PM\n' + zone + ' · Turn off anytime in /phone.',
        },
      ])
    default:
      return null
  }
}

function phoneCard({ person: s, member, limits: l, issue, action, hint }) {
  const button = (label, act, style = 2) => btn(label, issue(act), style)
  const show = (lines, ...rows) => {
    const [heading, ...info] = lines
    const danger = action === 'forget' || action === 'unsubscribe'
    return response(
      [hint, ...lines].filter(Boolean).join('\n'),
      rows,
      card(
        heading.replaceAll('**', ''),
        danger ? colors.cancel : colors.calendar,
        [hint, ...info].filter(Boolean).join('\n'),
      ),
    )
  }
  const back = () => btn('Back', 'ph')
  const limited = !member.enabled
    ? 'All reminders paused · Resume in /setup.'
    : !l.phone
      ? 'Phone delivery is paused.'
      : ''
  if (action === 'forget' && s.verified)
    return show(
      [
        '**Remove phone ending in ' + s.last + '?**',
        'Calls and texts will stop. To add it again, verify it first.',
      ],
      row(button('Remove phone', 'remove', 4), back()),
    )
  if (action === 'unsubscribe' && (s.sms || s.smsPaused || s.smsPending))
    return show(
      [
        '**End your SMS subscription?**',
        'You’ll need to sign up on the website to get texts again. Calls stay as they are.',
      ],
      row(button('Unsubscribe', 'end', 4), back()),
    )
  if (!member.zone)
    return show(
      ['**Phone alerts**', 'Set your time zone for calling hours.'],
      row(button('Set time zone', 'timezone', 1), web(), setupButton()),
    )
  if (!s.verified) {
    const available = l.phone && l.verify && l.allVerify
    const code = !!s.pending && !!available
    return show(
      [
        code ? '**Enter your Bellmark code**' : '**Phone alerts**',
        code
          ? 'Six digits · Expires ' + rel(s.pending)
          : available
            ? 'Verify your US or Canadian number with one call.'
            : 'Verification is paused.',
        available && 'Discord processes the number and code you enter here.',
      ],
      row(
        code && button('Enter code', 'digits', 1),
        available && button(code ? 'Try another call' : 'Add number', 'number', code ? 2 : 1),
        web(),
      ),
      row(setupButton(), privacy()),
    )
  }
  const title = '**Phone · •••• ' + s.last + '**'
  const subscribed = s.sms || s.smsPaused
  if (action === 'more') {
    return show(
      [
        title,
        'Verification expires ' + rel(s.until) + '.',
        subscribed && 'SMS · 8 AM–9 PM · ' + s.smsZone,
        s.calls &&
          (s.urgent
            ? 'Calls · Any time'
            : 'Calls · Weekdays 9 AM–9 PM, weekends 10 AM–6 PM · ' + s.zone),
        s.calls && s.extendedWait && 'Busy lines · Wait up to 75 minutes',
        'Change message content and calling hours on the website.',
      ],
      row(back(), web('Web settings'), privacy()),
      row(
        (subscribed || s.smsPending) && button('Unsubscribe SMS', 'unsubscribe'),
        button('Remove phone', 'forget'),
      ),
    )
  }
  const texts = member.enabled && s.smsAvailable && textAllowed(l)
  const calls = member.enabled && l.phone && l.call && l.allCall
  const smsStatus = s.smsPending
    ? 'Confirming'
    : s.smsPaused
      ? 'Paused'
      : s.sms
        ? texts
          ? 'On'
          : 'Unavailable'
        : s.smsStopped
          ? 'Opted out'
          : 'Off'
  const callStatus = s.calls ? (calls ? (s.urgent ? 'On · Any time' : 'On') : 'Unavailable') : 'Off'
  const callDelay = member.callDelay ? 'after ' + member.callDelay + ' min' : 'when due'
  return show(
    [
      title,
      'SMS · ' +
        smsStatus +
        (subscribed
          ? s.detailed
            ? s.notesRequested
              ? ' · Note & time'
              : ' · Details'
            : ' · Generic'
          : ''),
      'Important calls · ' + callStatus + (s.calls && calls ? ' · ' + callDelay : ''),
      limited,
      !limited && s.smsPaused && !texts && 'SMS delivery is unavailable.',
      !limited &&
        !subscribed &&
        !s.smsPending &&
        texts &&
        (s.smsStopped
          ? 'Reply START to the sender, then sign up on the website.'
          : 'First SMS signup is on the website.'),
    ],
    row(
      s.sms
        ? button('Pause SMS', 'pause')
        : s.smsPaused
          ? texts && button('Resume SMS', 'resume', 1)
          : !s.smsPending && texts && web('Sign up for SMS'),
      s.calls ? button('Turn off calls', 'disable') : calls && button('Turn on calls', 'calls', 1),
      button('More', 'more'),
    ),
    row(btn('Refresh', 'ph'), setupButton()),
  )
}

module.exports = { phoneCard, prompt, openPhone }
