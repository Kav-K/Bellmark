'use strict'

// Only user-install commands belong here. Registration is a separate operator action.

const { cadence } = require('../reminders/persistence')
const { options } = require('../reminders/time')

const every = Object.entries(options).map(([value, name]) => ({ value, name }))
const boolOpt = (name, description) => ({ type: 5, name, description })
const opt = (name, description, extra = {}) => ({ type: 3, name, description, ...extra })
const timing = opt(
  'when',
  'Try every third Friday at 4pm or weekdays until May 3 · OpenAI can suggest a time',
  {
    autocomplete: true,
    max_length: 100,
  },
)
const zoneOption = opt('timezone', 'Your city or time zone, such as America/Toronto', {
  autocomplete: true,
  max_length: 65,
})
const commands = [
  { type: 3, name: 'Remind me' },
  {
    type: 1,
    name: 'phone',
    description: 'Privately verify your phone, manage important calls and pause or resume SMS',
  },
  {
    type: 1,
    name: 'remind',
    description: 'Send me a private reminder DM at a time I choose',
    options: [
      opt('thing', 'What should I remind you about? You can include the time at the end.', {
        required: true,
        min_length: 1,
        max_length: 240,
      }),
      timing,
      opt('repeat', 'Repeat at the same local time', { choices: every }),
      boolOpt('important', 'Flag as important with optional phone call and follow-up DMs'),
      boolOpt(
        'escalate',
        'Follow up if still unacknowledged. Defaults to on for important reminders.',
      ),
      boolOpt(
        'phone',
        'Allow your optional reminder texts and, if important, calls. Choose false for Discord only.',
      ),
      {
        type: 4,
        name: 'persistent',
        description:
          'Keep nudging in DMs until done or the next occurrence (up to 7 days for one-offs)',
        choices: [...cadence].map(([value, name]) => ({ name, value })),
      },
      zoneOption,
    ],
  },
  {
    type: 1,
    name: 'manage',
    description: 'Manage reminders privately. Leave request empty for manual controls.',
    options: [
      opt('request', 'Optional AI request. You can review what goes to OpenAI first.', {
        required: false,
        max_length: 500,
      }),
    ],
  },
  {
    type: 1,
    name: 'chat',
    description: 'Set up conversational reminders in DMs with Bellmark or clear recent context',
  },
  {
    type: 1,
    name: 'today',
    description: 'See what’s due today and take care of open reminders',
  },
  {
    type: 1,
    name: 'reminders',
    description: 'Privately see, snooze, complete, move or cancel my reminders',
  },
  {
    type: 1,
    name: 'setup',
    description: 'Set my time zone, check DM delivery and optionally verify a phone',
    options: [
      zoneOption,
      {
        type: 4,
        name: 'briefing',
        description: 'One morning DM with upcoming reminders in your time zone',
        choices: [
          { name: 'Off', value: 0 },
          ...[5, 6, 7, 8, 9, 10, 11].map((value) => ({ name: value + ':00 AM', value })),
        ],
      },
      {
        type: 4,
        name: 'followups',
        description: 'Follow-up DMs for important reminders',
        choices: [
          { name: 'None', value: 0 },
          { name: 'After 5 minutes', value: 1 },
          { name: 'After 5 and 15 minutes', value: 2 },
        ],
      },
    ],
  },
  {
    type: 1,
    name: 'version',
    description: 'Check Bellmark’s live revision, public source and privacy boundaries',
  },
  {
    type: 1,
    name: 'timezone',
    description: 'Set the local time zone for new reminders',
    options: [{ ...zoneOption, required: true }],
  },
].map((c) => ({ ...c, integration_types: [1], contexts: [0, 1, 2] }))

module.exports = { commands }
