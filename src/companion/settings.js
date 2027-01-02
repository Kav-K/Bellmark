'use strict'

// The device never supplies a user, a broker reference, a destination for a
// test, or a spending policy. Only the verified web form may start SMS.
const { check, dict, validId } = require('../shared/validation')
const { same } = require('../shared/crypto')
const { textAllowed } = require('../reminders/limits')
const { NOTE_CONSENT, DETAIL_CONSENT } = require('../phone/policy')
const { verification, textDelivery } = require('../phone/setup')
const feeds = require('../web/subscription')

const contactFields = [
  'revision',
  'verified',
  'last',
  'until',
  'pending',
  'retryMs',
  'zone',
  'smsZone',
  'calls',
  'urgent',
  'extendedWait',
  'sms',
  'smsAvailable',
  'smsPending',
  'smsPaused',
  'smsStopped',
  'detailed',
  'notesRequested',
  'notesAvailable',
  'detailsAvailable',
]
function masked(profile) {
  if (!profile || !validId(profile.revision)) return null
  const contact = Object.fromEntries(contactFields.map((name) => [name, profile[name]]))
  if (!/^\d{4}$/.test(contact.last)) delete contact.last
  contact.recent = (profile.recent || [])
    .slice(0, 90)
    .map(({ kind, at, state, status, sample, signup }) => ({
      kind,
      at,
      state,
      status,
      sample,
      signup,
    }))
  return contact
}

function companionSettings(p, access, { tel, rate, network, publicPolicy, sendTest, forget }) {
  async function contact(uid) {
    try {
      return masked(await tel.profile(p.phoneRef(uid)))
    } catch {
      // The calendar, device list, push preferences and ordinary reminders
      // remain usable when the separate phone service is offline.
      return null
    }
  }
  function read(uid, phone) {
    const limits = publicPolicy()
    return {
      phone,
      limits: {
        verify: limits.phone && p.policy().limits.allVerify ? limits.verify : 0,
        call: limits.phone ? limits.call : 0,
        sms: limits.phone ? limits.sms : 0,
        repeats: limits.repeats,
        timeHelp: limits.timeHelp,
      },
      dmState: p.member(uid).dmState,
      devices: access.devices(uid),
      subscription: feeds.profile(p, uid),
    }
  }
  // Validate enrollment before accepting a new opt-in on a reminder. The
  // scheduler still checks consent, suppression, hours and budget at send time.
  async function eligible(uid, delivery, important) {
    dict(delivery, ['revision', 'confirm'])
    check(delivery.confirm === true && validId(delivery.revision), 'Choose phone alerts again.')
    const profile = await contact(uid)
    const limits = p.policy().limits
    check(
      profile?.verified &&
        same(profile.revision, delivery.revision) &&
        p.member(uid).enabled &&
        ((profile.sms && profile.smsAvailable && textAllowed(limits)) ||
          (important && profile.calls && limits.phone && limits.call && limits.allCall)),
      'Check the delivery options in Settings and try again.',
      409,
    )
  }
  async function change(req, device, panel, input) {
    const { uid } = device
    if (panel === 'calendar') return feeds.configure(p, uid, input)
    if (panel === 'disconnect') {
      check(device.id !== input?.id, 'Use Sign out for this phone.')
      access.revoke(uid, input)
      return {}
    }
    if (panel === 'erase') {
      dict(input, ['proof', 'confirm'])
      check(input.confirm === true, 'Confirm account deletion.')
      access.confirm(device, input.proof)
      await forget(uid)
      return { signedOut: true }
    }
    if (panel === 'discord') {
      dict(input, [])
      check(
        p.allow(uid, 'testdm') && p.allow(uid, 'testday'),
        'Please wait before testing DMs again.',
        429,
      )
      const response = await sendTest(uid)
      const state = typeof response === 'string' ? response : response.result
      check(state !== 'blocked', 'Allow direct messages from Bellmark in Discord first.', 409)
      check(state === 'sent', 'Discord could not confirm your message.', 503)
      return {}
    }
    rate(req, 'phone', 15)
    const ref = p.phoneRef(uid)
    const member = p.member(uid)
    const limits = p.policy().limits
    const revision = input?.revision
    check(validId(revision), 'Refresh your phone settings first.')
    const state = { ref, revision }
    switch (panel) {
      case 'code':
      case 'verify': {
        const { revision: _, ...fields } = input
        const tag = () => {
          rate(req, 'phone-code', 4)
          return network(req)
        }
        const response = await verification(p, uid, tel, panel, fields, tag, revision)
        return { uncertain: !!response.uncertain }
      }
      case 'remove':
        dict(input, ['revision', 'confirm'])
        check(input.confirm === true, 'Confirm phone removal.')
        await tel.remove(ref, revision)
        break
      case 'calls': {
        dict(input, ['revision', 'calls', 'urgent', 'extendedWait', 'confirm'])
        const { calls, urgent, extendedWait, confirm } = input
        check(
          typeof calls === 'boolean' &&
            typeof urgent === 'boolean' &&
            typeof extendedWait === 'boolean',
        )
        check(calls ? confirm === true : !urgent && !extendedWait, 'Confirm your call settings.')
        check(
          !calls ||
            (member.enabled && member.zone && limits.phone && limits.call && limits.allCall),
          'Calling is paused. Check your delivery settings.',
          409,
        )
        await tel.consent({
          ...state,
          calls,
          urgent,
          extendedWait,
          confirm,
          zone: member.zone,
          keepTextZone: true,
        })
        break
      }
      case 'sample': {
        dict(input, ['revision', 'confirm'])
        check(input.confirm === true, 'Confirm one test call.')
        check(
          member.enabled && member.zone && limits.phone && limits.call && limits.allCall,
          'Calling is paused. Check your delivery settings.',
          409,
        )
        check(p.allow(uid, 'phone_test'), 'Please wait before testing again.', 429)
        const { state: result } = await tel.sample({
          ...state,
          kind: 'call',
          limits,
          confirm: true,
        })
        check(
          ['accepted', 'sent', 'uncertain'].includes(result),
          'The test call wasn’t confirmed. Check recent phone activity before retrying.',
          503,
        )
        return { uncertain: result === 'uncertain' }
      }
      case 'delivery':
        await textDelivery(p, uid, tel, input)
        break
      case 'format': {
        dict(input, ['revision', 'mode', 'confirm'])
        const { mode, confirm } = input
        check(['private', 'notes', 'details'].includes(mode))
        const details =
          mode === 'private' ? false : mode === 'notes' ? NOTE_CONSENT : DETAIL_CONSENT
        check(!details || confirm === true, 'Confirm sharing reminder details by text.')
        check(
          !details || (member.enabled && member.zone && textAllowed(limits)),
          'Text reminders are paused.',
          409,
        )
        await tel.format({ ...state, details, confirm })
        break
      }
      case 'unsubscribe':
        dict(input, ['revision', 'confirm'])
        check(input.confirm === true, 'Confirm unsubscribing from texts.')
        await tel.texts({ ...state, enabled: false })
        break
      case 'phoneZone':
        dict(input, ['revision', 'confirm'])
        check(input.confirm === true && member.zone, 'Confirm your local time zone.')
        await tel.zone({ ...state, zone: member.zone })
        break
      default:
        check(false, 'Choose a setting.')
    }
    return {}
  }
  return { read, contact, change, eligible }
}
module.exports = { companionSettings }
