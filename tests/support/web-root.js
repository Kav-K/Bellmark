'use strict'
// Exercise exactly the calendar bundle and embedded consent examples shipped by the release.
const path = require('node:path')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { execFileSync } = require('node:child_process')
const { after } = require('node:test')
const webRoot = mkdtempSync(path.join(tmpdir(), 'bellmark-web-'))
after(() => rmSync(webRoot, { recursive: true, force: true }))
execFileSync('python3', ['-B', path.resolve(__dirname, '../../tools/assets.py'), webRoot])
module.exports = { webRoot }
