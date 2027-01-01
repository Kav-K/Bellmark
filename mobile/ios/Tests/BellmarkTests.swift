import UIKit
import XCTest

@testable import Bellmark

final class BellmarkTests: XCTestCase {
  func testVerifierAndURL() throws {
    let flow = try Proof()
    let terms = try XCTUnwrap(
      URLComponents(url: flow.url, resolvingAgainstBaseURL: false)?.queryItems)
    XCTAssertEqual(flow.url.scheme, "https")
    XCTAssertEqual(flow.url.host, "remind.kaveenk.com")
    XCTAssertEqual(flow.url.path, "/companion/connect")
    XCTAssertEqual(terms.count, 3)
    XCTAssertEqual(
      terms.first(where: { $0.name == "challenge" })?.value, SecureValue.digest(flow.verifier))
    XCTAssertEqual(flow.verifier.count, 43)
    XCTAssertFalse(flow.url.absoluteString.contains(flow.verifier))
    XCTAssertEqual(try SecureValue.random(16).count, 22)
    XCTAssertNotEqual(flow.state, flow.verifier)
    let code = try SecureValue.random()
    let valid = "com.kaveenk.bellmark://signin/complete?code=\(code)&state=\(flow.state)"
    let receipt = try flow.request(XCTUnwrap(URL(string: valid)))
    XCTAssertEqual(receipt["verifier"] as? String, flow.verifier)
    XCTAssertEqual(receipt["code"] as? String, code)
    for link in [
      valid + "#x", valid + "&state=bad", valid.replacingOccurrences(of: "signin", with: "forged"),
      valid.replacingOccurrences(of: "complete", with: "other"),
      valid.replacingOccurrences(of: flow.state, with: "x"),
      valid.replacingOccurrences(of: code, with: "xx"),
    ] {
      let url = try XCTUnwrap(URL(string: link))
      XCTAssertThrowsError(try flow.request(url))
    }
  }
  func testRevocationRequiresServiceConfirmation() {
    let valid = Data(#"{"error":"Sign in again","code":"device_invalid"}"#.utf8)
    XCTAssertEqual(API.failure(status: 401, data: valid).status, 401)
    for reply in [
      "", "<html>Sign in</html>", #"{"error":"No header"}"#, #"{"code":"device_invalid"}"#,
    ] {
      XCTAssertEqual(API.failure(status: 401, data: Data(reply.utf8)).status, 503)
    }
    XCTAssertEqual(API.failure(status: 403, data: valid).status, 403)
  }
  @MainActor func testSnapshotCoverRestoresUnderlyingViews() {
    let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 320, height: 640))
    window.isHidden = false
    defer { window.isHidden = true }
    let note = UILabel()
    window.addSubview(note)
    PrivacyScreen.cover(window)
    PrivacyScreen.cover(window)
    XCTAssertTrue(window.subviews.last is PrivacyScreen)
    XCTAssertEqual(window.subviews.filter { $0 is PrivacyScreen }.count, 1)
    XCTAssertEqual(window.subviews.last?.frame, window.bounds)
    PrivacyScreen.uncover(window)
    XCTAssertTrue(window.subviews.last === note)
  }
  func testOverloadedServiceOnlyRetriesAReadWithoutProviderInstructions() {
    for method in ["exchange", "signout", "preferences", "test", "action", "alerts"] {
      XCTAssertFalse(API.canRetry(method, status: 503, retryAfter: nil))
    }
    XCTAssertTrue(API.canRetry("sync", status: 429, retryAfter: nil))
    XCTAssertFalse(API.canRetry("sync", status: 503, retryAfter: "60"))
    XCTAssertFalse(API.canRetry("sync", status: 401, retryAfter: nil))
  }
  func testNoCookieStorage() {
    XCTAssertNil(API.session.configuration.httpCookieStorage)
    XCTAssertNil(API.session.configuration.urlCache)
    XCTAssertFalse(API.session.configuration.httpShouldSetCookies)
  }
  func testEmptyAndDueJSON() throws {
    let json =
      #"{"device":{"id":"device123456","enabled":true,"previews":false,"available":true,"revision":2},"preferences":{"zone":"America/Toronto","enabled":true,"briefing":null,"follow":1,"callDelay":5,"timeHelp":true,"chat":false},"previous":"x","now":1809845400000,"items":[{"id":"1","note":"Go","zone":"America/Toronto","version":1,"due":1809845300000,"important":true,"persistent":60,"recurring":false,"repeat":"Once","next":null}]}"#
    let board = try API.decode(Dashboard.self, Data(json.utf8))
    XCTAssertEqual(board.device.label, "iPhone · 23456")
    XCTAssertFalse(board.device.previews)
    XCTAssertNil(board.preferences.briefing)
    XCTAssertEqual(board.items[0].due.timeIntervalSince1970, 1_809_845_300)
    let agenda = Agenda(board.preferences, board.now)
    XCTAssertEqual(agenda.groups(board.items, all: false).first?.key, "Due now")
    XCTAssertTrue(agenda.groups([], all: true).isEmpty)
    var after = board.items[0]
    after.due = board.now.addingTimeInterval(3600 * 48)
    XCTAssertTrue(agenda.groups([after], all: false).isEmpty)
    XCTAssertFalse(agenda.groups([after], all: true).isEmpty)
  }
  func testShortAndLongDays() throws {
    let pref = Dashboard.Preferences(
      zone: "America/Toronto", enabled: true, briefing: 8, follow: 1, callDelay: 5, timeHelp: true,
      chat: false)
    for example in [("2027-03-14T05:05:00Z", 23.0), ("2027-11-07T04:05:00Z", 25.0)] {
      let now = try XCTUnwrap(ISO8601DateFormatter().date(from: example.0))
      let calendar = Agenda(pref, now)
      XCTAssertTrue(calendar.today(now.addingTimeInterval((example.1 - 0.5) * 3600)))
      XCTAssertTrue(calendar.tomorrow(now.addingTimeInterval(example.1 * 3600)))
    }
  }
}
