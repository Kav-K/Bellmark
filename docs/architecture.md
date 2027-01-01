# How a reminder works

Start with the [Discord boundary](../src/discord/intake.js) to see what is kept. Start with [the worker](../src/reminders/worker.js) to trace a delivery. The two entry points at the repository root correspond to the two running processes.

```mermaid
flowchart LR
    A[Discord interaction] --> B[Field allowlist]
    B --> C[Command or button]
    D[Web calendar] --> E[Private HTTP routes]
    C --> F[(Reminder store)]
    E --> F
    F --> G[Delivery worker]
    G --> H[Discord DM]
    G --> I[Private phone socket]
    I --> J[(Phone broker)]
    J --> K[Voice template or approved text format]
    J --> L[Cost receipts]
    C --> M[Time field filter]
    E --> M
    M --> N[Isolated time service]
    N --> O[OpenAI]
    N --> L
    O --> P[Local validation and private preview]
    P --> Q[User confirms exact time]
    Q --> F
```

The optional [time suggestion path](time-suggestions.md) starts only when local parsing fails. It cannot read the note or the selected message. Local time entry, the calendar picker and delivery have no provider dependency.

## A message becomes a reminder

When someone adds Bellmark in Discord, a [signed notification](../src/discord/events.js) for a personal installation with `applications.commands` creates a [temporary proof](../src/reminders/installations.js). This stores a keyed reference and time, discarding the Discord profile. A private DM can arrive first. Its handler can wait up to four seconds for the proof, verify the recipient channel and recheck authorization before creating the account. Removal wins timestamp ties and invalidates pending proof. A retry cannot prolong a grant. A website sign-in by itself, a server installation or an unsolicited DM can’t establish a personal installation. Regular website installation and slash commands still work independently.

1. [Commands](../src/discord/commands.js) can run under a user installation. [The gateway](../src/discord/gateway.js) requests only DIRECT_MESSAGES. The [direct channel boundary](../src/discord/chat.js) checks installation and the bot's one-to-one recipient channel. It discards attachments, forwarded content and quoted messages. Ordinary [direct requests](../src/discord/direct-actions.js) run without OpenAI. The [parser](../src/discord/direct-language.js) matches a complete request. It ignores quoted or forwarded content. In a private DM an explicit cancellation can cover the entire open list, including recurring series. The worker checks the intake revision and message age before a write. A batch shares one SQLite transaction and one five-minute Undo. Short-lived follow-ups reference IDs and versions or an encrypted draft. Unknown messages never activate AI. A specific request can use the existing one-time review. Persistent AI chat requires opt-in. At most three recent exchanges and a short-lived focus list are sealed for 20 minutes. Approval rechecks the current account, chat epoch and versioned reminder list. Discord can still include a selected message in the interaction it delivers to the process.
2. [Intake](../src/discord/intake.js) creates a fresh object with a small set of properties. The context-menu path takes the selected message ID. The application does not read the resolved message object. A [privacy test](../tests/discord/privacy.test.js) makes those properties throw on access.
3. [The handler](../src/discord/interactions.js) checks the person, installation owner and interaction ID before processing the action. [Phrases](../src/discord/phrases.js) separates a one-line command into a note and schedule. Both clients use [the same time parser](../src/reminders/time.js).
4. The [planner](../src/reminders/planner.js) composes the store modules. [Items](../src/reminders/items.js) seals the person's own note and source identifiers. It writes the reminder and the jobs for this occurrence in one SQLite transaction. The due time and job state are queryable. Data at rest is encrypted selectively, and the service holds the keys.
5. [The queue](../src/reminders/queue.js) leases a due job. A version change invalidates earlier controls and pending deliveries. [DM delivery](../src/discord/messages.js) rechecks the lease after opening the private channel. It can remove copies sent by Bellmark when the occurrence is gone. Discord controls access to the original message.

## What makes an important reminder call

