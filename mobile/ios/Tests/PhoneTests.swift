import UserNotifications
import XCTest

@testable import Bellmark

final class PhoneTests: XCTestCase {
  #if targetEnvironment(simulator)
    func testSessionRoundTripAndSignOut() throws {
      guard try SecureValue.load() == nil else {
        throw XCTSkip("Use an unlinked simulator to test the device credential.")
      }
      let value = try SecureValue.random()
      try SecureValue.save(value)
      defer { SecureValue.clear() }
      XCTAssertTrue(try SecureValue.load() == value)
      XCTAssertThrowsError(try SecureValue.save(SecureValue.random()))
      XCTAssertTrue(try SecureValue.load() == value)
      SecureValue.clear()
      XCTAssertTrue(try SecureValue.load() == nil)
    }
  #endif

  func testRepeatedDeliveryCallbackIsSilentWithoutHidingAnotherReminder() {
    var history = ForegroundAlerts()
    let t = ContinuousClock.now
    let first = String(repeating: "a", count: 43)
    let following = String(repeating: "b", count: 43)
    let sample = String(repeating: "c", count: 22)
    XCTAssertTrue(history.shouldPresent(first, now: t))
    XCTAssertFalse(history.shouldPresent(first, now: t.advanced(by: .seconds(1))))
    XCTAssertTrue(history.shouldPresent(following, now: t.advanced(by: .seconds(2))))
    XCTAssertTrue(history.shouldPresent(sample, now: t.advanced(by: .seconds(3))))
    XCTAssertFalse(history.shouldPresent(sample, now: t.advanced(by: .seconds(4))))
    XCTAssertTrue(history.shouldPresent(nil, now: t.advanced(by: .seconds(5))))
    XCTAssertTrue(history.shouldPresent(nil, now: t.advanced(by: .seconds(5))))
    XCTAssertTrue(history.shouldPresent(first, now: t.advanced(by: .seconds(30))))
  }
  func testForegroundCacheIsBounded() {
    var history = ForegroundAlerts()
    let t = ContinuousClock.now
    for index in 0...64 {
      let event = String(format: "%043d", index)
      XCTAssertTrue(history.shouldPresent(event, now: t.advanced(by: .milliseconds(index))))
    }
    XCTAssertFalse(
      history.shouldPresent(String(format: "%043d", 1), now: t.advanced(by: .seconds(1))))
    XCTAssertTrue(
      history.shouldPresent(String(format: "%043d", 0), now: t.advanced(by: .seconds(1))))
  }

  func testUnreadablePlanCannotCancelAllNotifications() throws {
    let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: folder) }
    let plan = PhonePlan(folder: folder)
    XCTAssertEqual(try plan.read(), [])
    try plan.save([])
    try Data("incomplete".utf8).write(to: plan.file)
    XCTAssertThrowsError(try plan.read())
  }
  func testDeviceListIsPrivateAndDurable() throws {
    let url = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    let plan = PhonePlan(folder: url)
    defer { try? FileManager.default.removeItem(at: url) }
    XCTAssertTrue(try plan.read().isEmpty)
    let later = PhoneNote(
      id: UUID(), note: "Pack the blue book", due: Date(timeIntervalSince1970: 1_840_323_960))
    let earlier = PhoneNote(
      id: UUID(), note: "Pack the green book", due: later.due.addingTimeInterval(-3500))
    try plan.save([later, earlier])
    XCTAssertEqual(try PhonePlan(folder: url).read(), [earlier, later])
    let values = try url.resourceValues(forKeys: [.isExcludedFromBackupKey])
    XCTAssertEqual(values.isExcludedFromBackup, true)
    #if !targetEnvironment(simulator)
      let attributes = try FileManager.default.attributesOfItem(atPath: plan.file.path)
      XCTAssertEqual(attributes[.protectionKey] as? FileProtectionType, .complete)
    #endif
    try plan.save([])
    XCTAssertTrue(try plan.read().isEmpty)
  }
  func testLocalAlertOmitsContentsAndKeepsExactInstant() throws {
    let when = Date(timeIntervalSince1970: ceil(Date().timeIntervalSince1970 + 3600))
    let note = PhoneNote(id: UUID(), note: "A private title", due: when)
    let notification = note.request
    XCTAssertFalse(notification.content.body.contains(note.note))
    XCTAssertFalse(notification.content.title.contains(note.note))
    XCTAssertTrue(notification.content.userInfo.isEmpty)
    let trigger = try XCTUnwrap(notification.trigger as? UNCalendarNotificationTrigger)
    XCTAssertEqual(trigger.nextTriggerDate(), when)
    XCTAssertFalse(trigger.repeats)
    XCTAssertEqual(notification.identifier, note.identifier)
  }
  func testNextWakeSkipsDueItemsAndIncludesChangesToTheSameList() {
    let time = Date(timeIntervalSince1970: 1_900_000_000)
    let soon = time.addingTimeInterval(0.5)
    let later = time.addingTimeInterval(600)
    var rows = [later, time, soon, soon].map { PhoneNote(id: UUID(), note: "Item", due: $0) }
    XCTAssertEqual(PhonePlan.nextDue(rows, after: time), soon)
    XCTAssertEqual(PhonePlan.nextDue(rows, after: soon), later)
    XCTAssertNil(PhonePlan.nextDue(rows, after: later))
    rows[0].due = time.addingTimeInterval(0.1)
    XCTAssertEqual(PhonePlan.nextDue(rows, after: time), rows[0].due)
    XCTAssertEqual(PhonePlan.nextDue(rows, after: time.addingTimeInterval(-30)), time)
    XCTAssertNil(PhonePlan.nextDue([], after: time))
  }

  func testOnlyOwnStaleAlertsRemoved() {
    let now = Date()
    let active = PhoneNote(id: UUID(), note: "Open", due: now)
    let old = PhoneNote(id: UUID(), note: "Old", due: now.addingTimeInterval(-7 * 86400))
    let current = PhonePlan.current([active, old], now: now)
    XCTAssertEqual(current, [active])
    XCTAssertEqual(
      PhonePlan.obsolete([active.identifier, old.identifier, "apns-record"], keeping: current),
      [old.identifier])
  }
  func testTestFlightBuildUsesProductionAppService() {
    #if PRODUCTION_APNS
      XCTAssertEqual(Notifications.environment, "production")
    #else
      XCTAssertEqual(Notifications.environment, "sandbox")
    #endif
  }
}
