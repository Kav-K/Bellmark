'use strict'

// Construct a jump link from validated identifiers only.

const { check, validSnow } = require('../shared/validation')

function sourceUrl(src) {
  if (src == null) return null
  check(
    validSnow(src.channel) &&
      validSnow(src.message) &&
      (src.guild === '@me' || validSnow(src.guild)),
    'This message cannot be linked.',
  )
  return 'https://discord.com/channels/' + src.guild + '/' + src.channel + '/' + src.message
}

module.exports = { sourceUrl }
