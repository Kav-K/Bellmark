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
    guard XCTWaiter.wait(for: [ready], timeout: 12) == .completed else {
      XCTFail("Control did not become tappable", file: file, line: line)
      return
    }
    // Target the current bounds after layout. Never retry a destructive action.
    if element.elementType == .switch {
      element.tap()
    } else if element.elementType == .button && app.frame.contains(element.frame) {
      element.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(forDuration: 0.2)
    } else {
      element.press(forDuration: 0.2)
    }
  }
  private func dismissTypingTip(_ app: XCUIApplication) {
    // The first software keyboard on a new simulator can show Apple's tutorial.
    let tip = NSPredicate(format: "label BEGINSWITH %@", "Speed up your typing")
    for screen in [app, XCUIApplication(bundleIdentifier: "com.apple.springboard")] {
      if screen.staticTexts.matching(tip).firstMatch.exists && screen.buttons["Continue"].isHittable
      {
        tapReady(screen.buttons["Continue"])
        return
      }
    }
  }
  private func capture(_ name: String) {
    let image = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    image.name = name
    image.lifetime = .keepAlways
    add(image)
  }
  func testLocalSaveWithKeyboardAndEditInPlace() {
    let app = XCUIApplication()
    app.launch()
    see(app.buttons["phone-only"])
    tapReady(app.buttons["phone-only"])
    see(app.buttons["phone-new"])
    tapReady(app.buttons["phone-new"])
    let note = app.descendants(matching: .any)["phone-note"].firstMatch
    see(note)
    tapReady(note)
    dismissTypingTip(app)
    let item = "Pick up books " + String(UUID().uuidString.prefix(4))
    let matches = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", item))
    note.typeText(item)
    let confirm = app.buttons["phone-confirm"]
    see(confirm)
    capture("Save without scrolling")
    tapReady(confirm)
    let system = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    let approve = system.alerts.buttons["Allow"].firstMatch
    if approve.waitForExistence(timeout: 4) { approve.tap() }
    see(matches.firstMatch)
    XCTAssertEqual(matches.count, 1)
    tapReady(matches.firstMatch)
    see(note)
    tapReady(note)
    let marker = "Revised" + String(UUID().uuidString.prefix(4))
    note.typeText(" " + marker)
    tapReady(confirm)
    XCTAssertTrue(note.waitForNonExistence(timeout: 9))
    let updated = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", marker))
    see(updated.firstMatch)
    XCTAssertEqual(updated.count, 1)
    XCTAssertEqual(app.buttons.matching(identifier: "Remove").count, 1)
    tapReady(app.buttons["Remove"].firstMatch)
    see(app.alerts["Remove this reminder?"])
    tapReady(app.alerts.buttons["Remove"].firstMatch)
    XCTAssertTrue(updated.firstMatch.waitForNonExistence(timeout: 9))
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
    dismissTypingTip(app)
    let confirm = app.buttons["phone-confirm"]
    see(confirm)
    XCTAssertFalse(confirm.isEnabled)
    let item = "Library trip " + String(UUID().uuidString.prefix(5))
    note.typeText(item)
    XCTAssertTrue(confirm.isHittable && confirm.isEnabled)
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
    tapReady(app.buttons["Snooze 10 min"].firstMatch)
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
    dismissTypingTip(app)
    let save = app.buttons["schedule-confirm"]
    see(save)
    XCTAssertFalse(save.isEnabled)
    note.typeText("Mail a letter")
    // On an SE the form button is behind the keyboard. This control
    // must be usable immediately, with no swipe or keyboard dismissal.
    XCTAssertTrue(save.isHittable)
    capture("Ready to schedule")
    tapReady(save)
    see(app.staticTexts["Reminder scheduled"])
    XCTAssertTrue(note.waitForNonExistence(timeout: 8))
    tapReady(app.buttons["settings"])
    see(app.buttons["close-settings"])
    let previews = app.switches["Show note previews"]
    see(previews)
    if !previews.isHittable { app.swipeUp() }
    capture("Connected settings")
    let previewSwitch = previews.switches.firstMatch
    let privacy = app.alerts["Show reminder notes?"]
    let hidden = app.staticTexts["Alerts keep the note private until you open Bellmark."]
    let visible = app.staticTexts["Reminder notes may appear on your lock screen."]
    see(hidden)
    tapReady(previewSwitch)
    see(privacy)
    privacy.buttons["Cancel"].tap()
    XCTAssertTrue(privacy.waitForNonExistence(timeout: 6))
    see(hidden)
    tapReady(previewSwitch)
    see(privacy)
    privacy.buttons["Show previews"].tap()
    see(visible)
    tapReady(previewSwitch)
    see(hidden)
    tapReady(app.buttons["close-settings"])
    see(app.buttons["new"])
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
