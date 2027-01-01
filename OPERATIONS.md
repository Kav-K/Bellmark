# Deployment interfaces

Bellmark has a web and Discord process, a phone process and a time process. The public bundle includes all three, the scheduler, the calendar, owner controls, public account and provider clients, and the locked runtime dependencies. Deployment is explicit. A push cannot connect to a production server.

## Runtime boundaries

- [server.js](server.js) starts as a non-root service with a private state directory, a local HTTP listener and a systemd-provided Unix socket on FD 3. It receives a 32-byte random storage key and the Discord bot token as systemd credentials. The reverse proxy supplies the fixed hostname and trusted client address. Production does not record request URLs in origin access logs.
- [time-service.js](time-service.js) uses an isolated identity, a financial database and a systemd credential named `openai-key`. FD 3 is a Unix socket for the scheduler. The service can reach OpenAI but cannot read account or phone storage. Install the process even when using zero time allowances so the release record can measure it. See [the time service contract](docs/time-suggestions.md) for inputs, limits and tests.
- [phone-service.js](phone-service.js) uses another unprivileged identity, another state directory, and another storage key. FD 3 is a socket accessible only to the scheduler. FD 4 is a private, one-use pipe from the host credential broker. Its first 32 bytes contain the phone storage key. The remainder contains the JSON input to [provider](src/phone/twilio.js), including the ordered `voiceNumbers` array (one or two unique caller IDs) and the separate `service` reference for Bellmark. The first voice number must be the registered `from` number. Missing pool configuration defaults to just that number. No account secret travels through Actions.
- The scheduler calls the phone service with a keyed account reference, job identifier, notification kind, time and policy. Verification is the only flow that accepts a new destination. Scheduled calls require a current verified opt-in inside the broker. An authenticated, explicitly confirmed test can call only its owner’s verified number and consumes the same quota, without subscribing them. The SMS sender, verification prompts and voice templates are fixed. The shared financial ceiling covers verification, signup, texts, test calls and important reminders. A reservation survives a timeout to avoid paying for the same send twice.
- Verification uses calls only. Fresh deployments start with both text limits at zero. Keep SMS off until the service, sender, campaign, opt-out handling and destinations are approved. Set `smsEnabled` and `usSmsApproved` in the protected carrier input after checking the corresponding approvals. Set both the per-user and shared SMS limits through the owner UI. A signup counts as a text. Set either allowance to zero to pause all texts. Existing users retain access to opt-out.
- Set `smsNotesApproved` only after the sender is cleared for typed reminders. With that permission users can choose typed notes at signup or later. Existing SMS subscribers can also save a revocable preference while approval is pending. Until approval the preference sends no details. The notes-only route excludes saved messages and falls back to generic delivery on possible links and phone numbers. A notes-only grant never expands to include links.
- The default SMS registration sends generic alerts only. Keep `smsDetailsApproved` unset until your provider approves the updated message flow, including user-authored notes and direct Discord links, for your sender and destinations. A separate format checkbox is shown only with this flag and the normal SMS gates. No existing subscription acquires a grant automatically. Confirm the sender’s [message redaction configuration](https://www.twilio.com/docs/messaging/guides/privacy-message-redaction). Detailed sends request `ContentRetention=discard`. Providers can still retain data under their own policies. Do not assume SMS is confidential.
- Reserve US$0.05 per estimated SMS segment, up to six for a detailed note. One multipart notification consumes one logical send against each daily text limit. An unexpected segment count or price beyond the hold pauses new paid attempts for review. A late price updates the original ledger event.
- The [scheduler](src/reminders/queue.js) admits fresh calls in due order. Upgrade the Monitor adapter before saving limits beyond the older ranges. When all saved values still fit, the Monitor response carries the previous input ranges under `spec` and the full current ranges under `expandedSpec`. New clients prefer the latter. After an increase beyond those ranges, `spec` carries the full ranges. Both formats always carry the actual saved policy. To roll back to a smaller schema, first lower only the affected limits in the current editor. Monitor reports the call and text queues, occupied slots and whether Twilio has refused new starts. It flags shared and personal usage at 75%, 90% and exhaustion. The last 24 hours of peaks are calculated from existing reservations. An alert on one personal allowance does not pause unrelated users. A day is a rolling 24 hours. The lifetime limit has no scheduled reset. A held slot can outlast a dropped connection. Do not clear it manually or replay ambiguous attempts. Test the [delivery scenarios](tests/phone) with `node --test tests/phone/*.test.js` without live credentials.
- [The billing adapter](src/phone/billing.js) adapts provider receipts to the host’s shared normalizer and durable cost outbox. The phone and [time](src/assistant/billing.js) processes each use their own producer and outbox. The normalizer and reporter are external platform dependencies. For a separate deployment supply your own accounting adapter, identity service and sender. The provider must permit your use case and destinations.
- The owner identity endpoint is on a separate origin. [owner.js](src/web/owner.js) implements a one-use authorization exchange, session expiry, central revocation and write protections. [Router](src/web/router.js) exposes policy reads and updates to the authenticated owner. Monitor is a separate host application using the same operations over a user-restricted Unix socket. It receives aggregates only. The contract is in [RPC](src/shared/rpc.js) and [policy](src/reminders/policy.js).
- [runtime.js](src/shared/runtime.js) compares the active code tree and the deployment receipt. Each process starts from the installed app directory. The parent contains the generated receipt, which must be immutable to the service user. Both processes report their own measurements.

## Releasing

1. Review the exact diff including the workflows and dependency lock. Merge to the public default branch. Pull requests only receive a read-only test job.
2. Inspect the hosted build and verify the signed release according to [VERIFY.md](VERIFY.md). Confirm the commit is still the intended branch head. The public bundle is a deterministic tar archive.
3. The installer runs `python3 -B tools/verify.py COMMIT --folder RELEASE_FILES --install NEW_DIRECTORY` with the trusted GitHub CLI. The target must be new and root-controlled. Verify the receipt, retain the previous release and switch the two service working directories together. Start only after configuration validation. Fail closed on verification errors.
4. Run [tools/publish.js](tools/publish.js) with the app's Discord credential to register personal commands if definitions changed. It refuses to overwrite unrelated global commands. Run it separately with `--events` to subscribe to signed Discord deauthorization events at the fixed public endpoint after deploying the handler. It refuses to replace unrelated subscriptions. Never run it against someone else's application or paste credentials in public logs.
5. Confirm the public build record, Discord connection, phone process and time process. Each push to main starts a separate read-only **Verify live deployment** run. It waits about ten minutes for operator rollout. If deployment takes longer, run it manually from GitHub Actions for main after rollout. Inspect its result for that exact commit. For an older release, compare with its actual commit and explain any difference from main. The default live check explicitly fails on drift.

## Mobile notifications

The [companion projects](mobile) use the same Discord application and web callback as Bellmark. The server returns a short-lived grant only to the fixed app scheme. Keep requests to the calendar, OAuth callback and device endpoints out of access logs, proxies and analytics. The native API takes POST requests with JSON and `X-Bellmark-App: 1`. That header identifies the transport. It grants no privileges. Authentication uses the grant and verifier for exchange and an individual bearer credential thereafter.

Only the main service reads push credentials. Issue an Apple push TLS certificate for this app alone. Supply its public PEM as `apns-cert` and the matching private PEM as `apns-key`. For Android, supply `fcm-config` as a JSON object with the project ID under `project` and the account name before the at sign under `service`. Supply its server-side RSA key as `fcm-key`. Grant just `cloudmessaging.messages.create`. Keep these credentials outside source, build archives, logs and client bundles.

Each provider can be deployed independently. A missing provider disables enrollment on that platform. Track certificate expirations, push configuration errors and delivery outcomes. Check a generic test on a dedicated device before enabling previews. A provider receipt only confirms acceptance. Revoke the test device when finished.

### Check concurrency and delivery

The ordinary suite runs a small mixed set of mobile and browser accounts. Run `BELLMARK_QA_USERS=1000 node --test tests/web/concurrent.test.js` to exercise more accounts in bounded waves. The tests open a loopback port, use isolated in-memory and temporary on-disk databases, and replace Discord and push providers with fixtures. They check single-use grants, concurrent writes, isolation, suspension, revocation and database integrity. The on-disk test holds all mobile delivery workers open while people complete, snooze or cancel reminders, switch off previews, sign out or refresh their push address. It checks the final destination and preview choice for every eligible device. Neither test targets a public endpoint.

To exercise a wider burst, set `BELLMARK_QA_WAVE=128` with `BELLMARK_QA_USERS=1000` on the same loopback test. The test also starts a refresh on both phones for every account at once while scheduled notifications are in flight. The client pools up to 256 sockets. The report separates outstanding requests from open connections. Bellmark admits 120 ordinary requests and reserves eight separate slots for Discord revocations and Twilio keypad callbacks. At most 176 ordinary requests can wait for two seconds and 16 callbacks can wait for 750 ms. An expired or full queue returns HTTP 503 with a two-second retry hint before dispatch. A disconnected waiter is removed. The final 384-socket resource guard also counts idle connections. The service aggregates refused requests and dropped connections under `web_busy`. Edge rate and connection rules remain independent.

Watch the owner dashboard for push queue age, provider configuration, delivery issues and Apple certificate expiry. A queue that has waited a minute warrants investigation. Review repeated refusals by channel. An uncertain receipt can mean an alert already appeared, so avoid manually replaying it. Test new credentials with a dedicated device and generic alerts. Use the certificate’s actual expiry date when planning renewal. Keep the previous valid credential through verification.

A temporary Discord connection failure no longer requires a process restart. The Gateway client attempts recovery while other channels run. Monitor the connection and the number of waiting jobs separately. A new installation needs one successful application identity check to cache the public event verification key.

### Forward the device session

A successful Discord sign-in alone cannot verify the proxy. The exchange has no Authorization header. If a reverse proxy strips all credentials, the app can sign in once and then return to the welcome screen on its first sync or edit. Keep only well-formed Bellmark credentials on the exact companion actions below. Keep access logging, query logging and request dumps off.

For nginx, put both maps in the HTTP context of a dedicated Bellmark configuration.

```nginx
# Forward only Bellmark device sessions on the exact native actions.
# Browser routes, token exchange and the owner site never receive this header.
map $http_authorization $bellmark_app_bearer {
    default "";
    "~^Bearer [A-Za-z0-9_-]{43}$" $http_authorization;
}
map "$request_method:$request_uri" $bellmark_app_auth {
    default "";
    "~^POST:/companion/v1/(?:sync|preferences|action|alerts|test|signout)$" $bellmark_app_bearer;
}
```

In the Bellmark upstream location, set `proxy_set_header Authorization $bellmark_app_auth;` in place of any unconditional Authorization override. The server still checks the device credential, session version, expiry and account state. The proxy has no role in authenticating a user.

After a change, use a dedicated phone to sign in through the public hostname, pull to refresh, switch on alerts and send a generic test. Background and reopen the app. Complete a fictional reminder and confirm the list stays signed in. Verify the exchange, owner, browser and unrelated paths never receive a bearer header. Avoid recording credentials or personal notes.

## Forking

Use a new Discord application and your own hostnames, OAuth callback, system service users, fixed origins, signing workflow identity and scopes. The public app ID belongs to Bellmark. Do not reuse it for a fork. Keep user installation and only the commands scope for command access. The login flow adds identify and uses PKCE without an OAuth client secret. No privileged Gateway intents are required.

The code is configured for this deployment. Running the tests needs no private infrastructure. Operating a fork does require replacements for the shared identity, credential, billing, monitor and reverse proxy services, plus a paid carrier if you offer phone alerts.
