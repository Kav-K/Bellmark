# Deployment interfaces

Bellmark has a web and Discord process and an isolated phone process. The public bundle includes both, the scheduler, the calendar, owner controls, public account and provider clients, and the locked runtime dependencies. Deployment is explicit. A push cannot connect to a production server.

## Runtime boundaries

- [server.js](server.js) starts as a non-root service with a private state directory, a local HTTP listener and a systemd-provided Unix socket on FD 3. It receives a 32-byte random storage key and the Discord bot token as systemd credentials. The reverse proxy supplies the fixed hostname and trusted client address. Production does not record request URLs in origin access logs.
- [phone-service.js](phone-service.js) uses another unprivileged identity, another state directory, and another storage key. FD 3 is a socket accessible only to the scheduler. FD 4 is a private, one-use pipe from the host credential broker. Its first 32 bytes contain the phone storage key. The remainder contains the JSON input to [provider](phone.js), including the existing voice and messaging sender configuration. No account secret travels through Actions.
- The scheduler calls the phone service with a keyed account reference, job identifier, notification kind, time and policy. Verification is the only flow that accepts a new destination. Notification sends resolve a current verified opt-in inside the broker. The sender and message templates are fixed. The shared financial ceiling covers verification attempts, messages and calls. A reservation survives a timeout to avoid paying for the same send twice.
- [billing.js](billing.js) adapts provider receipts to the host’s shared normalizer and durable cost outbox. They run in the phone process only and are external platform dependencies. For a separate deployment supply your own accounting adapter, identity service and sender. The provider must permit your use case and destinations.
- The owner identity endpoint is on a separate origin. [owner.js](owner.js) implements a one-use authorization exchange, session expiry, central revocation and write protections. [web.js](web.js) exposes policy reads and updates to the authenticated owner. Monitor is a separate host application using the same operations over a user-restricted Unix socket. It receives aggregates only. The contract is in [rpc.js](rpc.js) and [planner.js](planner.js).
- [runtime.js](runtime.js) compares the active code tree and the deployment receipt. Each process starts from the installed app directory. The parent contains the generated receipt, which must be immutable to the service user. Both processes report their own measurements.

## Releasing

1. Review the exact diff including the workflows and dependency lock. Merge to the public default branch. Pull requests only receive a read-only test job.
2. Inspect the hosted build and verify the signed release according to [VERIFY.md](VERIFY.md). Confirm the commit is still the intended branch head. The public bundle is a deterministic tar archive.
3. The installer runs `python3 -B tools/verify.py COMMIT --folder RELEASE_FILES --install NEW_DIRECTORY` with the trusted GitHub CLI. The target must be new and root-controlled. Verify the receipt, retain the previous release and switch the two service working directories together. Start only after configuration validation. Fail closed on verification errors.
4. Run [publish.js](publish.js) with the app's Discord credential to register personal commands if definitions changed. It refuses to overwrite unrelated global commands. Run it separately with `--events` to subscribe to signed Discord deauthorization events at the fixed public endpoint after deploying the handler. It refuses to replace unrelated subscriptions. Never run it against someone else's application or paste credentials in public logs.
5. Confirm the public build record, Discord connection and phone process. Each push to main starts a separate read-only **Verify live deployment** run. It waits about ten minutes for operator rollout. If deployment takes longer, run it manually from GitHub Actions for main after rollout. Inspect its result for that exact commit. For an older release, compare with its actual commit and explain any difference from main. The default live check explicitly fails on drift.

## Forking

Use a new Discord application and your own hostnames, OAuth callback, system service users, fixed origins, signing workflow identity and scopes. The public app ID belongs to Bellmark. Do not reuse it for a fork. Keep user installation and only the commands scope for command access. The login flow adds identify and uses PKCE without an OAuth client secret. No privileged Gateway intents are required.

The code is configured for this deployment. Running the tests needs no private infrastructure. Operating a fork does require replacements for the shared identity, credential, billing, monitor and reverse proxy services, plus a paid carrier if you offer phone alerts.
