import XCTest

final class SettingsFlowTests: XCTestCase {
  private lazy var app = XCUIApplication()
  override func setUpWithError() throws {
    continueAfterFailure = false
    #if !targetEnvironment(simulator)
      throw XCTSkip("Isolated phone settings use only the simulator.")
    #endif
  }
  private func launch(_ section: String, unverified: Bool = false, stopped: Bool = false) {
    app.launchArguments =
      ["-BellmarkPreview"] + (unverified ? ["-Unverified"] : [])
      + (stopped ? ["-CarrierStopped"] : [])
    app.launch()
    tap(app.buttons["settings"])
    see(app.buttons["close-settings"])
    show(app.buttons[section])
    capture("Settings overview")
    tap(app.buttons[section])
  }
  private func capture(_ name: String) {
    let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    shot.name = name
    shot.lifetime = .keepAlways
    add(shot)
  }
  private func see(_ element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
    if !element.waitForExistence(timeout: 10) {
      capture("Expected control missing")
      XCTFail(element.description, file: file, line: line)
    }
  }
  private func show(_ control: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
    for attempt in 0..<9 {
      if control.exists {
        let frame = control.frame
        if control.isHittable && frame.midY >= 90 && frame.midY < app.frame.maxY - 44 { return }
        if frame.midY < 90 {
          app.swipeDown(velocity: .slow)
          continue
        }
      } else if attempt >= 5 {
        app.swipeDown(velocity: .slow)
        continue
      }
      app.swipeUp(velocity: .slow)
    }
    XCTAssertTrue(control.isHittable, file: file, line: line)
  }
  private func tap(_ control: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
    see(control, file: file, line: line)
    let ready = XCTNSPredicateExpectation(
      predicate: NSPredicate { object, _ in
        guard let e = object as? XCUIElement else { return false }
        return e.exists && e.isEnabled && e.isHittable
      }, object: control)
    guard XCTWaiter.wait(for: [ready], timeout: 10) == .completed else {
      capture("Expected control not actionable")
      XCTFail(control.description, file: file, line: line)
      return
    }
    // Wait for the current layout before pressing a single time. The
    // simulator can otherwise send a zero-length tap during a transition.
    if [.switch, .textField, .secureTextField].contains(control.elementType) {
      control.tap()
    } else if control.elementType == .button && app.frame.contains(control.frame) {
      control.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(forDuration: 0.2)
    } else {
      control.press(forDuration: 0.2)
    }
  }
  private func backToSettings(file: StaticString = #filePath, line: UInt = #line) {
    let back = app.navigationBars.buttons.firstMatch
    see(back, file: file, line: line)
    XCTAssertTrue(back.wait(for: \.isHittable, toEqual: true, timeout: 8), file: file, line: line)
    back.tap()
    let root = app.buttons["close-settings"]
    // Interactive pop is a separate, non-mutating way to return from a
    // leaf page. Never repeat a settings change after a navigation delay.
    if !root.waitForExistence(timeout: 4), back.exists && back.isHittable {
      capture("Returning with the edge gesture")
      let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0.002, dy: 0.4))
      edge.press(
        forDuration: 0.08,
        thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.94, dy: 0.4)))
    }
    see(root, file: file, line: line)
  }
  private func toggle(_ id: String, file: StaticString = #filePath, line: UInt = #line) {
    let control = app.switches[id]
    show(control, file: file, line: line)
    tap(control.switches.firstMatch, file: file, line: line)
  }
  private func confirm(_ button: String, file: StaticString = #filePath, line: UInt = #line) {
    tap(app.alerts.firstMatch.buttons[button], file: file, line: line)
  }
  func testStoppedNumberOffersWebEnrollmentOnly() {
    launch("text-options", stopped: true)
    see(app.staticTexts["carrier-stopped"])
    see(app.buttons["start-sms"])
    XCTAssertFalse(app.switches["sms-toggle"].exists)
    XCTAssertFalse(app.switches["sms-notes"].exists)
    capture("Re-enrollment after carrier opt-out")
  }
  func testTextSettings() {
    launch("text-options")
    see(app.switches["sms-toggle"])
    capture("Text delivery")
    toggle("sms-notes")
    confirm("Cancel")
    XCTAssertEqual(app.switches["sms-notes"].value as? String, "0")
    toggle("sms-notes")
    confirm("Include notes")
    see(app.staticTexts["Text format updated"])
    toggle("sms-toggle")
    see(app.staticTexts["Texts paused"])
    capture("Paused SMS")
    toggle("sms-toggle")
    see(app.staticTexts["Texts resumed"])
    XCTAssertEqual(app.switches["sms-toggle"].value as? String, "1")
    XCTAssertEqual(app.switches["sms-notes"].value as? String, "1")
    let leave = app.buttons["unsubscribe-sms"]
    show(leave)
    tap(leave)
    confirm("Unsubscribe")
    see(app.buttons["start-sms"])
    capture("Separate web signup")
  }
  func testCallSettings() {
    launch("call-options")
    see(app.switches["calls-toggle"])
    capture("Call controls")
    toggle("urgent-toggle")
    confirm("Allow anytime")
    toggle("wait-toggle")
    confirm("Wait longer")
    XCTAssertEqual(app.switches["urgent-toggle"].value as? String, "1")
    XCTAssertEqual(app.switches["wait-toggle"].value as? String, "1")
    let sample = app.buttons["call-sample"]
    show(sample)
    tap(sample)
    confirm("Call me now")
    see(app.staticTexts["Test call requested"])
    XCTAssertFalse(sample.isEnabled)
    capture("Test call cooldown")
    app.swipeDown()
    toggle("calls-toggle")
    confirm("Turn off")
    XCTAssertTrue(app.switches["urgent-toggle"].waitForNonExistence(timeout: 6))
    toggle("calls-toggle")
    confirm("Allow calls")
    see(app.switches["urgent-toggle"])
    XCTAssertEqual(app.switches["urgent-toggle"].value as? String, "0")
    XCTAssertEqual(app.switches["wait-toggle"].value as? String, "0")
  }
  func testVerifyAndRemovePhone() {
    launch("call-options", unverified: true)
    let number = app.textFields["verify-number"]
    tap(number)
    see(app.buttons["finish-phone-typing"])
    number.typeText("2065550110")
    tap(app.buttons["finish-phone-typing"])
    tap(app.buttons["verify-start"])
    confirm("Call me now")
    let code = app.secureTextFields["verify-code"]
    see(code)
    capture("Verification")
    tap(code)
    see(app.buttons["finish-phone-typing"])
    code.typeText("123456")
    tap(app.buttons["finish-phone-typing"])
    tap(app.buttons["verify-confirm"])
    see(app.switches["calls-toggle"])
    XCTAssertFalse(app.switches["urgent-toggle"].exists)
    let remove = app.buttons["remove-number"]
    show(remove)
    tap(remove)
    confirm("Remove number")
    see(number)
  }
  func testCalendarLifecycle() {
    launch("shared-calendar")
    let create = app.buttons["create-feed"]
    tap(create)
    confirm("Create link")
    see(app.buttons["copy-calendar"])
    capture("New subscription")
    XCUIDevice.shared.press(.home)
    XCTAssertTrue(
      app.wait(for: .runningBackground, timeout: 10) || app.state == .runningBackgroundSuspended)
    app.activate()
    see(create)
    XCTAssertFalse(app.buttons["copy-calendar"].exists)
    toggle("calendar-titles")
    show(create)
    tap(create)
    confirm("Replace link")
    see(app.buttons["copy-calendar"])
    let revoke = app.buttons["revoke-feed"]
    show(revoke)
    tap(revoke)
    confirm("Revoke")
    XCTAssertTrue(app.buttons["copy-calendar"].waitForNonExistence(timeout: 5))
    see(create)
  }
  func testDevicesAndAccountSafeguards() {
    launch("linked-phones")
    let remove = app.buttons["unlink-demo-Droid"]
    show(remove)
    capture("Linked phones")
    tap(remove)
    confirm("Disconnect")
    XCTAssertTrue(remove.waitForNonExistence(timeout: 6))
    XCTAssertFalse(app.buttons["unlink-demo-N2Wx9"].exists)
    backToSettings()
    let account = app.buttons["account-options"]
    show(account)
    tap(account)
    let erase = app.buttons["delete-account"]
    show(erase)
    tap(erase)
    let go = app.buttons["erase-button"]
    show(go)
    XCTAssertFalse(go.isEnabled)
    toggle("erase-check")
    show(go)
    tap(go)
    confirm("Cancel")
    see(go)
  }
  func testNewReminderUsesSelectedPhoneSettings() {
    app.launchArguments = ["-BellmarkPreview"]
    app.launch()
    tap(app.buttons["new"])
    let note = app.descendants(matching: .any)["new-note"].firstMatch
    tap(note)
    let tip = NSPredicate(format: "label BEGINSWITH %@", "Speed up your typing")
    for screen in [app, XCUIApplication(bundleIdentifier: "com.apple.springboard")] {
      if screen.staticTexts.matching(tip).firstMatch.exists && screen.buttons["Continue"].isHittable
      {
        tap(screen.buttons["Continue"])
        break
      }
    }
    note.typeText("Collect parcel")
    capture("Finish typing")
    tap(app.buttons["finish-note-typing"])
    XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 6))
    let choice = app.switches["item-phone"]
    show(choice)
    XCTAssertEqual(choice.value as? String, "1")
    toggle("item-phone")
    XCTAssertEqual(choice.value as? String, "0")
    toggle("item-phone")
    XCTAssertEqual(choice.value as? String, "1")
    capture("Phone selected in composer")
    tap(app.buttons["schedule-confirm"])
    see(app.staticTexts["Reminder scheduled"])
    let row = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "Collect parcel"))
      .firstMatch
    show(row)
    tap(row)
    see(app.staticTexts["phone-selected"])
    let edit = app.buttons["edit-delivery"]
    show(edit)
    tap(edit)
    see(choice)
    XCTAssertEqual(choice.value as? String, "1")
  }
  func testReminderDeliveryAndUndo() {
    app.launchArguments = ["-BellmarkPreview"]
    app.launch()
    tap(app.buttons["reminder-1"].firstMatch)
    let edit = app.buttons["edit-delivery"]
    show(edit)
    tap(edit)
    toggle("edit-important")
    toggle("item-phone")
    capture("Delivery per series")
    tap(app.buttons["save-delivery"])
    see(app.staticTexts["Delivery updated"])
    tap(app.buttons["Undo"])
    see(app.staticTexts["Reminder restored"])
  }
  func testDeliveryPreferencesAndPause() {
    launch("discord-options")
    tap(app.buttons["briefing"])
    tap(app.buttons["7 AM"])
    see(app.staticTexts["Settings saved"])
    XCTAssertTrue(app.buttons["7 AM"].waitForNonExistence(timeout: 5))
    let follow = app.segmentedControls["follow"].buttons["5 min"]
    tap(follow)
    XCTAssertTrue(follow.wait(for: \.isSelected, toEqual: true, timeout: 6))
    capture("Discord schedule")
    backToSettings()
    let calls = app.buttons["call-options"]
    show(calls)
    tap(calls)
    let delay = app.segmentedControls["call-delay"].buttons["15 min"]
    tap(delay)
    XCTAssertTrue(delay.wait(for: \.isSelected, toEqual: true, timeout: 6))
    backToSettings()
    toggle("all-delivery")
    confirm("Pause delivery")
    let master = app.switches["all-delivery"]
    XCTAssertEqual(master.value as? String, "0")
    see(app.staticTexts["synced-paused"])
    capture("Paused delivery")
    toggle("all-delivery")
    XCTAssertTrue(app.staticTexts["synced-paused"].waitForNonExistence(timeout: 6))
    XCTAssertEqual(master.value as? String, "1")
    show(calls)
    tap(calls)
    see(delay)
    XCTAssertTrue(delay.isSelected)
    backToSettings()
    let discord = app.buttons["discord-options"]
    show(discord)
    tap(discord)
    let briefing = app.buttons["briefing"]
    see(briefing)
    capture("Settings retained after resuming")
    XCTAssertTrue(
      briefing.value as? String == "7 AM" || briefing.label.contains("7 AM")
        || briefing.staticTexts["7 AM"].exists, briefing.debugDescription)
    XCTAssertTrue(follow.isSelected)
  }
  func testDiscordAndAI() {
    launch("discord-options")
    tap(app.buttons["test-discord"])
    see(app.staticTexts["Test sent to Discord"])
    backToSettings()
    let ai = app.buttons["ai-options"]
    show(ai)
    tap(ai)
    toggle("ai-chat")
    confirm("Use AI")
    see(app.staticTexts["Settings saved"])
    XCTAssertEqual(app.switches["ai-chat"].value as? String, "1")
    toggle("ai-time")
    XCTAssertEqual(app.switches["ai-time"].value as? String, "0")
    toggle("ai-chat")
    XCTAssertEqual(app.switches["ai-chat"].value as? String, "0")
  }
}
