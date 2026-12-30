'use strict'

// The installer verifies GitHub's attestation before writing a root-owned
// receipt outside the immutable release. All three processes measure their own
// actual current directory, never the moving "current" symlink.
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const digest = (b) => createHash('sha256').update(b).digest('hex')
const sha256 = (s) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
function ensure(ok) {
  if (!ok) throw Error('Invalid release measurement')
}
function inspect(root) {
  const manifest = fs.readFileSync(path.join(root, 'release.json'))
  const meta = JSON.parse(manifest),
    receipt = JSON.parse(fs.readFileSync(path.join(root, '..', 'receipt.json')))
  ensure(
    /^[0-9a-f]{40}$/.test(meta.commit) &&
      meta.commit === receipt.commit &&
      sha256(receipt.bundleSHA256),
  )
  ensure(
    meta.schema === 1 &&
      receipt.manifestSHA256 === digest(manifest) &&
      meta.repository === 'Kav-K/Bellmark',
  )
  const list = {}
  function walk(relative) {
    for (const item of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
      const name = relative ? relative + '/' + item.name : item.name
      if (item.isDirectory()) {
        walk(name)
        continue
      }
      ensure(item.isFile())
      if (name === 'release.json') continue
      const value = digest(fs.readFileSync(path.join(root, name)))
      ensure(Object.hasOwn(meta.files, name) && meta.files[name] === value)
      list[name] = value
    }
  }
  walk('')
  const count = Object.keys(list).length
  ensure(count === Object.keys(meta.files).length && count > 0)
  return Object.freeze({
    checked: true,
    commit: meta.commit,
    repository: meta.repository,
    files: count,
    manifestSHA256: digest(manifest),
    bundleSHA256: receipt.bundleSHA256,
    checkedAt: Date.now(),
  })
}
function observe(root = path.resolve(__dirname, '../..')) {
  // Re-check pinned bytes periodically even if nobody loads /verify.
  let measurement = inspect(root)
  const timer = setInterval(
    () => {
      try {
        const fresh = inspect(root)
        ensure(
          fresh.manifestSHA256 === measurement.manifestSHA256 &&
            fresh.bundleSHA256 === measurement.bundleSHA256,
        )
        measurement = fresh
      } catch {
        measurement = { checked: false }
        console.error('Release integrity check failed.')
        process.exit(1)
      }
    },
    5 * 60 * 1000,
  )
  timer.unref()
  return () => measurement
}
function proof(main, phone, time, connected, challenge) {
  const live = (m) =>
    m?.checked && m.checkedAt <= Date.now() && Date.now() - m.checkedAt < 7 * 60 * 1000
  const checked = !!(
    live(main) &&
    live(phone) &&
    live(time) &&
    main.commit === time.commit &&
    main.manifestSHA256 === time.manifestSHA256 &&
    main.bundleSHA256 === time.bundleSHA256 &&
    connected &&
    main.commit === phone.commit &&
    main.manifestSHA256 === phone.manifestSHA256 &&
    main.bundleSHA256 === phone.bundleSHA256
  )
  const out = {
    schema: 1,
    repository: 'Kav-K/Bellmark',
    checked,
    gateway: !!connected,
    challenge: challenge || null,
  }
  if (live(main))
    Object.assign(out, {
      commit: main.commit,
      bundleSHA256: main.bundleSHA256,
      manifestSHA256: main.manifestSHA256,
      files: main.files,
      webAndBotCheckedAt: main.checkedAt,
    })
  if (live(phone))
    Object.assign(out, { phoneCommit: phone.commit, phoneCheckedAt: phone.checkedAt })
  if (live(time)) Object.assign(out, { timeCommit: time.commit, timeCheckedAt: time.checkedAt })
  return out
}

module.exports = { inspect, observe, proof }