A user must verify their own US or Canadian phone, enable important calls, mark the reminder important and leave calls allowed on that reminder. A test call is a separate one-time request. It consumes the same call allowance. The initial DM is independent of calling.

| At this point | What happens |
| --- | --- |
| Due time | Discord and any enabled text proceed independently. If the call delay is zero, eligible calls join the queue immediately. |
| Five or fifteen minutes later | Enabled DM follow-ups and a delayed call can run while the occurrence remains unacknowledged. Changing the delay adjusts future occurrences only. |
| Done, cancellation or rescheduling | Earlier jobs become invalid. A call already submitted to the carrier cannot be recalled. |
| Paused or outside calling hours | The call is skipped. An explicit quiet-hours opt-in changes only the hours check. |
| Allowance exhausted | A scheduled alert can wait for a rolling allowance to reopen within its deadline. A lifetime budget stop is final. |

The shared counters and the spending limits apply independently. Monitor shows when the remaining rolling or lifetime budget covers fewer standard calls or single-part texts than the remaining count. Each estimate assumes the whole available budget goes to that channel. The two estimates cannot be added. Higher-rate destinations and multipart messages reserve more. Jobs waiting for a slot do not reserve money or count until dispatch. A separate warning appears when a queue exceeds its remaining allowance.

## Simultaneous calls

The scheduler has separate Discord, SMS and voice workers. It admits calls and texts within two minutes of their scheduled time. Calls have up to 25 minutes and texts up to 12 minutes **from that time**, including across restarts. An optional longer voice wait allows up to 75 minutes total only while lines remain busy. The broker checks for an explicit grant on the current phone enrollment dated no later than the scheduled call. It also checks for a continuous busy period that started before the normal cutoff. Only contention with all slots occupied can start or renew this period. A gap of more than two minutes ends it. The longer wait never extends a personal spacing or quota deferral. Earlier due times come first, with insertion order breaking ties. Removing or replacing the occurrence cancels its place. No price or daily allowance is reserved while waiting. The broker enforces a two-minute gap between scheduled calls to the same person or number. A test requires an hour since the last call. A gap detected before reservation puts that recipient back in the queue with an exact earliest time. Other eligible recipients keep moving. Each retry checks the deadline, current version, permissions, local hours and quotas again.

