'use strict'

// Serve only explicit public and authenticated routes. Read assets once at startup.

const { check } = require('../shared/validation')

const fs = require('node:fs'),
  path = require('node:path')
const publicAssets = {
  '/verify': 'verify.html',
  '/verify.js': 'verify.js',
  '/': 'index.html',
  '/app': 'calendar.html',
  '/privacy': 'privacy.html',
  '/terms': 'terms.html',
  '/site.css': 'site.css',
  '/calendar.js': 'calendar.js',
  '/site.js': 'site.js',
  '/bell.svg': 'bell.svg',
  '/admin': 'owner.html',
  '/admin/limits.js': 'limits.js',
  '/admin/limits.css': 'limits.css',
  '/DM-Sans-OFL.txt': 'DM-Sans-OFL.txt',
  '/Fraunces-OFL.txt': 'Fraunces-OFL.txt',
  '/font.woff2': 'font.woff2',
  '/display.woff2': 'display.woff2',
  '/robots.txt': 'robots.txt',
  '/favicon.ico': 'bell.svg',
}
const mime = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  svg: 'image/svg+xml',
  woff2: 'font/woff2',
  txt: 'text/plain; charset=utf-8',
}
function createAssets(root = path.resolve(__dirname, '../../static')) {
  const files = new Map()
  for (const file of new Set(Object.values(publicAssets))) {
    const assetPath = path.join(root, file)
    if (fs.existsSync(assetPath)) files.set(file, fs.readFileSync(assetPath))
  }
  function file(req, res, route) {
    const name = Object.hasOwn(publicAssets, route) ? publicAssets[route] : null
    check(name && files.has(name), 'Page not found.', 404)
    if (route.startsWith('/admin'))
      check(req.ownerAccess?.authenticated === true, 'Sign in with the content editor.', 401)
    if (route === '/verify')
      res.setHeader(
        'Content-Security-Policy',
        res
          .getHeader('Content-Security-Policy')
          .replace("connect-src 'self'", "connect-src 'self' https://api.github.com"),
      )
    const type = path.extname(name).slice(1)
    if (['/', '/verify', '/terms', '/privacy', '/robots.txt'].includes(route))
      res.removeHeader('X-Robots-Tag')
    if (type === 'html' && !route.startsWith('/admin'))
      res.setHeader('Cache-Control', 'private, no-store, no-transform')
    if (['woff2', 'svg'].includes(type)) res.setHeader('Cache-Control', 'public, max-age=21600')
    res.setHeader('Content-Type', mime[type])
    res.end(req.method === 'HEAD' ? undefined : files.get(name))
  }
  return file
}

module.exports = { createAssets }
