# Bellmark for iPhone and Android

Open **Today** to see what’s due and what’s still ahead. Use **All** for later reminders. Tap a reminder to inspect its schedule, skip one occurrence or cancel a series. **Done** and **Snooze** appear when a reminder is due. A recent completion or cancellation can be undone.

## Connect a phone

1. Continue with Discord in the system browser. Confirm your time zone in Settings.
2. Turn on **Push notifications** and grant the OS permission. Choose **Send a test notification**. The phone receives alerts independently of Discord DMs.
3. Leave **Show note previews** off for a generic alert. Enabling previews allows Apple or Google to process a reminder note and display it on the lock screen.
4. Change the morning DM, follow-ups, call delay and optional AI settings in the app. New reminders made here use Discord and enabled app alerts. Use Discord or the website for custom schedules, calls and SMS. Manage calendar subscriptions on the web.
5. To disconnect, sign out on this phone or remove its matching five-character suffix in [Linked phones](https://remind.kaveenk.com/app#settings/devices). You can have up to five linked devices. An alert already handed to a provider can still arrive.

A successful test request means the provider accepted it. Check Focus or Do Not Disturb, notification settings, the Android Reminders channel and your connection if it does not appear. If push is unavailable, verify the platform configuration before testing.

## iPhone

Use a Mac, Xcode with the iOS 26 SDK, XcodeGen 2.49 and an iOS 17 or newer target. From the repository root, generate the icon from the shared SVG, then the Xcode project.

```sh
cd mobile/ios
xcrun swift MakeIcon.swift
xcodegen generate
open Bellmark.xcodeproj
```

Select the Bellmark scheme. For a device, select a team provisioned for the bundle ID and Push Notifications. The default is development signing and the APNs sandbox. For distribution, use a distribution profile, the production APNs entitlement and the `PRODUCTION_APNS` Swift compilation condition together. Inspect the final signed entitlements before distributing.

For a simulator, choose **Product → Test**. The UI tests use a debug-only fixture. To explore it manually, add `-BellmarkPreview` as a launch argument, optionally with `-Blank` for first use. Use a dedicated simulator and allow the notification prompt for the permission test. Preview mode never uses a Discord account or registers for remote push.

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

The apps use the system browser and a verifier-bound, single-use code. The phone keeps a revocable device credential in the iOS Keychain or protected by Android Keystore. Reminder lists stay in memory. See the [device API](../src/companion/api.js), [account flow](../src/companion/devices.js), [push worker](../src/companion/push.js), [privacy policy](../static/pages/privacy.html) and [operations notes](../OPERATIONS.md).

Build provenance for the public server archive covers the service only. This directory holds source for separate platform builds. A fork needs its own application identities, service origin, Discord application, redirect settings and push providers. Keep all provider private keys on the server.
