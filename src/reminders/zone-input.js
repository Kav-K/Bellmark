'use strict'

// A suffix is a clock to read, not a change to the user's saved zone.
// Resolve region names locally. Ambiguous abbreviations need clarification.
const { check } = require('../shared/validation')

const regions = {
  california: 'America/Los_Angeles',
  pacific: 'America/Los_Angeles',
  eastern: 'America/Toronto',
  central: 'America/Chicago',
  mountain: 'America/Denver',
  et: 'America/Toronto',
  pt: 'America/Los_Angeles',
  mt: 'America/Denver',
  ct: 'America/Chicago',
  utc: 'UTC',
  gmt: 'UTC',
}
const suffix =
  /\s+(?:in )?(california|pacific|eastern|central|mountain|[pemc]t|gmt|utc|[a-z]+\/[a-z_+/-]+)(?: time)?[.!]?$/i
const named = /\s+in ([a-z_'-]+(?: [a-z_'-]+){0,2}?)(?: time)?[.!]?$/i
const city = /\s+([a-z_'-]+(?: [a-z_'-]+){0,2}) time[.!]?$/i
const clock = /\b(?:\d{1,2}(?::\d\d)?\s*[ap]\.?m\.?|noon|midnight|midday)\b|(?:^|\D)\d{1,2}:\d\d\b/i

function sourceClock(value, zone) {
  const direct = suffix.exec(value)
  const inCity = named.exec(value)
  const locality = city.exec(value)
  const match = direct || inCity || locality
  if (!match) return null
  // Try the longest city name first, e.g. "New York time".
  const parts = match[1].split(' ')
  const candidates = direct || inCity ? [match[1]] : parts.map((_, i) => parts.slice(i).join(' '))
  for (const name of candidates) {
    let sourceZone
    try {
      sourceZone = Object.hasOwn(regions, name.toLowerCase())
        ? regions[name.toLowerCase()]
        : zone(name)
    } catch {
      continue
    }
    const expr = value
      .slice(0, match.index + (direct || inCity ? 0 : match[1].length - name.length))
      .trim()
    check(clock.test(expr), 'Include a clock time with AM or PM for this time zone.')
    return { sourceZone, expr }
  }
  if (
    inCity &&
    /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|spring|summer|winter|autumn|fall|days?|weeks?|months?|years?|hours?|minutes?|seconds?|mornings?|evenings?|afternoons?)$/i.test(
      inCity[1],
    )
  )
    return null
  if (
    direct ||
    (clock.test(value) &&
      !/\b(?:in the (?:morning|afternoon|evening)|local time|on time)$/i.test(value))
  )
    check(false, 'Choose a valid time zone, such as Europe/London.')
  return null
}
module.exports = { sourceClock }
