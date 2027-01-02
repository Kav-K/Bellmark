'use strict'

// The installation package is signed separately from the server. Pin its
// complete bytes in the attested source and serve that same verified buffer.
// Never translate a URL or a caller-supplied name into a filesystem path.
const { createHash } = require('node:crypto')
const { readFileSync } = require('node:fs')
const { check } = require('../shared/validation')
const route = '/downloads/bellmark-1.0-2.apk'
const digest = '0cb67aab56542b0ddd36548a20846aa7a8f88747920bf75aec820b151a0c1f0a'
function installer(read = readFileSync) {
  let bytes
  try {
    const data = read('/opt/bellmark/downloads/' + digest + '.apk')
    if (data.length === 8917724 && createHash('sha256').update(data).digest('hex') === digest)
      bytes = data
  } catch {
    // A self-hosted instance without this package can still schedule reminders.
  }
  return (req, res) => {
    check(req.method === 'GET' || req.method === 'HEAD', 'Use GET.', 405)
    check(bytes, 'The Android download is temporarily unavailable.', 503)
    res.setHeader('Content-Type', 'application/vnd.android.package-archive')
    res.setHeader('Content-Disposition', 'attachment; filename="Bellmark-1.0-2.apk"')
    res.setHeader('Content-Length', String(bytes.length))
    res.setHeader('Cache-Control', 'public, max-age=86400, immutable, no-transform')
    res.setHeader('CDN-Cache-Control', 'public, max-age=86400')
    res.setHeader('Cloudflare-CDN-Cache-Control', 'public, max-age=86400')
    res.setHeader('ETag', '"' + digest + '"')
    res.end(req.method === 'HEAD' ? undefined : bytes)
  }
}
module.exports = { installer, route, digest }
