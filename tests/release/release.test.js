'use strict'

const { inspect, proof } = require('../../src/shared/runtime')

const { test } = require('node:test')
const assert = require('node:assert/strict')
const {
  mkdtempSync,
  writeFileSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} = require('node:fs')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
const sha = (b) => createHash('sha256').update(b).digest('hex')
test('release checks refuse changed, extra, missing and symlinked files or swapped receipts', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'bellmark-fixture-'))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const root = path.join(dir, 'app'),
    commit = 'a'.repeat(40),
    source = path.join(root, 'app.js')
  mkdirSync(root)
  const raw = JSON.stringify({
    schema: 1,
    repository: 'Kav-K/Bellmark',
    commit,
    files: { 'app.js': sha('ok') },
  })
  writeFileSync(source, 'ok')
  writeFileSync(path.join(root, 'release.json'), raw)
  const receipt = path.join(dir, 'receipt.json')
  writeFileSync(
    receipt,
    JSON.stringify({ commit, manifestSHA256: sha(raw), bundleSHA256: sha('test') }),
  )
  const a = inspect(root)
  assert.equal(proof(a, a, a, true, 'test').checked, true)
  for (const b of [
    null,
    { ...a, checkedAt: 1 },
    { ...a, bundleSHA256: sha('different') },
    { ...a, commit: 'b'.repeat(40) },
  ]) {
    assert.equal(proof(a, b, a, true, 'test').checked, false)
    assert.equal(proof(a, a, b, true, 'test').checked, false)
  }
  assert.equal(proof(a, a, a, false, 'test').checked, false)
  writeFileSync(source, 'changed')
  assert.throws(() => inspect(root))
  unlinkSync(source)
  assert.throws(() => inspect(root))
  symlinkSync(receipt, source)
  assert.throws(() => inspect(root))
  unlinkSync(source)
  writeFileSync(source, 'ok')
  const extra = path.join(root, 'untracked.js')
  writeFileSync(extra, 'extra')
  assert.throws(() => inspect(root))
  unlinkSync(extra)
  writeFileSync(receipt, '{}')
  assert.throws(() => inspect(root))
})
