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
    J --> K[Fixed voice template]
    J --> L[Cost receipts]
```

## A message becomes a reminder

1. [Commands](../src/discord/commands.js) can run under a user installation. [The gateway](../src/discord/gateway.js) requests zero intents. Discord can still include a selected message in the interaction it delivers to the process.
2. [Intake](../src/discord/intake.js) creates a fresh object with a small set of properties. The context-menu path takes the selected message ID. The application does not read the resolved message object. A [privacy test](../tests/discord/privacy.test.js) makes those properties throw on access.
3. [The handler](../src/discord/interactions.js) checks the person, installation owner and interaction ID before processing the action. [Phrases](../src/discord/phrases.js) separates a one-line command into a note and schedule. Both clients use [the same time parser](../src/reminders/time.js).
4. The [planner](../src/reminders/planner.js) composes the store modules. [Items](../src/reminders/items.js) seals the person's own note and source identifiers. It writes the reminder and the jobs for this occurrence in one SQLite transaction. The due time and job state are queryable. Data at rest is encrypted selectively, and the service holds the keys.
5. [The queue](../src/reminders/queue.js) leases a due job. A version change invalidates earlier controls and pending deliveries. [DM delivery](../src/discord/messages.js) rechecks the lease after opening the private channel. It can remove copies sent by Bellmark when the occurrence is gone. Discord controls access to the original message.

## What makes an important reminder call

A user must verify their own US or Canadian phone, enable important calls, mark the reminder important and leave calls allowed on that reminder. A test call is a separate one-time request. It consumes the same call allowance. The initial DM is independent of calling.

| At this point | What happens |
| --- | --- |
| Due time | Bellmark attempts the DM. With a zero-minute delay it can also call immediately. |
| Five or fifteen minutes later | Enabled DM follow-ups and a delayed call can run while the occurrence remains unacknowledged. Changing the delay adjusts future occurrences only. |
| Done, cancellation or rescheduling | Earlier jobs become invalid. A call already submitted to the carrier cannot be recalled. |
| Paused, outside calling hours or over a limit | The call is skipped. It is not replayed later. An explicit quiet-hours opt-in changes only the hours check. |

The worker can check the call lease without decrypting the reminder. It sends an opaque phone reference, a job ID, kind, scheduled time and limits across a [private socket](../src/shared/rpc.js). The [broker](../src/phone/store.js) owns the phone key and the [separate phone database](../src/phone/schema.sql). [Delivery](../src/phone/delivery.js) checks current consent and freshness. [Budget](../src/phone/budget.js) reserves funds before [Twilio](../src/phone/twilio.js) receives a [fixed template](../src/phone/templates.js). The carrier receives the phone number and call instructions. Reminder text and Discord identifiers stay out of that request.

An uncertain submission retains its reservation. [Reconciliation](../src/phone/receipts.js) checks known provider receipts without resubmitting the call. [Billing](../src/phone/billing.js) exports provider usage through the deployment's accounting adapter. The private [limits interface](../src/web/admin.js) reports aggregates. SMS is disabled in this build, including verification.

## Calendar and cleanup

- [Sessions](../src/web/session.js) use Discord sign-in. [The router](../src/web/router.js) separates public pages, owner requests and private writes. Browser assets are assembled in an explicit order by [tools/assets.py](../tools/assets.py).
- [Drafts](../src/reminders/drafts.js) expire and are scoped to one account. The browser receives an opaque reference when finishing a Discord form on the web.
- [Signed revocation events](../src/discord/events.js) and account deletion trigger [local removal](../src/reminders/retention.js). Pending phone cleanup remains queued until the broker acknowledges it. See the [privacy policy](../static/pages/privacy.html) for retention periods and external providers.
- [Runtime measurements](../src/shared/runtime.js) report what each service observed. [Verification](../VERIFY.md) explains how to check the signed archive independently and what a server can still conceal.
