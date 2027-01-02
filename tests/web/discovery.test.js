'use strict'

// Check the actual release assets, including the headers applied before routing.
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { webRoot } = require('../support/web-root')
const { headers } = require('../../src/web/http')
const { createAssets } = require('../../src/web/assets')
const { ORIGIN } = require('../../src/shared/constants')
const serve = createAssets(webRoot)
function get(route, method = 'GET') {
  const map = new Map()
  let body
  const res = {
    setHeader: (k, v) => map.set(k, v),
    removeHeader: (k) => map.delete(k),
    getHeader: (k) => map.get(k),
    end: (data) => {
      body = data
    },
  }
  headers(res)
  serve({ method }, res, route)
  return { map, body }
}
test('the sitemap and share cards describe only the four public pages', () => {
  const paths = ['/', '/verify', '/privacy', '/terms']
  const xml = get('/sitemap.xml')
  assert.match(xml.map.get('Content-Type'), /^application\/xml/)
  assert.equal(xml.map.has('X-Robots-Tag'), false)
  assert.deepEqual(
    Array.from(xml.body.toString().matchAll(/<loc>([^<]+)<\/loc>/g), (m) => m[1]).sort(),
    paths.map((p) => ORIGIN + p).sort(),
  )
  const policy = get('/robots.txt').body.toString()
  assert.ok(policy.includes('Sitemap: ' + ORIGIN + '/sitemap.xml'))
  for (const p of ['/app', '/api/', '/owner/', '/admin', '/connect', '/signin', '/discord/'])
    assert.ok(policy.includes('Disallow: ' + p))
  const titles = new Set(),
    descriptions = new Set()
  for (const p of paths) {
    const { map, body } = get(p)
    assert.equal(map.has('X-Robots-Tag'), false)
    const html = body.toString().split('</head>')[0]
    const tags = new Map(
      Array.from(html.matchAll(/<meta\s+(?:name|property)="([^"]+)"\s+content="([^"]+)"/g), (m) => [
        m[1],
        m[2],
      ]),
    )
    assert.equal(html.match(/rel="canonical" href="([^"]+)"/)[1], ORIGIN + p)
    assert.equal(tags.get('og:url'), ORIGIN + p)
    assert.equal(tags.get('og:title'), html.match(/<title>([^<]+)<\/title>/)[1])
    assert.equal(tags.get('og:description'), tags.get('description'))
    titles.add(tags.get('og:title'))
    descriptions.add(tags.get('description'))
    assert.equal(tags.get('twitter:card'), 'summary_large_image')
    for (const key of ['title', 'description', 'image', 'image:alt']) {
      assert.ok(tags.get('og:' + key))
      assert.equal(tags.get('twitter:' + key), tags.get('og:' + key))
    }
    const image = new URL(tags.get('og:image'))
    assert.equal(image.origin, ORIGIN)
    const png = get(image.pathname)
    assert.equal(png.map.get('Content-Type'), 'image/png')
    assert.equal(png.map.has('X-Robots-Tag'), false)
    assert.equal(png.map.get('Cross-Origin-Resource-Policy'), 'cross-origin')
    assert.equal(get(image.pathname, 'HEAD').body, undefined)
    const fingerprint = createHash('sha256').update(png.body).digest('hex').slice(0, 12)
    assert.equal(image.pathname, '/bellmark-' + fingerprint + '.png')
    assert.equal(png.body.readUInt32BE(16), 1200)
    assert.equal(png.body.readUInt32BE(20), 630)
    assert.equal(tags.get('og:image:width'), '1200')
    assert.equal(tags.get('og:image:height'), '630')
    if (p === '/') {
      const site = JSON.parse(
        html.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)[1],
      )
      assert.equal(site.name, 'Bellmark')
      assert.equal(site.url, ORIGIN + '/')
      assert.equal(site.image, image.href)
    }
  }
  assert.equal(titles.size, paths.length)
  assert.equal(descriptions.size, paths.length)
})
test('private and unlisted assets keep their original access controls', () => {
  for (const route of ['/app', '/calendar.js']) {
    const { map } = get(route)
    assert.equal(map.get('X-Robots-Tag'), 'noindex, nofollow')
    assert.equal(map.get('Cross-Origin-Resource-Policy'), 'same-origin')
    assert.match(map.get('Cache-Control'), /no-store/)
  }
  assert.throws(() => get('/admin'), /Sign in/)
  assert.throws(() => get('/brand.png'), /Page not found/)
})

test('Public pages distinguish typed reminder texts from generic Discord message alerts', () => {
  for (const route of ['/', '/verify', '/privacy']) {
    const text = get(route)
      .body.toString()
      .replace(/<[^>]*>/g, ' ')
      .replace(/\s+/g, ' ')
    assert.match(text, /generic alert/i)
    assert.match(text, /links or phone numbers/i)
    assert.doesNotMatch(text, /include Discord links|receives the Discord jump link/i)
  }
})

test('owner shortcuts stay out of customer pages without removing account links', () => {
  for (const page of ['/', '/privacy', '/terms', '/app', '/verify']) {
    const html = get(page).body.toString()
    assert.doesNotMatch(html, /href=["']\/(?:admin|owner)\b/i)
    if (page === '/') assert.match(html, /href="\/signin"/)
  }
})

test('both phone downloads appear on the homepage and in Linked phones', () => {
  const { route, digest } = require('../../src/web/android')
  for (const page of ['/', '/app']) {
    const source = get(page).body.toString()
    assert.ok(source.includes('href="https://testflight.apple.com/join/HmuqtTEK"'))
    assert.ok(source.includes('href="' + route + '" download'))
  }
  assert.match(digest, /^[0-9a-f]{64}$/)
})
test('missing or altered Android packages never ship and other methods are rejected', () => {
  const { installer } = require('../../src/web/android')
  for (const read of [
    () => {
      throw new Error('unavailable')
    },
    () => Buffer.alloc(8917724, 1),
  ]) {
    const serve = installer(read)
    for (const method of ['GET', 'HEAD'])
      assert.throws(() => serve({ method }, {}), { status: 503 })
    assert.throws(() => serve({ method: 'POST' }, {}), { status: 405 })
  }
})
