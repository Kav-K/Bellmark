'use strict'

// Reject ambiguous paths before dispatch. Only the owner middleware can grant dashboard access.

const { ORIGIN } = require('../shared/constants')
const { json } = require('../shared/rpc')
const { Problem, check } = require('../shared/validation')
const { admin } = require('./admin')
const { admission } = require('./admission')
const { headers, redirect } = require('./http')
const { createRouter } = require('./router')
const { authenticator } = require('./session')

const http = require('node:http')
function site({
  p: planner,
  gw: discord,
  tel: phoneClient,
  owner,
  config = admin(planner, discord, phoneClient),
  key,
  fetchImpl = fetch,
  sendTest,
}) {
  const auth = authenticator({ planner: planner, fetchImpl })
  const action = createRouter({
    p: planner,
    gw: discord,
    tel: phoneClient,
    config,
    auth,
    sendTest,
    key,
  })
  let refused = 0
  const { enter, stopWaiting } = admission({ onBusy: () => refused++ })
  // Aggregate refusals in memory instead of writing to SQLite on the overload path.
  function countRefusals() {
    if (!refused) return
    planner.inc('web_busy', refused)
    refused = 0
  }
  const server = http.createServer(
    { headersTimeout: 10000, requestTimeout: 16000, maxHeaderSize: 16384 },
    (req, res) => {
      headers(res)
      function fail(e) {
        if (res.headersSent || res.destroyed) return
        if (!(e instanceof Problem)) planner.inc('web_error')
        json(res, e instanceof Problem ? e.status : 503, {
          error: e instanceof Problem ? e.message : 'Temporarily unavailable. Please try again.',
        })
      }
      try {
        check(req.headers.host === 'remind.kaveenk.com', 'Use the correct hostname.', 403)
        check(
          req.url?.startsWith('/') && !req.url.startsWith('//') && req.url.length < 4096,
          'Invalid path.',
        )
        const url = new URL(req.url, ORIGIN)
        check(
          url.origin === ORIGIN &&
            url.pathname === req.url.split('?')[0] &&
            !/%|\\/i.test(url.pathname),
          'Invalid path.',
        )
        const own =
          url.pathname.startsWith('/owner/') ||
          url.pathname.startsWith('/api/owner/') ||
          url.pathname === '/api/admin' ||
          url.pathname === '/admin' ||
          url.pathname.startsWith('/admin/')
        enter(req, res, url.pathname, () => {
          try {
            // Both shortcuts lead to the existing owner gate. Never forward a query or a write.
            if (url.pathname === '/owner' || url.pathname === '/owner/') {
              check(req.method === 'GET' || req.method === 'HEAD', 'Use GET.', 405)
              return redirect(res, '/admin')
            }
            if (own) owner.middleware(req, res, () => action(req, res, url).catch(fail))
            else void action(req, res, url).catch(fail)
          } catch (e) {
            fail(e)
          }
        })
      } catch (e) {
        fail(e)
      }
    },
  )
  // Includes idle keep-alive sockets and a margin for orderly 503 replies.
  // Only 128 requests may be in service, including eight callback slots.
  server.maxConnections = 384
  server.on('drop', () => refused++)
  return { server, auth, stopWaiting, countRefusals }
}

module.exports = { site }
