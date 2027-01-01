'use strict'

// Explicit deployment step. The web service does not modify commands at startup.

const { api, install, installEvents } = require('../src/discord/registration')
const { APP } = require('../src/shared/constants')
const { check, Problem } = require('../src/shared/validation')

const fs = require('node:fs')
async function publish() {
  const args = process.argv.slice(2)
  check(
    args.length === 0 ||
      (args.length === 1 && ['--events', '--check', '--apply'].includes(args[0])),
    'Use --check, --apply or --events.',
  )
  const rest = api(fs.readFileSync(process.env.CREDENTIALS_DIRECTORY + '/discord', 'utf8').trim())
  if (process.argv[2] === '--events') {
    await installEvents(rest)
    console.log('Verified signed personal installation and removal events.')
    return
  }
  const apply = args[0] === '--apply'
  const { names, changed } = await install(rest, { apply })
  console.log('Verified personal commands in all three contexts:', names.join(', '))
  console.log(changed.length ? 'Updated ' + changed.join(', ') : 'No command writes.')
  if (!apply) return
  const image =
    'data:image/png;base64,' +
    fs.readFileSync(__dirname + '/../static/assets/brand.png').toString('base64')
  for (const [path, key] of [
    ['/applications/@me', 'icon'],
    ['/users/@me', 'avatar'],
  ]) {
    const data = await rest.get(path)
    check(data.id === APP && (!data.name || data.name === 'Bellmark'))
    const result = data[key] ? data : await rest.patch(path, { body: { [key]: image } })
    console.log('Bellmark ' + key, !!result[key] && result.id === APP)
  }
}
if (require.main === module)
  publish()
    .then(() => process.exit(0))
    .catch((e) => {
      const safe = (n) => (isFinite(Number(n)) ? Number(n) : 0)
      const fields = []
      function scan(value, at) {
        if (at.length > 140 || fields.length > 16 || !value || typeof value !== 'object') return
        for (const [k, v] of Object.entries(value))
          if (k === '_errors') fields.push(at)
          else if (/^[\d_a-z]{1,30}$/i.test(k)) scan(v, at + '.' + k)
      }
      scan(e?.rawError?.errors, 'input')
      if (e instanceof Problem) console.error(e.message)
      else console.error('Publication incomplete', safe(e?.status), safe(e?.code), fields.join(' '))
      process.exit(1)
    })
