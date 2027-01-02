#if DEBUG && targetEnvironment(simulator)
  import Foundation

  // Entirely local data for previews and accessibility tests. No server calls,
  // Keychain credential, user profile or provider enrollment.
  final class SimulatorPreview {
    static var current: SimulatorPreview? {
      ProcessInfo.processInfo.arguments.contains("-BellmarkPreview") ? SimulatorPreview() : nil
    }
    private var snapshot: Dashboard
    private var before: [Reminder]?
    init() {
      var calendar = Calendar(identifier: .gregorian)
      calendar.timeZone = TimeZone(identifier: "America/Toronto")!
      let now = calendar.startOfDay(for: Date()).addingTimeInterval(9 * 3600)
      let blank = ProcessInfo.processInfo.arguments.contains("-Blank")
      let samples = [
        ("Pick up the library books", -15, true, 0, "Once"),
        ("Water the balcony herbs", 60, false, 60, "Every two days"),
        ("Call the bike shop", 180, false, 0, "Once"),
        ("Send the design notes", 465, false, 0, "Weekdays"),
        ("Stock up on coffee", 1560, false, 0, "Every two weeks"),
        ("Museum tickets", 1725, false, 0, "Once"),
      ]
      let rows = samples.enumerated().map { index, row in
        Reminder(
          id: String(index), version: 1, note: row.0,
          due: now.addingTimeInterval(Double(row.1 * 60)), important: row.2, persistent: row.3,
          recurring: row.4 != "Once", repeatTitle: row.4, next: nil, zone: "America/Toronto")
      }
      snapshot = Dashboard(
        device: .init(
          id: "demo-N2Wx9", enabled: !blank, previews: false, available: true, revision: 1),
        preferences: .init(
          zone: blank ? nil : "America/Toronto", enabled: true, briefing: blank ? nil : 8,
          follow: 2,
          callDelay: 5, timeHelp: true, chat: false),
        previous: "fixture", items: blank ? [] : rows, now: now)
      snapshot.settings = ControlPanel.fixture(
        snapshot, unverified: blank || ProcessInfo.processInfo.arguments.contains("-Unverified"))
    }
    func currentState() -> Dashboard { snapshot }
    func request(_ route: String, _ body: [String: Any]) throws -> Dashboard {
      snapshot.undo = nil
      snapshot.settings?.newLink = nil
      if let panel = body["panel"] as? String, let input = body["input"] as? [String: Any] {
        let at = snapshot.now
        try snapshot.settings?.applyFixture(panel, input, at: at)
      }
      if route == "action", let action = body["action"] as? String {
        if action == "undo", let before {
          snapshot.items = before
        } else if action == "create", let note = body["note"] as? String,
          let at = body["at"] as? Int64
        {
          let rule = body["rule"] as? String ?? "once"
          snapshot.items.append(
            .init(
              id: UUID().uuidString, version: 1, note: note,
              due: Date(timeIntervalSince1970: Double(at) / 1000),
              important: body["important"] as? Bool ?? false,
              persistent: body["persistent"] as? Int ?? 0, recurring: rule != "once",
              repeatTitle: Choices.labels[Choices.rules.firstIndex(of: rule) ?? 0], next: nil,
              zone: "America/Toronto", phone: body["delivery"] != nil,
              escalate: body["escalate"] as? Bool))
        } else if let key = body["id"] as? String,
          let index = snapshot.items.firstIndex(where: { $0.id == key })
        {
          let item = snapshot.items[index]
          before = snapshot.items
          if action == "delivery" {
            snapshot.items[index].important = body["important"] as? Bool ?? false
            snapshot.items[index].escalate = body["escalate"] as? Bool
            if body["delivery"] as? String != "unchanged" {
              snapshot.items[index].phone = body["delivery"] is [String: Any]
            }
            snapshot.items[index].version += 1
            snapshot.undo = UndoReceipt(
              id: key, version: item.version + 1, undoUntil: snapshot.now.addingTimeInterval(300),
              undoKind: "edit")
          } else if action == "snooze" {
            let minutes = body["minutes"] as? Int ?? 10
            snapshot.items[index].due = snapshot.now.addingTimeInterval(Double(minutes * 60))
          } else {
            if action == "cancel" || !item.recurring {
              snapshot.items.remove(at: index)
            } else {
              snapshot.items[index].due = item.due.addingTimeInterval(86400)
            }
            snapshot.undo = UndoReceipt(
              id: key, version: item.version + 1, undoUntil: snapshot.now.addingTimeInterval(300),
              undoKind: action)
          }
        }
      }
      if let fields = body["changes"] as? [String: Any] {
        if let z = fields["zone"] as? String { snapshot.preferences.zone = z }
        if let b = fields["enabled"] as? Bool { snapshot.preferences.enabled = b }
        if let b = fields["chat"] as? Bool { snapshot.preferences.chat = b }
        if let b = fields["timeHelp"] as? Bool { snapshot.preferences.timeHelp = b }
        if fields["briefing"] != nil { snapshot.preferences.briefing = fields["briefing"] as? Int }
        if let n = fields["follow"] as? Int { snapshot.preferences.follow = n }
        if let n = fields["callDelay"] as? Int { snapshot.preferences.callDelay = n }
      }
      if route == "alerts" {
        snapshot.device.enabled = body["enabled"] as? Bool ?? false
        snapshot.device.previews = body["previews"] as? Bool ?? false
      }
      return snapshot
    }
  }
#endif
