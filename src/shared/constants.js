'use strict'

// Public origins, application identity and millisecond units.

const ORIGIN = 'https://remind.kaveenk.com',
  APP = '1587735276099338384',
  INSTALL = 'https://discord.com/oauth2/authorize?client_id=' + APP
const MIN = 60000,
  HOUR = 60 * MIN,
  DAY = HOUR * 24

module.exports = { ORIGIN, APP, INSTALL, MIN, HOUR, DAY }
