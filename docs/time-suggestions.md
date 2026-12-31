# Time suggestions

The date picker and ordinary phrases go through the [local parser](../src/reminders/time.js). For example, Wednesday at 3:52 PM in Toronto plus “today at midnight” means Thursday at 12:00 AM in Toronto. The confirmation names Wednesday and Thursday. A user in Tokyo sees their own calendar boundary even if the server is in another time zone.

## What happens when a time is unclear

1. [Discord autocomplete](../src/discord/phrases.js) and the web preview use only local parsing. Dates are resolved in the saved IANA time zone. Delays run for elapsed seconds. A future reminder snoozed for a delay starts counting at its original due time.
2. A submitted Discord time field can request help only if the local parser did not recognize the phrase. Automatic requests require an enabled preference, a saved zone, an active installation and recognized clock or calendar words. One-line commands and other eligible wording require a separate tap. Discord gets a private acknowledgement before inference. The calendar requests help only when the user chooses **Suggest times**.
3. The [scheduler](../src/assistant/access.js) sends the time expression, weekday, local clock and budget settings to an independent service. The service computes [calendar anchors](../src/assistant/calendar.js) for patterns such as “the first Monday of next month”. The [model request](../src/assistant/request.js) contains the expression and reference calendar facts. No user key, zone identifier, note, Discord object, phone state or budget is included. Keep private information out of the time expression itself.
4. The [Responses API](https://developers.openai.com/api/docs/guides/structured-outputs) returns up to three date or interval candidates with a repeat rule and an approximation flag. Where the date is pinned, only a clock is requested. No tools are attached. Response storage is disabled. See [API data controls](https://developers.openai.com/api/docs/guides/your-data) for provider retention.
5. The [validation step](../src/reminders/interpretation.js) checks dates, offsets, recurrence, minimum lead time and the ten-year horizon. A nonexistent spring hour cannot become a different hour. A repeated hour has distinct instants. The [Discord card](../src/discord/time-help.js) and [calendar](../static/calendar/time-reading.js) let you choose, change or abandon a proposal. A suggestion can be inaccurate. Bellmark has no access to your appointments.
6. The scheduler rechecks the owner, time zone and selected time before committing a Discord choice. Drafts expire in 20 minutes. The web form pins the confirmed wall time across a date change. Recurring jobs run without further model requests.

## Accounting and limits

The scheduler enforces a rolling personal allowance and a short burst limit. The private [time service](../time-service.js) enforces a separate shared request count, concurrent request limit, rolling 24-hour and lifetime budgets. All four public policy settings start at zero. When one is disabled, use a local time or the picker.

The [ledger](../src/assistant/ledger.js) records a random event ID, time, state, elapsed milliseconds, token counts, held and charged amounts, and export status. Costs use integer nanodollars. The [pinned model and prices](../src/assistant/policy.js) must be reviewed together. A transaction reserves a conservative maximum before each request. A valid usage receipt replaces that reservation. A timeout with no usage keeps the maximum hold, including across a restart. A definite pre-inference rejection releases the hold. A price above the reservation blocks further requests for review.

[Accounting](../src/assistant/billing.js) retries receipt export with the same event ID. Monitor and the owner page show aggregate usage, cost, pending receipts and alerts. No phone balance is used for time suggestions.

## Run the checks

From the repository root, install the locked dependencies, then run the following without credentials.

```sh
node --test tests/reminders/boundaries.test.js tests/discord/time-help.test.js tests/assistant/ledger.test.js tests/web/web.test.js
```

The tests use fixed dates, simulated model responses and private in-memory fixtures. They include the year boundary, a leap day, UTC offsets, both clock transitions, private interactions, expired choices, concurrent authorizations and accounting recovery.

## Consistent local estimates

Common parts of the day use the same editable estimates in Discord and on the calendar. For example, “tomorrow morning” suggests 9 AM, “after lunch tomorrow” suggests 1 PM and “halfway through next Tuesday afternoon” suggests 3 PM. You can pick another time. These estimates work with the model disabled. More complex phrases, such as “a little before the first lunch break next Tuesday”, can still ask for suggestions. Discord autocomplete pins an exact one-off choice to the date displayed, while relative delays start from submission.

## Times in another region

For a one-time alarm, a suffix such as “Pacific”, “in Tokyo” or “Europe/London” selects the clock. “Tomorrow” uses the saved calendar date. A bare clock uses its next occurrence in the named region. Bellmark converts using the offset on that date and shows the source and local times before saving. It does not change the account zone. A missing or repeated hour in the source region requires an exact local time.

The time helper declines patterns that the scheduler cannot preserve, including “last Friday of every month” and a single weekly series on several weekdays. Use separate weekly reminders for the latter.