[Voice slots](../src/phone/lines.js) rotate across two numbers, one live call per number. Verification and test calls share the same slots. The broker persists the slot and the spending reservation together. Starts are at least one second apart across this application. Twilio applies [start rates](https://www.twilio.com/docs/voice/api/call-resource) and [concurrency limits](https://www.twilio.com/docs/api/errors/10004) across the account. Other applications can consume capacity.

A final call status frees its slot even if the price is pending. Ringing and connected receipts renew the hold. After an unknown submission the broker holds the slot for 90 seconds, retains its spending reservation and never redials that occurrence. Only an explicit creation refusal with no call ID ([HTTP 429](https://www.twilio.com/docs/api/errors/20429) or concurrency error 10004) allows a backed-off retry. Recipient busy and no-answer outcomes are final.

## Text reminders

[Text enrollment](../src/phone/texts.js) uses a separate unchecked agreement. The broker signs up only a verified contact, holds the cost of a confirmation, then records acceptance against that exact signup. Removing the phone, opting out or receiving a failed confirmation cancels enrollment. Late receipts cannot revive a removed signup.

Every text specifies the [registered From number and Messaging Service](https://www.twilio.com/docs/messaging/api/message-resource). The alternate voice number is never used for SMS. Signup and generic alerts use a single fixed segment. The default format excludes notes and links. The confirmation and reminder share the same spend and text ceilings. Confirmation retries are at least ten minutes apart. Scheduled texts are at least two minutes apart. Twilio processes STOP and HELP directly. The website can lag a carrier opt-out until a blocked receipt arrives. A [21610 rejection](https://www.twilio.com/docs/api/errors/21610) switches off SMS for that number without changing calls. Users can turn off texts immediately in Settings.

### Optional detail sharing

[Discord phone controls](../src/discord/phone.js) and the web calendar share [verification gates](../src/phone/setup.js). A fresh interaction must be acknowledged before an automated call. Account, number, budget and site limits apply on both surfaces. Discord provides no client IP, so its rate bucket is a keyed account tag. Phone numbers and Bellmark challenge codes only enter the matching modal, never slash options, reminder drafts or AI. Discord receives those forms. Only a masked suffix appears on the private card.

Ten-minute controls bind the actor, account version, local settings, operation and broker revision. The broker rechecks the revision immediately before acting. Calls require independent consent. A pause clears the delivery bit and retains the accepted text enrollment. Resume advances its eligible start time to prevent catch-up. An unsubscribe removes the enrollment and format grant. Only the web form can create another.

[Text permissions](../src/phone/texts.js) require both an approved sender configuration and a separate affirmative choice bound to one verified enrollment. The scheduler checks that choice over a private socket. It checks the job version again before opening the encrypted note, then forwards a typed value only for that SMS. With typed notes alone, saved messages and notes containing possible links or phone numbers use the generic template. Only a separate link-enabled registration and user consent could forward the guild (or `@me`), channel and message IDs. The [formatter](../src/phone/content.js) constructs a canonical Discord jump URL and never copies the selected message. A typed reminder carries the user's note, local time zone, priority and repeat rule. The due time comes from the queue.

The broker rechecks the grant, time, owner and enrollment in the spending transaction. Disabling details invalidates the grant. Opt-out, verification expiry, account removal or replacing a number also removes it. No body, account name, Discord login token or message reference is written to the phone ledger. The broker requests body redaction from Twilio for detailed messages. The mobile carrier and receiving device can still see the SMS.

A single notification may span [several segments](https://www.twilio.com/docs/glossary/what-sms-character-limit). The broker counts GSM extended characters and UTF-16 units, reserves the whole estimated cost and records actual segment counts. Over-budget attempts skip SMS. They leave the Discord channel independent.

## Usage warnings

Both owner surfaces share the same [capacity calculations](../src/web/capacity.js). Warnings start at 75% of a phone limit, escalate at 90% and indicate when the allowance is exhausted. The rolling totals include signup and one-time tests. An anonymous maximum shows when a personal allowance is close to exhaustion independently of the shared pool. Personal verification retries stay on the usage row. The dashboard warns on the shared verification pool, which is separate from reminder calls. The owner can set zero to five voice codes per account or number in a rolling 24 hours. A network normally allows four verification calls per day, rising to five when the owner enables a fifth attempt. The 15-second cooldown and five code requests per hour still apply. The broker reconstructs recent peaks from existing reservations so an owner can see a spike after it has cleared. No contact identifiers leave the broker in these summaries. Phone and Discord allowances are separate.

## Delivery privacy and accounting

The worker can check the call lease without decrypting the reminder. It sends an opaque phone reference, a job ID, kind, scheduled time and limits across a [private socket](../src/shared/rpc.js). The [broker](../src/phone/store.js) owns the phone key and the [separate phone database](../src/phone/schema.sql). [Delivery](../src/phone/delivery.js) checks current consent and freshness. [Budget](../src/phone/budget.js) reserves funds before sending anything to [Twilio](../src/phone/twilio.js). [Fixed templates](../src/phone/templates.js) handle all calls, confirmation texts and generic alerts. Only the optional SMS flow above can share details.

An uncertain submission retains its reservation. [Reconciliation](../src/phone/receipts.js) checks known provider receipts without resubmitting the call. [Billing](../src/phone/billing.js) exports provider usage through the deployment's accounting adapter. The private [limits interface](../src/web/admin.js) reports aggregates. Its separately requested [directory](../src/web/directory.js) is described below. Verification is always by voice.

## Calendar and cleanup

- [Sessions](../src/web/session.js) use Discord sign-in. [The router](../src/web/router.js) separates public pages, owner requests and private writes. Browser assets are assembled in an explicit order by [tools/assets.py](../tools/assets.py).
- [Drafts](../src/reminders/drafts.js) expire and are scoped to one account. The browser receives an opaque reference when finishing a Discord form on the web.
- [Signed revocation events](../src/discord/events.js) and account deletion trigger [local removal](../src/reminders/retention.js). Pending phone cleanup remains queued until the broker acknowledges it. See the [privacy policy](../static/pages/privacy.html) for retention periods and external providers.
- [Runtime measurements](../src/shared/runtime.js) report what each service observed. [Verification](../VERIFY.md) explains how to check the signed archive independently and what a server can still conceal.

## Owner access to accounts

The two websites share the Users view. A request requires the content-editor session, a same-origin POST and a CSRF token. No account list is attached to the aggregate overview, usage ledger, public build record or a Discord sign-in. Monitor’s website uses the private socket action `users` separately from `read` and `save`. Signed device credentials do not authorize this web action.

- [Directory](../src/web/directory.js) lists up to 12 members per page. Each account has a random handle that is replaced on a new installation. Only existing accounts selected by the scheduler can be resolved with Discord’s [Get User](https://docs.discord.com/developers/resources/user#get-user) endpoint. Names expire from memory in five minutes. The interaction handler still discards the selected message and the author’s profile.
- [Usage](../src/phone/usage.js) returns counts for opaque phone references in request order. An unavailable count stays unknown. Account attempts include verification, test calls and signup texts. A number used with multiple accounts can reach its separate limit earlier. A follow-up figure is the maximum attempted on one current reminder. A reminder DM counts when admitted. Retries do not spend another DM.
- [Access control](../src/reminders/access.js) checks the handle and version in one transaction and is independent of personal pause settings. Changes invalidate sessions and draft choices. The queue checks access again before a handoff. An already submitted request can finish. A restore permits future occurrences and never replays skipped ones. Signed Discord revocation and self-removal continue to work. A keyed abuse marker can carry a suspension across a reinstall within the existing 24-hour abuse window.
- Run `node --test tests/web/directory.test.js tests/web/web.test.js tests/web/owner.test.js` with simulated Discord and carrier data.


## Management, duplicates and briefings

The [management handler](../src/discord/manage.js) requires an explicit sharing decision before the first API request. The scheduler sends only a local reference clock, the conversation and a projection of the user's active reminders. OpenAI sees user-written notes, times, priorities and recurrence. It has no tools or database access. A strict [plan](../src/assistant/management.js) counts the requested changes before returning a question or actions on temporary row numbers. A mismatch asks for clarification. The scheduler skips unchanged rows and asks for a smaller group when a full ten-action mutation could be a truncated list. Read-only answers cannot be mixed with edits. The scheduler binds a review to its account, time zone and ordered list of reminder versions. It checks those again inside one transaction. A stale reminder or failed write rolls back the whole batch. An encrypted draft expires after 20 minutes.

For a button or modal on Bellmark’s own private card, the [intake filter](../src/discord/intake.js) passes only a boolean about the parent. It does not read message text. The [Discord adapter](../src/discord/messages.js) replaces the card, explicitly clearing old controls and embeds. A regular DM, a public message or a missing parent always gets a separate private response. The initial sharing choice is required for every new AI conversation. The [preview](../src/discord/review.js) is built from validated changes and shows recurring scope, duplicate warnings and changed alert settings.

Management uses GPT-6.3 Astra. It shares the rate and budget ledger with time suggestions. The two use separate operations, `reminder.manage` and `time.parse`. Management reserves US$0.35 per attempt against both limits and settles against reported usage. Missing receipts retain the reservation. Owner totals include both. No prompts or notes enter cost reporting.

[Duplicate checks](../src/reminders/duplicates.js) compare the same source link or a normalized note within ten minutes on one account. A warning is distinct from submission deduplication. The latter blocks a replay even after a user chooses to keep two reminders.

[Morning briefings](../src/reminders/briefing.js) use local calendar boundaries and skip empty lists. Two workers check due briefings every 1.5 seconds, independently of carrier reconciliation and message cleanup. Each checks at most 32 accounts and starts at most six deliveries per tick. A stalled send occupies one worker. The worker claims the local day before delivery, rechecks the account and reminder versions, and reserves DM capacity for regular alerts. An uncertain delivery is never retried automatically. The bot requests deletion of its own digest at local midnight. Neither this process nor duplicate detection calls a model.

## Linked phones and app alerts

The companion starts Discord authorization in the system browser. The server exchanges the Discord code privately and returns a second two-minute code to a fixed application scheme. The phone has to prove it initiated the exchange by presenting the verifier corresponding to its challenge. No Discord access token reaches the phone, and the mobile flow does not create a browser session.

Each of up to five installations has a separate random credential. Bellmark stores its hash. The API accepts native requests with that credential only, checks account status and session age, and does not expose owner, billing, SMS enrollment, original chat or calendar-link credentials. A signed-in phone can manage reminders, receive push alerts, adjust preferences and sign itself out. Only the website can disconnect other phones. A suspension or revoked Discord grant removes all linked devices.

[Push](../src/companion/push.js) has independent, bounded work per device. A notification uses a generic message unless that device explicitly opts in to previews. An opaque collapse tag replaces earlier nudges for that reminder. Device addresses are encrypted and removed on opt-out. Before sending, the worker checks the current reminder version, permissions, occurrence and device revision. An alert already accepted by a provider can still appear after a change. Ambiguous results never cause a retry. A successful response only indicates that Apple or Google accepted a request.

[Test notifications](../src/companion/setup.js) use two separate delivery slots per provider. Up to 64 phones can test or wait at once, with one outstanding request per phone and a maximum wait of 2.4 seconds. A waiting request must still have a live connection, consent and a valid device revision when a slot opens. Busy and expired requests leave the four hourly and eight daily test attempts available. Scheduled reminders have their own workers.

The Apple transport uses a single-topic client certificate, and the Android transport uses a service identity with send permission only. Site delivery history can show outcomes without notes, device addresses or push payloads. Neither provider is required to use the rest of Bellmark.

### What happens during an outage

The [Discord connection](../src/discord/connection.js) retries independently. Web requests, carrier jobs and push dispatch can start before the Gateway is ready. The last verified public event key lets Bellmark check signed deauthorizations during a Gateway outage. Old sockets cannot submit new events after a replacement takes over.

Each push job belongs to one device and one source occurrence. Separate iOS and Android workers take short database leases, with at most one scheduled request in progress per device. Setup tests have their own smaller allowance. Delivery windows end at the next occurrence or earlier, up to 15 minutes for the first alert and four minutes for a nudge. A changed token can receive a queued alert only if delivery stayed enabled. The worker checks permission again after connecting. On restart, a lost in-flight result is recorded as uncertain. Missed first alerts are counted for up to a day without reopening the note.

An explicit temporary refusal can be retried up to twice if the alert is still useful. Bellmark respects the provider’s requested wait, adds jitter and recalculates remaining time before sending. Apple’s minimum delay for a server error already consumes the ordinary alert window. See [APNs responses](https://developer.apple.com/documentation/usernotifications/handling-notification-responses-from-apns) and [Firebase delivery errors](https://firebase.google.com/docs/cloud-messaging/error-codes).

Mobile sessions expire after 90 idle days or 365 days in total. A sign-in callback started before account removal cannot restore access. Version checks protect edits made at the same time on different devices. The app discards a saved session when Bellmark explicitly rejects the presented credential. A missing header or generic intermediary error leaves it available for a later retry.
