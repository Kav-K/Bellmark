'use strict'

// Phone forms never become reminder drafts. Bind each action to this actor,
// session and broker revision. The broker checks the revision again where it
// writes. A discarded or expired form contains no number, code or account ID.
const { phoneCard, prompt, openPhone } = require('./phone-cards')
const { response, row, values } = require('./components')
const { verification, textDelivery } = require('../phone/setup')
const { id, same, vault } = require('../shared/crypto')
const { MIN } = require('../shared/constants')
const { check, Problem, validId } = require('../shared/validation')

const submissions = new Set(['request', 'verify', 'enable', 'zone'])
const buttons = new Set([
  'timezone',
  'number',
  'digits',
  'calls',
  'pause',
  'resume',
  'disable',
  'more',
  'forget',
  'remove',
  'unsubscribe',
  'end',
])
const expired = 'This phone control expired. Open /phone again.'
function createPhoneControls(p, tel, key) {
  const storage = vault(key)
  return function controls(uid, data, type) {
    const retry = (msg) => response(msg, [row(openPhone())])
    const session = p.access.sessionVersion(uid)
    const ref = p.phoneRef(uid)
    function account() {
      p.access.guard(uid)
      const member = p.member(uid)
      check(
        session === p.access.sessionVersion(uid) && member.installed,
        'Reopen /phone with your installed account.',
        403,
      )
      return member
    }
    const member = account()
    const signature = (prefix, person) =>
      storage
        .tag('phone-control', JSON.stringify([uid, session, person.zone, person.enabled, prefix]))
        .slice(0, 22)
    const issuer = (revision, person) => (action) => {
      check(validId(revision))
      const prefix = ['ph', action, revision, p.clock().toString(36), id(9)].join(':')
      return prefix + ':' + signature(prefix, person)
    }
    let action = 'view',
      revision,
      fields
    if (type !== 2 && !(type === 3 && data.custom_id === 'ph')) {
      const token = String(data.custom_id)
      const parts = token.split(':')
      const stamp = parseInt(parts[3], 36)
      action = parts[1]
      revision = parts[2]
      if (
        parts.length !== 6 ||
        !validId(revision) ||
        !Number.isSafeInteger(stamp) ||
        stamp > p.clock() ||
        p.clock() - stamp >= 10 * MIN ||
        !(type === 3 ? buttons : submissions).has(action) ||
        !same(parts[5], signature(parts.slice(0, 5).join(':'), member))
      )
        return retry(expired)
      if (type === 3) {
        // A user can close and reopen a form. Only the submission is spent.
        const next = prompt(action, issuer(revision, member), member.zone)
        if (next) return next
      } else {
        fields = values(data.components)
        data.components = []
      }
      if (!p.claim('phone-control/' + token)) return retry(expired)
    }
    // Acknowledge the private interaction before any local socket or carrier
    // work. If Discord rejects the acknowledgement no request is sent.
    return {
      type: 5,
      data: { flags: 64 },
      finish: async () => {
        let hint
        try {
          const current = account()
          check(member.zone === current.zone && member.enabled === current.enabled, expired)
          const limits = p.policy().limits
          const binding = { ref, revision }
          switch (action) {
            case 'zone':
              check(!current.zone, expired)
              p.preferences(uid, { zone: fields.city })
              break
            case 'request': {
              const result = await verification(
                p,
                uid,
                tel,
                'code',
                { number: fields.mobile, channel: 'voice', confirm: fields.owned === true },
                () => storage.tag('discord-phone-rate', uid),
                revision,
              )
              if (result.uncertain) hint = 'The carrier hasn’t confirmed the call yet.'
              break
            }
            case 'verify':
              await verification(p, uid, tel, 'verify', { code: fields.digits }, null, revision)
              hint = '**Verified.** Choose your alerts.'
              break
            case 'pause':
            case 'resume':
              await textDelivery(p, uid, tel, { paused: action === 'pause', revision })
              break
            case 'enable':
            case 'disable': {
              const calls = action === 'enable'
              if (calls) {
                check(
                  current.enabled && limits.phone && limits.call && limits.allCall,
                  'Calling is paused.',
                )
                check(fields.calls === true, 'Calls stay off until you check the box.')
              }
              await tel.consent({
                ...binding,
                zone: current.zone,
                calls,
                confirm: calls,
                keepTextZone: true,
              })
              break
            }
            case 'end':
              await tel.texts({ ...binding, enabled: false })
              hint = 'Unsubscribed from SMS.'
              break
            case 'remove':
              await tel.remove(ref, revision)
              hint = 'Number removed. Phone alerts are off.'
              break
          }
        } catch (e) {
          hint =
            e instanceof Problem ? e.message : 'Couldn’t confirm the change. Check your settings.'
          if (!(e instanceof Problem)) p.inc('phone_control_error')
        } finally {
          fields = null
        }
        try {
          account()
          const person = await tel.profile(ref)
          const latest = account()
          return phoneCard({
            person,
            member: latest,
            limits: p.policy().limits,
            issue: issuer(person.revision, latest),
            action,
            hint,
          })
        } catch {
          return retry('Couldn’t refresh phone settings. Check /phone before trying again.')
        }
      },
    }
  }
}
module.exports = { createPhoneControls }
