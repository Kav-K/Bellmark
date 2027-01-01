import XCTest

final class AgendaTests: XCTestCase {
  override func setUpWithError() throws {
    continueAfterFailure = false
    #if !targetEnvironment(simulator)
      throw XCTSkip("Isolated preview mode is only available in the iOS simulator.")
    #endif
  }
  func preview(_ args: [String] = []) -> XCUIApplication {
    let app = XCUIApplication()
    app.launchArguments = ["-BellmarkPreview"] + args
    app.launch()
    return app
  }
  func see(
    _ control: XCUIElement, seconds: TimeInterval = 12, file: StaticString = #filePath,
    line: UInt = #line
  ) {
    XCTAssertTrue(
      control.waitForExistence(timeout: seconds), control.description, file: file, line: line)
  }
  private func tapReady(_ element: XCUIElement, file: StaticString = #filePath, line: UInt = #line)
  {
    let app = XCUIApplication()
    if element.exists && !element.isHittable && element.frame.maxY > app.frame.maxY {
      app.swipeUp()
    }
    let ready = XCTNSPredicateExpectation(
      predicate: NSPredicate { object, _ in
        guard let control = object as? XCUIElement else { return false }
        return control.exists && control.isEnabled && control.isHittable
      },
      object: element)
    XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 12), .completed, file: file, line: line)
    // A 50 ms synthetic tap can fall between simulator frames on a busy Mac.
    // Make one ordinary finger press, without retrying a destructive action.
    element.press(forDuration: 0.25)
  }
  private func capture(_ name: String) {
    let image = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    image.name = name
    image.lifetime = .keepAlways
    add(image)
  }
  func testOnPhoneScheduleAndRestart() {
    let app = XCUIApplication()
    app.launch()
    let local = app.buttons["phone-only"]
    see(local)
    capture("Welcome")
    tapReady(local)
    see(app.buttons["phone-new"])
    tapReady(app.buttons["phone-new"])
    let note = app.descendants(matching: .any)["phone-note"].firstMatch
    see(note)
    tapReady(note)
    let item = "Library trip " + String(UUID().uuidString.prefix(5))
    note.typeText(item)
    if !app.buttons["In 1 min"].isHittable { app.swipeUp() }
    tapReady(app.buttons["In 1 min"])
    let save = app.buttons["phone-save"]
    see(save)
    if !save.isHittable { app.swipeUp() }
    tapReady(save)
    let os = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    let approve = os.alerts.buttons["Allow"].firstMatch
    if approve.waitForExistence(timeout: 4) { approve.tap() }
    let row = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", item)).firstMatch
    see(row)
    capture("Private one-time reminder")
    app.terminate()
    app.launch()
    see(local)
    tapReady(local)
    see(row)
    if app.buttons["Remove"].firstMatch.exists {
      app.buttons["Remove"].firstMatch.tap()
      see(app.alerts["Remove this reminder?"])
      app.alerts.buttons["Remove"].firstMatch.tap()
      see(app.buttons["Undo"])
      app.buttons["Undo"].tap()
      see(row)
    }
    see(app.buttons["Snooze 10 min"].firstMatch, seconds: 86)
    capture("Due now on this iPhone")
    app.buttons["Snooze 10 min"].firstMatch.tap()
    see(app.buttons["Remove"].firstMatch)
    app.buttons["Remove"].firstMatch.tap()
    app.alerts.buttons["Remove"].firstMatch.tap()
    XCTAssertTrue(row.waitForNonExistence(timeout: 6))
  }

  func testNotificationPermission() {
    let app = preview(["-Blank"])
    see(app.buttons["settings"])
    tapReady(app.buttons["settings"])
    let toggle = app.switches["push"]
    see(toggle)
    capture("Before alerts")
    tapReady(toggle.switches.firstMatch)
    let system = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    let allow = system.alerts.buttons["Allow"].firstMatch
    if allow.waitForExistence(timeout: 5) { allow.tap() }
    see(app.buttons["Send a test notification"])
    capture("After alerts")
    tapReady(toggle.switches.firstMatch)
    XCTAssertTrue(app.buttons["Send a test notification"].waitForNonExistence(timeout: 8))
    tapReady(toggle.switches.firstMatch)
    see(app.buttons["Send a test notification"])
  }
  func testRecurringOptions() {
    let app = preview()
    let opens = app.buttons["reminder-1"].firstMatch
    see(opens)
    tapReady(opens)
    see(app.buttons["Skip this occurrence"])
    capture("Recurring")
    app.buttons["Skip this occurrence"].tap()
    see(app.buttons["Undo"])
    app.buttons["Undo"].tap()
    see(app.staticTexts["Reminder restored"])
    see(opens)
    tapReady(opens)
    see(app.buttons["Cancel series"])
    app.buttons["Cancel series"].tap()
    see(app.buttons["Cancel entire series"])
    app.buttons["Keep reminder"].tap()
    see(app.buttons["Skip this occurrence"])
  }
  func testDoneUndoAndSnooze() {
    let app = preview()
    see(app.buttons["done-0"])
    tapReady(app.buttons["done-0"])
    see(app.buttons["Undo"])
    app.buttons["Undo"].tap()
    see(app.buttons["done-0"])
    app.buttons["Snooze 10 minutes"].tap()
    see(app.staticTexts["Snoozed for 10 minutes"])
    XCTAssertFalse(app.buttons["done-0"].exists)
  }
  func testBackgroundAndResumeWithSheet() {
    let app = preview()
    see(app.buttons["settings"])
    tapReady(app.buttons["settings"])
    see(app.buttons["close-settings"])
    XCUIDevice.shared.press(.home)
    XCTAssertTrue(
      app.wait(for: .runningBackground, timeout: 12) || app.state == .runningBackgroundSuspended)
    app.activate()
    see(app.buttons["close-settings"])
    tapReady(app.buttons["close-settings"])
    tapReady(app.buttons["new"])
    see(app.descendants(matching: .any)["new-note"].firstMatch)
    tapReady(app.buttons["Cancel"])
    see(app.buttons["new"])
  }
  func testCreateAndPrivateSettings() {
    let app = preview()
    see(app.buttons["new"])
    tapReady(app.buttons["new"])
    let note = app.descendants(matching: .any)["new-note"].firstMatch
    see(note)
    capture("Compose")
    tapReady(note)
    note.typeText("Mail a letter")
    let save = app.buttons["schedule"]
    see(save)
    if !save.isHittable { app.swipeUp() }
    tapReady(save)
    see(app.staticTexts["Reminder scheduled"])
    XCTAssertTrue(note.waitForNonExistence(timeout: 8))
    tapReady(app.buttons["settings"])
    see(app.buttons["close-settings"])
    see(app.switches["Show note previews"])
    capture("Connected settings")
    tapReady(app.switches["Show note previews"].switches.firstMatch)
    see(app.alerts["Show reminder notes?"])
    app.buttons["Cancel"].tap()
    app.buttons["close-settings"].tap()
  }
  func testSetup() {
    let app = preview(["-Blank"])
    see(app.buttons["new"])
    tapReady(app.buttons["new"])
    see(app.buttons["zone"])
    app.buttons["zone"].tap()
    let search = app.searchFields.firstMatch
    see(search)
    search.tap()
    search.typeText("Toronto")
    let button = app.buttons["America/Toronto"].firstMatch
    see(button)
    button.tap()
    see(app.buttons["close-settings"])
    app.buttons["close-settings"].tap()
    see(
      app.staticTexts["A fresh start"].exists
        ? app.staticTexts["A fresh start"] : app.staticTexts["You’re all caught up"])
  }
}
