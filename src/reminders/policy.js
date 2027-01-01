'use strict'

// Guard concurrent dashboard writes by revision. Only the names of changed limits enter history.

const { LIMITS, defaults, validateLimits, guards } = require('./limits')
const { DAY, MIN } = require('../shared/constants')
const { check, dict } = require('../shared/validation')

function createPolicy({ sql, v: storage, clock }) {
  const { one, run, all, tx } = sql
  run(
    'INSERT OR IGNORE INTO policy VALUES (1,1,?,?,?)',
    JSON.stringify(defaults),
    clock(),
    'initial',
  )
  function policy() {
    const { config, ...row } = one('SELECT rev,config,via,changed FROM policy WHERE k=1')
    return {
      ...row,
      limits: validateLimits({
        ...defaults,
        ...JSON.parse(config),
      }),
    }
  }
  function setLimits(data, via) {
    dict(data, ['rev', 'limits'])
    validateLimits(data.limits)
    check(['monitor', 'remind'].includes(via))
    return tx(() => {
      const current = policy()
      check(data.rev === current.rev, 'Limits changed in another tab. Reload before saving.', 409)
      const keys = Object.keys(LIMITS).filter((k) => current.limits[k] !== data.limits[k])
      if (keys.length) {
        const now = clock()
        run(
          'UPDATE policy SET rev=rev+1,config=?,via=?,changed=? WHERE k=1',
          JSON.stringify(data.limits),
          via,
          now,
        )
        run(
          'INSERT INTO revisions VALUES(?,?,?,?)',
          current.rev + 1,
          via,
          now,
          JSON.stringify(keys),
        )
      }
      return policy()
    })
  }
  function inc(name, n = 1) {
    run(
      'INSERT INTO counts VALUES(?,?,?) ON CONFLICT(day,name) DO UPDATE SET n=n+excluded.n',
      Math.floor(clock() / DAY),
      name,
      n,
    )
  }
  function claim(tag) {
    return !!run(
      'INSERT OR IGNORE INTO handled VALUES(?,?)',
      storage.tag('interaction', tag),
      clock() + 30 * MIN,
    ).changes
  }
  function hit(uid, kind, limit, period = DAY, add = true) {
    const used = one(
      'SELECT count(*) AS n FROM hits WHERE uid=? AND kind=? AND at>?',
      uid,
      kind,
      clock() - period,
    ).n
    if (used >= limit) return false
    if (add) run('INSERT INTO hits VALUES(?,?,?)', uid, kind, clock())
    return true
  }
  function allow(uid, key) {
    check(Object.hasOwn(guards, key))
    return hit(uid, key, ...guards[key])
  }
  function summary() {
    const now = clock(),
      since = Math.floor(now / DAY) - 6
    const metrics = Object.fromEntries(
      all('SELECT name,sum(n) n FROM counts WHERE day>=? GROUP BY name', since).map((x) => [
        x.name,
        x.n,
      ]),
    )
    return {
      ...policy(),
      spec: LIMITS,
      metrics,
      people: one('SELECT count(*) n FROM members WHERE installed=1').n,
      active: one('SELECT count(*) n FROM reminders').n,
      maxTimeRequests: one(
        "SELECT coalesce(max(n),0) peak FROM (SELECT count(*) n FROM hits WHERE kind='time-suggest' AND at>? GROUP BY uid)",
        now - DAY,
      ).peak,
      overdue: one("SELECT count(*) n FROM queue WHERE state='waiting' AND ready<?", now - MIN).n,
      pushQueue: one(
        "SELECT count(*) waiting,coalesce(max(0,(?-min(at))/1000),0) oldestSeconds FROM push_jobs WHERE state='waiting' AND at<=?",
        now,
        now,
      ),
      callQueue: one(
        "SELECT count(*) waiting,coalesce(max(0,(?-min(at))/1000),0) oldestSeconds FROM queue WHERE kind='call' AND state='waiting' AND at<=?",
        now,
        now,
      ),
      textQueue: one(
        "SELECT count(*) waiting,coalesce(max(0,(?-min(at))/1000),0) oldestSeconds FROM queue WHERE kind='sms' AND state='waiting' AND at<=?",
        now,
        now,
      ),
      history: all('SELECT rev,via,at,touched FROM revisions ORDER BY rev DESC LIMIT 5').map(
        (r) => ({ ...r, touched: JSON.parse(r.touched) }),
      ),
    }
  }
  const submitted = (uid, token) =>
    !!one(
      'SELECT 1 FROM handled WHERE tag=?',
      storage.tag('interaction', 'web/' + uid + '/' + token),
    )
  return { submitted, policy, setLimits, claim, hit, allow, inc, summary }
}

module.exports = { createPolicy }
