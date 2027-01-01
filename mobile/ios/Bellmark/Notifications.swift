import SwiftUI
import UserNotifications

extension Notification.Name {
  static let bellmarkToken = Notification.Name("Bellmark.token")
  static let bellmarkRegisterError = Notification.Name("Bellmark.registerError")
  static let bellmarkOpenToday = Notification.Name("Bellmark.openToday")
  static let bellmarkRefresh = Notification.Name("Bellmark.refresh")
}

final class NotificationDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate
{
  func application(
    _ app: UIApplication,
    didFinishLaunchingWithOptions opts: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    UNUserNotificationCenter.current().delegate = self
    return true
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
    DispatchQueue.main.async {
      NotificationCenter.default.post(name: .bellmarkRefresh, object: nil)
    }
    done([.banner, .list, .sound])
  }
  func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
    withCompletionHandler done: @escaping () -> Void
  ) {
    DispatchQueue.main.async {
      NotificationCenter.default.post(name: .bellmarkOpenToday, object: nil)
    }
    done()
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
    let center = UNUserNotificationCenter.current()
    center.removeAllDeliveredNotifications()
    center.removeAllPendingNotificationRequests()
  }
}
