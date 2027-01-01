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
  private func capture(_ name: String) {
    let image = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    image.name = name
    image.lifetime = .keepAlways
    add(image)
  }
  func testNotificationPermission() {
    let app = preview(["-Blank"])
    see(app.buttons["settings"])
    app.buttons["settings"].tap()
    let toggle = app.switches["push"]
    see(toggle)
    capture("Before alerts")
    toggle.switches.firstMatch.tap()
    let system = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    let allow = system.alerts.buttons["Allow"].firstMatch
    if allow.waitForExistence(timeout: 5) { allow.tap() }
    see(app.buttons["Send a test notification"])
    capture("After alerts")
  }
  func testRecurringOptions() {
    let app = preview()
    let opens = app.buttons["reminder-1"].firstMatch
    see(opens)
    opens.tap()
    see(app.buttons["Skip this occurrence"])
    capture("Recurring")
    app.buttons["Skip this occurrence"].tap()
    see(app.buttons["Undo"])
    app.buttons["Undo"].tap()
    see(app.staticTexts["Reminder restored"])
    see(opens)
    opens.tap()
    see(app.buttons["Cancel series"])
    app.buttons["Cancel series"].tap()
    see(app.buttons["Cancel entire series"])
    app.buttons["Keep reminder"].tap()
    see(app.buttons["Skip this occurrence"])
  }
  func testDoneUndoAndSnooze() {
    let app = preview()
    see(app.buttons["done-0"])
    app.buttons["done-0"].tap()
    see(app.buttons["Undo"])
    app.buttons["Undo"].tap()
    see(app.buttons["done-0"])
    app.buttons["Snooze 10 minutes"].tap()
    see(app.staticTexts["Snoozed for 10 minutes"])
    XCTAssertFalse(app.buttons["done-0"].exists)
  }
  func testCreateAndPrivateSettings() {
    let app = preview()
    see(app.buttons["new"])
    app.buttons["new"].tap()
    let note = app.descendants(matching: .any)["new-note"].firstMatch
    see(note)
    capture("Compose")
    note.tap()
    note.typeText("Mail a letter")
    let save = app.buttons["schedule"]
    see(save)
    if !save.isHittable { app.swipeUp() }
    save.tap()
    see(app.staticTexts["Reminder scheduled"])
    app.buttons["settings"].tap()
    see(app.switches["Show note previews"])
    capture("Connected settings")
    app.switches["Show note previews"].switches.firstMatch.tap()
    see(app.alerts["Show reminder notes?"])
    app.buttons["Cancel"].tap()
    app.buttons["close-settings"].tap()
  }
  func testSetup() {
    let app = preview(["-Blank"])
    see(app.buttons["new"])
    app.buttons["new"].tap()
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
