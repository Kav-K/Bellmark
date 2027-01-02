import SwiftUI
import UserNotifications

extension Notification.Name {
  static let bellmarkToken = Notification.Name("Bellmark.token")
  static let bellmarkRegisterError = Notification.Name("Bellmark.registerError")
  static let bellmarkOpenToday = Notification.Name("Bellmark.openToday")
  static let bellmarkRefresh = Notification.Name("Bellmark.refresh")
}

// A repeated foreground callback must not ring twice. Keep only opaque,
// per-delivery identifiers, briefly, in memory. Never compare note content.
struct ForegroundAlerts {
  private var seen: [String: ContinuousClock.Instant] = [:]

  mutating func shouldPresent(_ event: String?, now: ContinuousClock.Instant = .now) -> Bool {
    guard let event, event.utf8.count == 43 || event.utf8.count == 22,
      event.range(of: "^[A-Za-z0-9_-]+$", options: .regularExpression) != nil
    else { return true }
    seen = seen.filter { $0.value > now }
    guard seen[event] == nil else { return false }
    if seen.count >= 64, let oldest = seen.min(by: { $0.value < $1.value })?.key {
      seen.removeValue(forKey: oldest)
    }
    seen[event] = now.advanced(by: .seconds(30))
    return true
  }
}

final class NotificationDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate,
  ObservableObject
{
  // A response can arrive before SwiftUI installs its first view during a cold launch.
  @Published var pendingPhoneOpen = false
  private var foreground = ForegroundAlerts()
  func application(
    _ app: UIApplication,
    didFinishLaunchingWithOptions opts: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    let center = NotificationCenter.default
    center.addObserver(
      self, selector: #selector(cover(_:)), name: UIScene.willDeactivateNotification, object: nil)
    center.addObserver(
      self, selector: #selector(uncover(_:)), name: UIScene.didActivateNotification, object: nil)
    UNUserNotificationCenter.current().delegate = self
    return true
  }
  // The root view can have a sheet above it. Put the privacy screen on
  // each scene window before UIKit takes its app-switcher snapshot.
  @objc private func cover(_ notification: Notification) {
    guard let scene = notification.object as? UIWindowScene else { return }
    scene.windows.forEach { PrivacyScreen.cover($0) }
  }
  @objc private func uncover(_ notification: Notification) {
    guard let scene = notification.object as? UIWindowScene else { return }
    scene.windows.forEach { PrivacyScreen.uncover($0) }
  }
  func application(
    _ app: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken data: Data
  ) {
    let address = data.map { String(format: "%02x", $0) }.joined()
    NotificationCenter.default.post(name: .bellmarkToken, object: address)
  }
  func application(
    _ app: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error
  ) {
    NotificationCenter.default.post(name: .bellmarkRegisterError, object: nil)
  }
  func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
    withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    guard notification.request.trigger is UNPushNotificationTrigger else {
      done([.banner, .list, .sound])
      return
    }
    let event = notification.request.content.userInfo["event"] as? String
    DispatchQueue.main.async {
      guard self.foreground.shouldPresent(event) else {
        done([])
        return
      }
      NotificationCenter.default.post(name: .bellmarkRefresh, object: nil)
      done([.banner, .list, .sound])
    }
  }
  func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
    withCompletionHandler done: @escaping () -> Void
  ) {
    let request = response.notification.request
    let onPhone =
      !(request.trigger is UNPushNotificationTrigger)
      && request.identifier.hasPrefix(PhonePlan.prefix)
    DispatchQueue.main.async {
      if onPhone {
        self.pendingPhoneOpen = true
      } else {
        NotificationCenter.default.post(name: .bellmarkOpenToday, object: nil)
      }
      done()
    }
  }
}

@MainActor final class PrivacyScreen: UIView {
  static func cover(_ window: UIWindow) {
    guard !window.isHidden && window.windowLevel == .normal else { return }
    uncover(window)
    let cover = PrivacyScreen(frame: window.bounds)
    cover.isUserInteractionEnabled = false
    cover.accessibilityElementsHidden = true
    cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    cover.backgroundColor = UIColor(Brand.green)
    let icon = UIImageView(
      image: UIImage(
        systemName: "bell.fill", withConfiguration: UIImage.SymbolConfiguration(pointSize: 44)))
    icon.tintColor = UIColor(Brand.gold)
    icon.sizeToFit()
    icon.center = CGPoint(x: cover.bounds.midX, y: cover.bounds.midY)
    icon.autoresizingMask = [
      .flexibleLeftMargin, .flexibleRightMargin, .flexibleTopMargin, .flexibleBottomMargin,
    ]
    cover.addSubview(icon)
    window.addSubview(cover)
  }
  static func uncover(_ window: UIWindow) {
    window.subviews.compactMap { $0 as? PrivacyScreen }.forEach { $0.removeFromSuperview() }
  }
}

extension Dashboard.Device {
  // Only a fresh device can ask on sign-in. Disabling alerts advances the
  // device revision. Never infer consent from a different sign-in or local alerts.
  func shouldOfferPush(_ status: UNAuthorizationStatus) -> Bool {
    available && !enabled && revision == 1 && status == .notDetermined
  }
}

enum Notifications {
  static var environment: String {
    #if PRODUCTION_APNS
      "production"
    #else
      "sandbox"
    #endif
  }
  static func allowed(_ status: UNAuthorizationStatus) -> Bool {
    status == .authorized || status == .provisional || status == .ephemeral
  }
  @MainActor static func clear() {
    UIApplication.shared.unregisterForRemoteNotifications()
    removePushPreviews()
  }
  static func removePushPreviews() {
    let center = UNUserNotificationCenter.current()
    center.getDeliveredNotifications { entries in
      let ids = entries.filter { $0.request.trigger is UNPushNotificationTrigger }.map {
        $0.request.identifier
      }
      center.removeDeliveredNotifications(withIdentifiers: ids)
    }
  }
}
