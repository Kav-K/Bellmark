'use strict'

// Public origins, application identity and millisecond units.

const ORIGIN = 'https://remind.kaveenk.com',
  APP = '1587735276099338384',
  INSTALL = 'https://discord.com/oauth2/authorize?client_id=' + APP
const MIN = 60000,
  HOUR = 60 * MIN,
  DAY = HOUR * 24

// Fresh jobs have a short admission window. Only calls already waiting on
// capacity can stay in the scheduler longer. The broker enforces the hard end.
const PHONE_FRESH = 2 * MIN
const CALL_WINDOW = 10 * MIN
module.exports = { ORIGIN, APP, INSTALL, MIN, HOUR, DAY, PHONE_FRESH, CALL_WINDOW }
