'use strict'

// Public origins, application identity and millisecond units.

const ORIGIN = 'https://remind.kaveenk.com',
  APP = '1587735276099338384',
  INSTALL = 'https://discord.com/oauth2/authorize?client_id=' + APP
const MIN = 60000,
  HOUR = 60 * MIN,
  DAY = HOUR * 24

// A job must be seen promptly to qualify for a longer queue window.
// Calls and texts also have a hard deadline at the broker.
const PHONE_FRESH = 2 * MIN
const CALL_WINDOW = 25 * MIN
// Extra time is for a continuous voice backlog and explicit consent only.
const BUSY_CALL_WINDOW = 75 * MIN
const SMS_WINDOW = 12 * MIN
const CALL_SPACING = 2 * MIN
const SMS_SPACING = 2 * MIN
module.exports = {
  ORIGIN,
  APP,
  INSTALL,
  MIN,
  HOUR,
  DAY,
  PHONE_FRESH,
  CALL_WINDOW,
  BUSY_CALL_WINDOW,
  SMS_WINDOW,
  CALL_SPACING,
  SMS_SPACING,
}
