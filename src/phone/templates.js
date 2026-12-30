'use strict'

// Only fixed, content-free templates can reach the provider. Never pass a note or jump link here.

const { check } = require('../shared/validation')

function bodyFor(kind, code, channel = 'sms', test = false) {
  if (kind === 'verify') {
    check(/^\d{6}$/.test(code))
    if (channel === 'voice') {
      const names = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine']
      const digits = [...code].map((d) => names[+d])
      const say = (s) => '<Say language="en-US" voice="woman">' + s + '</Say>'
      const pause = '<Pause length="1"/>'
      const triplets =
        say(digits.slice(0, 3).join(', ') + '.') + pause + say(digits.slice(3).join(', ') + '.')
      return (
        '<Response>' +
        say('This is Bellmark. Your verification code is.') +
        triplets +
        pause +
        say('Again.') +
        triplets +
        say('Enter this code only on Bellmark. Goodbye.') +
        '<Hangup/></Response>'
      )
    }
    return (
      'Bellmark: ' +
      code +
      ' is your phone verification code. Expires in 5 minutes. Never share it. Reply STOP to unsubscribe.'
    )
  }
  if (test && kind === 'sms')
    return 'Bellmark: This is the one-time reminder test you requested. Your text alerts can reach this phone. Reply STOP to unsubscribe.'
  if (test && kind === 'call')
    return '<Response><Say language="en-US" voice="woman">This is Bellmark. This is the one-time important reminder test you requested. Your phone can receive Bellmark calls. Goodbye.</Say><Hangup/></Response>'
  if (kind === 'sms')
    return 'Bellmark by Kaveen: Your personal reminder is due. Open Discord to view it. Reply HELP for help or STOP to unsubscribe.'
  check(kind === 'call')
  return '<Response><Say language="en-US" voice="woman">This is Bellmark, calling with an important reminder you requested. Please check your private Discord messages. To stop these calls, turn off phone alerts at remind dot kaveen k dot com. Goodbye.</Say><Hangup/></Response>'
}

module.exports = { bodyFor }
