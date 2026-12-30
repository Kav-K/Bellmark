'use strict'

// Prices in nanodollars per token for the pinned model's standard tier.
// https://developers.openai.com/api/docs/models/gpt-5.4-nano
const MODEL = 'gpt-5.4-nano-2026-03-17'
const PRICE = { input: 200, cached: 20, output: 1250 }
const DAY_CAP = 500,
  TOTAL_CAP = 2500,
  CENT = 10000000
const MAX_OUTPUT = 700
// A fixed-format request is bounded to 5,500 UTF-8 bytes plus protocol
// overhead. Settle a hold only after a matching token receipt arrives.
const HOLD = 2200000
const AI_FIELDS = {
  ai: [0, 0, 500, 'Time suggestions per person / day'],
  allAi: [0, 0, 50000, 'Time suggestions across the app / day'],
  aiDayCents: [0, 0, DAY_CAP, 'AI budget / rolling day (US cents)'],
  aiCapCents: [0, 0, TOTAL_CAP, 'Total AI budget (US cents)'],
}
const enabled = (l) => !!(l?.ai && l.allAi && l.aiDayCents && l.aiCapCents)
const allowances = (l) => Object.fromEntries(Object.keys(AI_FIELDS).map((k) => [k, l[k]]))
module.exports = {
  MODEL,
  PRICE,
  DAY_CAP,
  TOTAL_CAP,
  CENT,
  MAX_OUTPUT,
  HOLD,
  AI_FIELDS,
  enabled,
  allowances,
}
