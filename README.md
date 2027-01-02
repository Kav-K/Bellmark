# Bellmark

[Add to Discord](https://remind.kaveenk.com/connect) · [My reminders](https://remind.kaveenk.com/app) · [Compare the live build](https://remind.kaveenk.com/verify) · [Privacy](https://remind.kaveenk.com/privacy)

Bellmark is a personal reminder app for Discord. Choose a message, say when you want to come back, and get a DM with a jump link. Install it on your account. You don’t have to add a bot to each server.

## Start here

1. Add Bellmark to your account. You can DM “Remind me to return the books in 20 minutes” straight away. If you use a local time, Bellmark can ask for your city. Use `/setup` to test delivery.
2. Right-click or long-press a message, then choose **Apps → Bellmark → Remind me**. Some clients show **Remind me** directly under Apps. Choose a delay, type a time, or select the calendar option to finish on the web.
3. Use **Done**, **Snooze**, **Reschedule** or **Jump to message** in the reminder DM. The link still requires permission to view the original message.
4. Use `/reminders` privately or open the calendar to search and filter your list, edit a reminder, cancel a series, or pause delivery.

### If Discord says a command is outdated

Check [My reminders](https://remind.kaveenk.com/app) before trying again. Copy any unsent text and dismiss the old command. Use **Ctrl + R** on Windows or Linux, **⌘ + R** on Mac, or reload your browser tab. On a phone, swipe Discord away in the app switcher and reopen it. Type `/remind` again and pick Bellmark from the command menu.

You can skip the command menu. Send “Remind me to return the books Saturday at noon” in your Bellmark DM. Try “move it to Sunday at 2pm”, “what’s due today?” or “cancel the books reminder”. A partial match lets you choose the right item. Send the single word `remind` for the private form.

Clear DM requests can take effect immediately, with no AI setup. “Cancel all pending reminders” covers the whole open list, including recurring series. Use **Undo all** or reply `undo` within five minutes. Date-specific cancellation affects matching open occurrences. New reminders use the phone alerts you already enabled. Add “Discord only” to skip texts and calls, or use **Edit details** to change delivery. Send `refresh` for the instructions. Both shortcuts work with AI chat off. If you added Bellmark a while ago and never used it, run `/setup` once to confirm the installation. You can also [open the web form](https://remind.kaveenk.com/app#new).

### Commands

| Command | Example |
| --- | --- |
| `/remind` | `thing:Send the draft when:next Friday at 4pm` |
| `/remind` with one input | `thing:Water the plants every Sunday at 9am` |
| `/manage` without a request | Open the same private controls as `/reminders`. No AI request. |
| `/manage` | `request:Move my two design reviews to next Friday at 3pm` |
| `/reminders` | List and manage reminders in a private response |
| `/timezone` | `timezone:America/Toronto` |
| `/phone` | Verify by voice, toggle important calls and pause or resume an existing SMS subscription |
| `/setup` | Choose follow-ups, test DMs or set `briefing:8:00 AM` |
| `/version` | Compare the bot’s running commit with the website and GitHub |

**Manual controls.** In `/reminders` or `/manage`, select a reminder. **Edit details** changes the note, repeat, priority, follow-ups or phone permission without moving it. **Reschedule** moves it. **Snooze** moves only this occurrence. No web login is required. The phone switch uses only existing consent.

**Changing several reminders.** Start with `/manage request:` and describe the changes. Choose **Continue with AI** to share your request and active reminder notes, times, repeats and priorities with OpenAI. Answer a question if more than one reminder matches. The private card updates in place. Check the changed dates or settings, then choose the named action or discard it. Larger requests may need smaller groups. Create, edit, snooze, complete, cancel or find reminders. New reminders follow your existing phone preferences. Add “Discord only” to skip phone alerts. The review shows the choice before you save. A changed list invalidates the proposal.

**Upcoming and due reminders.** Upcoming reminders offer editing and rescheduling. **Skip this one** moves a repeating reminder to its next occurrence. When it’s due, **Done this time** completes just that occurrence. **Cancel series** stops the entire schedule.

**Undo a recent change.** Choose **Undo** on the private receipt or in the calendar. You have up to five minutes to undo the last change to each reminder.

- Completed or cancelled reminders are under **Recently removed** in `/reminders` and on the calendar. Restoring a cancelled series brings back its schedule. Past occurrences return quietly. Snooze to get another alert.
- For a skipped or completed occurrence, open the next reminder and undo before it comes due. Edits and early snoozes can be undone until either the old or new time arrives.
- A group of changes can be undone together while every change is still eligible. Undo never resends a delivered alert or recalls a notification already in flight.

**Your morning.** Pick an hour from 5 to 11 AM in your saved time zone. One private DM lists upcoming reminders for that day when there are any. Choose **Off** to stop.

**Duplicate check.** When saving a new reminder, Bellmark checks for the same message or a matching typed note within ten minutes. Keep the first reminder or deliberately schedule both. This check runs without AI.

Calendar schedules use the saved IANA time zone. The time preview shows the exact interpretation of phrases such as “next Friday”. Daily and monthly repeats follow local clock time. For a one-off reminder, try “tomorrow at 10 AM Pacific”. Check both clocks before saving. An explicit time skipped by the spring clock change requires a different choice. If the clock repeats, Bellmark labels each occurrence with its UTC offset. Snoozing moves one occurrence. Completing a series item advances it. Cancelling the series removes it.

“Today at midnight” means the end of today in your saved time zone. For “Friday at midnight”, check the days on either side of midnight and choose the one you meant. Use **Reschedule** in Discord or **Change** on the calendar to correct the time.

For something less exact, try `/remind thing:Review the slides when:halfway through next Tuesday afternoon`. If local parsing fails, Bellmark can ask OpenAI about the time. A suggestion stays in a private draft until you choose it. You can use this for new reminders, rescheduling and snoozing. Turn off automatic time help in [Settings](https://remind.kaveenk.com/app#settings) to be asked first in Discord. The web calendar always waits for **Suggest times**.

Run **`/phone`** or choose **Phone alerts** in `/setup`. Bellmark asks for your own number and its six-digit voice code in private Discord forms. Discord processes both inputs. You can instead use [Phone settings](https://remind.kaveenk.com/app#phone) to keep those fields off Discord. Never enter a login code. Verification leaves both delivery options off.

Important reminders default to follow-up DMs after five and fifteen minutes if still unacknowledged. You can verify a US or Canadian number by voice and request one test call without subscribing. A separate opt-in permits automated calls only for important reminders. Calls use a fixed announcement. Choose the due time or a delay of five or fifteen minutes. Test calls use the same allowance as scheduled calls. See the [terms](https://remind.kaveenk.com/terms) for quiet hours and opt-out details. If multiple calls are due, [the queue](docs/architecture.md#simultaneous-calls) uses both voice numbers and keeps eligible reminders in order. Scheduled calls to one number are spaced by at least two minutes. The queue holds eligible calls for up to 25 minutes and texts for up to 12 minutes. You can opt into a longer call wait of up to 75 minutes total if the lines stay busy. Other recipients keep their place while one number waits.

To subscribe to SMS, open [Phone settings](https://remind.kaveenk.com/app#phone) after verification and choose **Text reminders → Save text preferences**. You’ll receive a signup confirmation. Calls and texts are optional and have separate consent. Texts are generic by default. To read the task without opening Discord, select **Include my typed reminder and time** during signup. If you already get texts, select it and press **Save text format**. A typed reminder includes your note, local due time, priority and repeat schedule. Saved Discord messages and notes containing possible links or phone numbers still get a generic alert. Only choose this if you’re comfortable sharing those details with the phone provider and showing them on your phone. You can choose Discord only on a reminder or use `phone: False` in /remind. **Pause SMS** keeps your existing consent and message format. **Resume SMS** applies to future alerts only. To end the subscription use `/phone → More → Unsubscribe SMS` or reply STOP. Reply HELP for assistance. [SMS terms and signup](https://remind.kaveenk.com/terms#sms).

## More ways to use Bellmark

- Set **persistent** in `/remind` to get private nudges until you respond. A new occurrence takes over for a series. A one-time reminder stays available for seven days. Nudges never place extra paid calls or texts.
- Try **when** with “every third Friday of the month at 3pm”, “the first and third Monday of each month at noon”, “every 2 hours between 9am and 9pm on weekdays”, “every 30 days after completion” or “Monday, Wednesday and Friday at 4pm until March 15”. Business days mean Monday to Friday, including public holidays.
- Use `/today` to see your day and act on open items. Set a morning briefing hour in `/setup`.
- Basic DM requests work without OpenAI. For complex requests you can approve a one-time review or opt into AI chat in `/chat`. AI chat shares your request, brief context, local time and active reminder details with OpenAI. Review AI proposals before saving. Type **forget** to clear context or **stop chat** to switch off AI. Direct requests still work.
- Open [Calendar subscriptions](https://remind.kaveenk.com/app#settings/calendar) to create a read-only private link for Google Calendar or Apple Calendar. Hidden titles are the default. Revoke the link if you share it accidentally. Calendar providers cache events, so use Bellmark for time-sensitive alerts.

## On your phone

[iPhone beta on TestFlight](https://testflight.apple.com/join/HmuqtTEK) · [Android APK](https://remind.kaveenk.com/downloads/bellmark-1.0-2.apk) · [Verify the Android download](mobile#verify-the-android-download)

The [iPhone and Android companions](mobile) show due reminders first. On iPhone, **Use on this iPhone** saves one-time reminders locally without signing in. Choose **Continue with Discord** to see your synced reminders. Open **Settings → Push notifications** to enable alerts for one phone. Use **Send a test notification** to check delivery. Notes stay hidden unless you enable previews for that device. A lost phone can be disconnected in [Linked phones](https://remind.kaveenk.com/app#settings/devices).

On iPhone you can also [manage phone and calendar settings](mobile#manage-delivery-from-iphone). Verify your number in **Settings → Text messages** or **Phone calls**. Text signup uses the same separate website agreement inside the app. Choose **Use phone alerts** for a synced reminder, or open **Delivery options** on one you already scheduled.

Both projects include build instructions and a local preview. The server release checks below cover the deployed service. Native apps require separate builds and signing.

## What the service receives

- The app registers [user-install commands](src/discord/commands.js) and connects to [Discord’s Gateway](src/discord/gateway.js) with only the [direct messages intent](https://docs.discord.com/developers/events/gateway#gateway-intents). The [chat handler](src/discord/chat.js) accepts new messages addressed directly to Bellmark. It doesn't request guild messages, privileged message content or history. Signing in asks for `identify`. Installation adds `applications.commands`.
- Discord can include the selected message in an interaction. [The intake boundary](src/discord/intake.js) passes on the link identifiers and skips the resolved content, author and files. [A test](tests/discord/privacy.test.js) throws if any of those properties are accessed.
- Your own note and the link are encrypted in the [scheduler](src/reminders/items.js). The service reads them for your calendar and delivery. This is server-side encryption. Anyone with full control of the server could change the software.
- For time suggestions the [AI service](src/assistant/request.js) gets only the time expression and local calendar context. An [allowlist](src/assistant/access.js) restricts automatic help to submitted time fields. Anything extracted from a one-line note requires a separate click. Keep names, health information and other private details out of the time field. See [how time suggestions work](docs/time-suggestions.md).
- [Phone delivery](src/phone/delivery.js) runs separately, using an opaque account reference. Calls and generic texts need no notes or links. [Detailed texts](src/phone/content.js) require a separate, current opt-in and an approved sender configuration. The current typed-text option sends eligible notes and schedules to the broker. It keeps saved Discord messages and possible links or phone numbers generic. It never gets the body of the Discord message you selected. [Cost reporting](src/phone/billing.js) uses provider receipts and usage totals. The owner overview receives aggregate counts and policy settings.
- The [Users view](static/scripts/users.js) requests a [separate directory](src/web/directory.js) from the owner session. It contains Discord names, access state and individual quota counters. The owner can suspend and restore access, with no reminder bodies, phone numbers, source links or Discord IDs in this view.
- You can clear your account under **Settings**. A verified [Discord revocation event](src/discord/events.js) also cancels jobs, closes web sessions and schedules removal of phone enrollment. Read the [retention details](static/pages/privacy.html) before sharing sensitive material. Discord, the host and the delivery provider have their own trust boundaries.

## Verify a release

[![Signed build](https://github.com/Kav-K/Bellmark/actions/workflows/release.yml/badge.svg?branch=main&event=push)](https://github.com/Kav-K/Bellmark/actions/workflows/release.yml) [![Live check](https://github.com/Kav-K/Bellmark/actions/workflows/live.yml/badge.svg?branch=main)](https://github.com/Kav-K/Bellmark/actions/workflows/live.yml)

[Builds](https://github.com/Kav-K/Bellmark/actions/workflows/release.yml) · [Releases](https://github.com/Kav-K/Bellmark/releases) · [Live checks](https://github.com/Kav-K/Bellmark/actions/workflows/live.yml)

The public [verification instructions](VERIFY.md) cover GitHub-signed build provenance, independent rebuilds, exact public file comparisons and what these checks cannot establish. The [running version](https://remind.kaveenk.com/build.json) comes from the active processes. A successful build alone is not a deployment.

## Explore the source

[Follow one reminder through the system](docs/architecture.md) · [Contribute and run focused tests](CONTRIBUTING.md)

| Directory | What to look for |
| --- | --- |
| [src/discord](src/discord) | Allowed input fields, commands, private controls and bot messages |
| [src/reminders](src/reminders) | Time zones, repeats, account preferences, quotas and the delivery queue |
| [src/assistant](src/assistant) | Local calendar anchors, model request, independent budget and receipts |
| [src/phone](src/phone) | Number verification, consent, voice queue, text signup, text formats and receipts |
| [mobile](mobile) | Native iPhone and Android apps, offline fixtures and UI tests |
| [src/companion](src/companion) | Device sign-in, the native API, Apple and Firebase push delivery |
| [src/web](src/web) | Sign-in, HTTP routes and owner controls |
| [src/shared](src/shared) | Storage, validation, private sockets and runtime integrity checks |
| [static](static) | Calendar controls, pages, styles and bundled fonts |
| [tests](tests) and [tools](tools) | Offline tests, deterministic packaging and independent release checks |

## Development

Use Node 24.22.3 or later in the Node 24 line, npm and Python 3.11+. No provider credentials are needed for tests.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm test
npm run build
```

Tests use synthetic Discord interactions, local HTTP fixtures, disposable databases and mock model and carrier responses. They do not send DMs, make calls or contact the production scheduler. See [operations and platform interfaces](OPERATIONS.md) for deployment details. Please report privacy or security issues [privately](SECURITY.md).

## License

Bellmark code is available under the [MIT license](LICENSE). The bundled [DM Sans](static/assets/DM-Sans-OFL.txt) and [Fraunces](static/assets/Fraunces-OFL.txt) fonts keep their Open Font Licenses. Third-party dependencies retain their own licenses. Discord’s marks belong to Discord. Bellmark is independent of Discord.
