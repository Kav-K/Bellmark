'use strict'

// REST setup and guarded registration. Do not replace another app’s command set.

const { commands } = require('./commands')
const { APP } = require('../shared/constants')
const { check } = require('../shared/validation')

const { REST } = require('@discordjs/rest')
function api(token) {
  return new REST({
    version: '10',
    retries: 0,
    timeout: 8000,
    globalRequestsPerSecond: 30,
    userAgentAppendix: 'Bellmark/1.0',
  }).setToken(token)
}
async function install(rest) {
  const me = await rest.get('/oauth2/applications/@me')
  check(
    me.id === APP && me.name === 'Bellmark' && me.bot_public !== false,
    'Wrong app or private bot.',
  )
  const base = '/applications/' + APP + '/commands'
  const prior = await rest.get(base)
  check(
    Array.isArray(prior) &&
      prior.every((x) => commands.some((c) => x.name === c.name && x.type === c.type)),
    'Unrelated commands found. Registration halted.',
  )
  await rest.put(base, { body: commands })
  const after = await rest.get(base)
  check(
    after.length === commands.length &&
      commands.every((c) =>
        after.some(
          (x) =>
            x.name === c.name &&
            x.type === c.type &&
            x.integration_types?.join() === '1' &&
            x.contexts?.slice().sort().join() === '0,1,2',
        ),
      ),
    'Command registration could not be verified.',
  )
  return after.map((x) => x.name)
}

module.exports = { api, install }
