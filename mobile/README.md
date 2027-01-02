# Bellmark for iPhone and Android

Open **Today** to see what’s due and what’s still ahead. Use **All** for later reminders. Tap a reminder to inspect its schedule, skip one occurrence or cancel a series. **Done** and **Snooze** appear when a reminder is due. A recent completion or cancellation can be undone.

## Manage delivery from iPhone

- **Settings → Text messages** or **Phone calls** lets you verify your US or Canadian number. Enter the six digits from the call. Verification never switches on recurring alerts.
- **Text messages** opens the separate web agreement inside the app for first-time signup. Sign in with the same Discord account and check the last four digits. Save your choice and close the page to return. Pause, resume, unsubscribe and change the note format directly in the app. A pause keeps your format. Eligible notes can appear on your lock screen.
- **Phone calls** controls unacknowledged important reminders. Choose the delay, decide whether to allow quiet-hour calls, change how long to wait for a busy line or request one test. Test calls are separate from ongoing consent.
- For new synced reminders, **Use phone alerts** starts on when you have an eligible, active subscription. Switch it off to skip calls and texts on that reminder. Tap a future reminder and choose **Delivery options** to change its priority, follow-ups or phone delivery. The choices apply to the series. Snoozing on iPhone does not queue an extra text or call.
- **Discord** controls the briefing and follow-ups and sends a test DM. **AI & privacy** controls time suggestions and optional AI conversation.
- **Calendar subscription** creates a private read-only feed for Apple Calendar or Google Calendar. Copy the link before leaving. Copied links expire from the local clipboard after two minutes. Replace the link to change who can read it or revoke access altogether.
- **Linked phones** disconnects an old device. **Account & support** lets you delete the online account with fresh confirmation from the same Discord account.

## Try it without an account on iPhone

Tap **Use on this iPhone → New reminder**, type a note and choose **In 1 min**. Allow notifications to see a generic local alert. Tap a reminder to edit it. From a synced account, open **Settings → On this iPhone** to return to the separate local list. Up to 48 one-time reminders can be saved there. When you return to that list, Bellmark clears entries more than seven days past due.

## Connect a phone

1. Continue with Discord in the system browser. Confirm your time zone in Settings.
2. Allow notifications when prompted or turn on **Push notifications** in Settings. Choose **Send a test notification**. The phone receives alerts independently of Discord DMs.
3. Leave **Show note previews** off for a generic alert. Enabling previews allows Apple or Google to process a reminder note and display it on the lock screen.
4. Change morning DMs, follow-ups, call delay and AI preferences in Settings. Both apps support Discord and push. On Android use Discord or the website for texts and calls, and the website for calendar subscriptions.
5. To disconnect, sign out on this phone or remove its matching five-character suffix in [Linked phones](https://remind.kaveenk.com/app#settings/devices). You can have up to five linked devices. An alert already handed to a provider can still arrive.

A successful test request means the provider accepted it. Check Focus or Do Not Disturb, notification settings, the Android Reminders channel and your connection if it does not appear. If push is unavailable, verify the platform configuration before testing.

Bellmark hides the agenda in the app switcher. Older Android releases use a secure window, which also blocks screenshots. A missed sync or an upstream authentication error leaves the saved credential intact. A phone that Bellmark has disconnected needs a fresh sign-in. On iPhone, only a read-only sync may automatically retry after a temporary service response.

## iPhone

Use a Mac, Xcode with the iOS 26 SDK or later, XcodeGen 2.49 and an iOS 17 or newer target. From the repository root, generate the icon from the shared SVG, then the Xcode project.

```sh
cd mobile/ios
xcrun swift MakeIcon.swift
xcodegen generate
open Bellmark.xcodeproj
```

Select the Bellmark scheme. For a device, select a team provisioned for the bundle ID and Push Notifications. Debug and Release device builds use the APNs sandbox. The scheme’s Archive action uses the TestFlight configuration with `PRODUCTION_APNS`. Export for App Store Connect with external testing enabled and a distribution profile. Inspect the exported app for the production APNs entitlement, beta reporting and disabled debugger attachment. The development-signed app inside an archive can have different entitlements from the exported binary.

For a simulator, choose **Product → Test**. The synced reminder UI tests use a debug-only fixture. The on-device test also creates a fictional reminder, checks persistence across a restart, waits for it to become due and cleans up. To explore it manually, add `-BellmarkPreview` as a launch argument, optionally with `-Blank` for first use. Use a dedicated simulator and allow the notification prompt for the permission test. Preview mode never uses a Discord account or registers for remote push.

Test SMS signup separately on a QA account. Close the agreement without consenting, verify that **Text messages** is still open, then open and close it again. Check that the number and subscription are unchanged. With a simulated carrier, enroll through the same web form and confirm the app picks up the new state on return. Production verification and signup send real calls or texts.

## Verify the Android download

[Download Bellmark 1.0, build 2](https://remind.kaveenk.com/downloads/bellmark-1.0-2.apk) for Android 9 or newer. This is a direct APK download. Push requires Google Play services. Verify the file with SHA-256 and the signing certificate with Android SDK Build Tools (`apksigner verify --print-certs Bellmark-1.0-2.apk`).

- APK SHA-256 is `0cb67aab56542b0ddd36548a20846aa7a8f88747920bf75aec820b151a0c1f0a`.
- Certificate SHA-256 is `c4a09af7ff2ae7e9f185cbfe793db7410ac528a881814fd3cc4b1986160c944b`.

The [server checks the APK](../src/web/android.js) before offering the download. The public source includes the expected digest. The APK is signed with a separate release identity and is outside the server build attestation.

## Android

Use JDK 21, Gradle 8.13, Android SDK platform 36 and build-tools 36.0.0. The minimum supported version is Android 9. Set `ANDROID_HOME` and use an Android emulator with Google APIs for messaging.

```sh
cd mobile/android
gradle assembleDebug lintDebug
gradle connectedDebugAndroidTest
```

For the UI tests use an empty, unlinked SDK emulator in English. Debug builds accept offline sample data only there. The following command opens that preview after installing the debug APK.

```sh
adb shell am start -n com.kaveenk.bellmark/.MainActivity --ez preview true
```

The project builds without Firebase credentials. To include push, point `BELLMARK_FIREBASE_CONFIG` at an external Android client configuration file downloaded for this package from Firebase. The build embeds the client identifiers. Never use a service account file. FCM automatic registration and Analytics collection are off by default.

`gradle assembleInternal lintInternal` creates a non-debuggable local test APK signed with the local debug identity. It omits sample data. Use a separate, protected signing identity for store distribution. The release variant has no signing configuration in this repository.

## Data and operations

The apps use the system browser and a verifier-bound, single-use code. The phone keeps a revocable device credential in the iOS Keychain or protected by Android Keystore. Synced reminder lists stay in memory. On iPhone the optional device-only list uses complete file protection and is excluded from backups. Local notification requests carry an opaque ID and a generic message. See the [device API](../src/companion/api.js), [account flow](../src/companion/devices.js), [push worker](../src/companion/push.js), [privacy policy](../static/pages/privacy.html) and [operations notes](../OPERATIONS.md).

Build provenance for the public server archive covers the service only. This directory holds source for separate platform builds. A fork needs its own application identities, service origin, Discord application, redirect settings and push providers. Keep all provider private keys on the server.
