'use strict'

// This is a separate, explicitly requested owner view. It never joins
// reminder bodies, phone contacts, free-form content or provider receipts.
const { DAY, MIN } = require('../shared/constants')
const { check, dict } = require('../shared/validation')
const { guards } = require('../reminders/limits')

const PAGE = 12
const personal = [
  'active',
  'create',
  'change',
  'dm',
  'dmburst',
  'repeats',
  'verify',
  'call',
  'sms',
  'ai',
]
const channels = ['call', 'sms', 'verify']

function clean(value) {
  if (typeof value !== 'string') return null
  const text = Array.from(
    value
      .normalize('NFC')
      .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '')
      .trim(),
  )
    .slice(0, 50)
    .join('')
  return text || null
}

// Names are looked up for one visible page, never for autocomplete or on
// startup. Coalesce concurrent reads and evict even if nobody opens it again.
function namesFor(discord, planner) {
  const cache = new Map()
  let pending = 0
  return function resolve({ handle, uid }) {
    const found = cache.get(handle)
    if (found && found.until > planner.clock()) return found.task
    if (!discord.lookup || pending >= PAGE) return null
    pending++
    const entry = { until: planner.clock() + 5 * MIN }
    const remove = () => {
      if (cache.get(handle) === entry) cache.delete(handle)
    }
    const expire = setTimeout(remove, 5 * MIN)
    expire.unref()
    entry.task = Promise.resolve()
      .then(() => discord.lookup(uid))
      .then((user) => {
        const username = clean(user?.username)
        if (!username) throw Error()
        return { username, display: clean(user.display) }
      })
      .catch(() => {
        remove()
        return null
      })
      .finally(() => {
        pending--
      })
    if (cache.size >= 240) cache.delete(cache.keys().next().value)
    cache.set(handle, entry)
    return entry.task
  }
}

function counts(p, uid, now) {
  const usage = { active: p.one('SELECT count(*) n FROM reminders WHERE uid=?', uid).n }
  // A repeat cap is per occurrence, not a pooled daily quota.
  usage.repeats = p.one(
    "SELECT coalesce(max(n),0) n FROM (SELECT count(*) n FROM queue q JOIN reminders r ON r.id=q.rid AND r.version=q.version WHERE r.uid=? AND q.kind IN ('again1','again2') AND q.tries>0 GROUP BY r.id)",
    uid,
  ).n
  const windows = {
    create: ['create', DAY],
    change: ['change', DAY],
    dm: ['dm', DAY],
    dmburst: ['dm', 10 * MIN],
    ai: ['time-suggest', DAY],
    ...Object.fromEntries(Object.entries(guards).map(([key, [, ms]]) => [key, [key, ms]])),
  }
  const statement = p.db.prepare('SELECT count(*) n FROM hits WHERE uid=? AND kind=? AND at>?')
  for (const [key, [kind, window]] of Object.entries(windows))
    usage[key] = statement.get(uid, kind, now - window).n
  return usage
}
function directory(planner, discord, phone) {
  const resolve = namesFor(discord, planner)
  let start = 0,
    reads = 0,
    changes = 0
  async function handle(input, via) {
    const p = planner
    check(['monitor', 'remind'].includes(via))
    if (p.clock() - start >= MIN) {
      reads = 0
      changes = 0
      start = p.clock()
    }
    if (input?.action !== 'list') {
      check(++changes <= 30, 'Please wait before changing more accounts.', 429)
      return p.access.moderate(input, via)
    }
    dict(input, ['action', 'page', 'filter'])
    const { page, filter } = input
    check(
      Number.isSafeInteger(page) &&
        page >= 1 &&
        page <= 1e7 &&
        ['all', 'suspended', 'active'].includes(filter),
      'Check the requested page.',
    )
    check(++reads <= 40, 'Please wait before reading more accounts.', 429)
    const { total, blocked } = p.one(
      'SELECT count(*) total,coalesce(sum(suspended),0) blocked FROM account_access',
    )
    const matched = filter === 'all' ? total : filter === 'suspended' ? blocked : total - blocked
    const pages = Math.max(1, Math.ceil(matched / PAGE)),
      current = Math.min(page, pages)
    const rows = p.all(
      `SELECT m.uid,a.handle,a.version FROM members m JOIN account_access a ON m.uid=a.uid
       WHERE (?='all' OR a.suspended=?) ORDER BY m.created DESC,m.uid LIMIT ? OFFSET ?`,
      filter,
      +(filter === 'suspended'),
      PAGE,
      (current - 1) * PAGE,
    )
    const names = Array(rows.length).fill(null)
    const lookup = Promise.all(
      rows.map(async (row, i) => {
        names[i] = await resolve(row)
      }),
    )
    // A provider outage must not prevent suspending an account. A refresh
    // can fill late names. No untrusted data is used as a URL or HTML.
    let timer
    await Promise.race([
      lookup,
      new Promise((r) => {
        timer = setTimeout(r, 2300)
      }),
    ])
    clearTimeout(timer)
    let phoneUsage
    if (rows.length && phone.usage) {
      try {
        phoneUsage = await phone.usage(rows.map((r) => p.phoneRef(r.uid)))
      } catch {}
    }
    const now = p.clock()
    const { limits: policy } = p.policy()
    const limits = Object.fromEntries(personal.map((key) => [key, policy[key]]))
    for (const [key, [maximum]] of Object.entries(guards)) limits[key] = maximum
    const accounts = rows.map(({ uid, handle, version }, i) => {
      const access = p.access.read(uid)
      check(
        access?.handle === handle && access.version === version,
        'The account list changed. Refresh to continue.',
        409,
      )
      const { enabled, installed } = p.member(uid)
      const usage = counts(p, uid, now)
      for (const key of channels) {
        const n = phoneUsage?.[i]?.[key]
        usage[key] = Number.isSafeInteger(n) && n >= 0 ? n : null
      }
      return {
        handle,
        version,
        suspended: !!access.suspended,
        installed,
        paused: !access.suspended && !enabled,
        username: names[i]?.username ?? null,
        display: names[i]?.display ?? null,
        usage,
      }
    })
    return { page: current, pages, total, blocked, matched, asOf: now, limits, accounts }
  }
  return handle
}

module.exports = { directory }
