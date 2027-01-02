'use strict'

const { textAllowed } = require('../reminders/limits')

// A model must never choose a delivery channel. A request to exclude even
// one paid channel takes precedence over the saved combined phone switch.
function discordOnly(message) {
  return /\b(?:(?:only (?:in |on |via )?)?(?:discord|dms?|push)(?: alerts?)? only|only (?:on |in |via )?(?:discord|dms?|push)|(?:no|without|skip|disable|avoid|turn off|don['’]?t|do not|never)(?: (?:any|me|the|a|send|use|my|via|by|automated|phone|sms|reminder))* (?:phone|texts?|texting|calls?|calling|sms|mobile|ring)(?: alerts?| messages?)?|(?:phone|calls?|texts?|sms)(?: alerts?)? off)\b/i.test(
    message,
  )
}

function stripChannel(message) {
  return message.replace(
    /[,; ]+((?:discord|dms?|push) only|(?:no|without) (?:phone alerts?|calls?|texts?|sms))$/i,
    '',
  )
}

// Return flags only. No number, contact profile or setting is stored in the
// conversation, sent to a model or copied into the reminder. The broker
// rechecks active consent, hours and limits when the reminder comes due.
async function phoneDefaults(p, uid, request) {
  if (!p.phoneProfile || !p.policy().limits.phone || !p.member(uid).enabled || discordOnly(request))
    return {}
  try {
    const contact = await p.phoneProfile(p.phoneRef(uid))
    const { limits } = p.policy()
    if (!contact?.verified || !limits.phone) return {}
    return {
      sms: !!(
        textAllowed(limits) &&
        contact.sms &&
        contact.smsAvailable &&
        !contact.smsPaused &&
        !contact.smsStopped
      ),
      calls: !!(limits.call && limits.allCall && contact.calls),
    }
  } catch {
    // A broker outage must not disable scheduling.
    return {}
  }
}

module.exports = { phoneDefaults, discordOnly, stripChannel }
