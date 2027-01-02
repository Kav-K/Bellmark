import UserNotifications
import XCTest

@testable import Bellmark

final class SettingsTests: XCTestCase {
  private func settings() throws -> ControlPanel {
    let json =
      #"{"phone":{"verified":true,"last":"0110","revision":"abc","retryMs":0,"zone":"America/Toronto","smsZone":"America/Vancouver","sms":true,"smsAvailable":true,"smsPaused":false,"calls":true,"recent":[{"kind":"call","at":1809845400000,"state":"sent","status":"completed","sample":true,"signup":false}]},"limits":{"call":3,"verify":5,"sms":30,"repeats":2,"timeHelp":true},"dmState":"sent","devices":[],"subscription":null}"#
    return try API.decode(ControlPanel.self, Data(json.utf8))
  }
  func testMaskedContactAndIndependentHours() throws {
    var phone = try XCTUnwrap(settings().phone)
    let time = ISO8601DateFormatter()
    XCTAssertEqual(phone.masked, "••• ••• 0110")
    XCTAssertTrue(
      phone.isQuiet(try XCTUnwrap(time.date(from: "2027-01-04T13:59:00Z")), voice: true))
    XCTAssertFalse(
      phone.isQuiet(try XCTUnwrap(time.date(from: "2027-01-04T14:00:00Z")), voice: true))
    XCTAssertTrue(
      phone.isQuiet(try XCTUnwrap(time.date(from: "2027-01-04T14:00:00Z")), voice: false))
    XCTAssertFalse(
      phone.isQuiet(try XCTUnwrap(time.date(from: "2027-01-04T16:00:00Z")), voice: false))
    XCTAssertTrue(
      phone.isQuiet(try XCTUnwrap(time.date(from: "2027-01-09T23:00:00Z")), voice: true))
    phone.urgent = true
    XCTAssertFalse(
      phone.isQuiet(try XCTUnwrap(time.date(from: "2027-01-09T23:00:00Z")), voice: true))
    XCTAssertEqual(phone.nextTest(1), phone.recent[0].at.addingTimeInterval(86400))
    XCTAssertEqual(phone.nextTest(3), phone.recent[0].at.addingTimeInterval(3600))
  }
  func testPhoneSelectionRequiresCurrentConsentAndCorrectChannel() throws {
    var s = try settings()
    var choice = PhoneSelection()
    XCTAssertNil(choice.consent)
    choice.revision = s.phone?.revision
    XCTAssertTrue(choice.valid(s, important: false))
    s.phone?.sms = false
    XCTAssertFalse(choice.valid(s, important: false))
    XCTAssertTrue(choice.valid(s, important: true))
    s.phone?.revision = "def"
    XCTAssertFalse(choice.valid(s, important: true))
    XCTAssertFalse(choice.valid(nil, important: true))
    s.phone?.verified = false
    XCTAssertFalse(s.eligible(true))
  }
  func testFirstPushOfferRespectsDeviceChoice() {
    var d = Dashboard.Device(
      id: "device", enabled: false, previews: false, available: true, revision: 1)
    XCTAssertTrue(d.shouldOfferPush(.notDetermined))
    XCTAssertFalse(d.shouldOfferPush(.denied))
    XCTAssertFalse(d.shouldOfferPush(.authorized))
    d.available = false
    XCTAssertFalse(d.shouldOfferPush(.notDetermined))
    d.available = true
    d.revision = 3
    XCTAssertFalse(d.shouldOfferPush(.notDetermined))
  }
  func testSavedPhoneDefaultRespectsPriorityAndExplicitOff() throws {
    var panel = try settings()
    var draft = NewReminderPhone()
    func active(_ important: Bool = false) -> Bool {
      draft.selection(panel, important: important, enabled: true).enabled
    }
    draft.load(nil)
    XCTAssertFalse(active())
    draft.load(panel.phone?.revision)
    XCTAssertTrue(active())
    XCTAssertFalse(draft.selection(panel, important: true, enabled: false).enabled)
    panel.phone?.sms = false
    XCTAssertFalse(active())
    XCTAssertTrue(active(true))
    panel.phone?.verified = false
    XCTAssertFalse(active(true))
    panel.phone?.verified = true
    panel.phone?.revision = "changed"
    draft.load(panel.phone?.revision)
    XCTAssertFalse(active(true))
    panel.phone?.revision = "abc"
    draft.override = PhoneSelection()
    panel.phone?.sms = true
    XCTAssertFalse(active())
    XCTAssertFalse(active(true))
  }
  func testOnlyExactFeedMayBeOpenedOrCopied() {
    let path = "/calendar/" + String(repeating: "A", count: 43) + ".ics"
    let url = "https://remind.kaveenk.com" + path
    XCTAssertNotNil(ControlPanel.checkedLink(url))
    for bad in [
      "http://remind.kaveenk.com" + path, url + "?x=1", url + "#extra", url + "\n", url + "/",
      "https://remind.kaveenk.com@host.invalid" + path, "https://remind.kaveenk.com.evil" + path,
      "webcal://remind.kaveenk.com" + path,
    ] {
      XCTAssertNil(ControlPanel.checkedLink(bad))
    }
    XCTAssertEqual(
      Address.signup.absoluteString, "https://remind.kaveenk.com/app#settings/texts/app")
    XCTAssertNil(Address.signup.query)
  }
  @MainActor func testPhoneInputAllowsStandardUSAndCanadianNumbersOnly() {
    XCTAssertEqual(VerifyContact.normalized("(206) 555-0110"), "+12065550110")
    XCTAssertEqual(VerifyContact.normalized("+1 416 555 0123"), "+14165550123")
    for number in [
      "", "1", "555", "206#5550110", "+44 20 1234 5678", "1+4165550123", "1234567890",
      "2065550110 ext 1",
    ] {
      XCTAssertNil(VerifyContact.normalized(number))
    }
  }
}
