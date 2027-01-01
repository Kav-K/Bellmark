import SwiftUI
import UserNotifications

extension Notification.Name {
  static let bellmarkToken = Notification.Name("Bellmark.token")
  static let bellmarkRegisterError = Notification.Name("Bellmark.registerError")
  static let bellmarkOpenToday = Notification.Name("Bellmark.openToday")
  static let bellmarkRefresh = Notification.Name("Bellmark.refresh")
}

final class NotificationDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate,
  ObservableObject
{
  // A response can arrive before SwiftUI installs its first view during a cold launch.
  @Published var pendingPhoneOpen = false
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
    if notification.request.trigger is UNPushNotificationTrigger {
      DispatchQueue.main.async {
        NotificationCenter.default.post(name: .bellmarkRefresh, object: nil)
      }
    }
    done([.banner, .list, .sound])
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
