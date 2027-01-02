import Foundation

enum Address {
  static let site = URL(string: "https://remind.kaveenk.com")!
  static let callback = "com.kaveenk.bellmark"
  static let settings = URL(string: "https://remind.kaveenk.com/app#settings")!
  static let signup = URL(string: "https://remind.kaveenk.com/app#settings/texts/app")!
  static let refresh = URL(string: "https://remind.kaveenk.com/#discord-refresh")!
  static let account = URL(string: "https://remind.kaveenk.com/app#settings/account")!
  static let privacy = site.appending(path: "privacy")
  static let terms = site.appending(path: "terms")
}

struct Dashboard: Decodable {
  struct Device: Decodable {
    let id: String
    var enabled, previews, available: Bool
    var revision: Int
    var label: String { "iPhone · " + String(id.suffix(5)) }
  }

  struct Preferences: Decodable {
    var zone: String?
    var enabled: Bool
    var briefing: Int?
    var follow, callDelay: Int
    var timeHelp, chat: Bool
    var timeZone: TimeZone { zone.flatMap(TimeZone.init(identifier:)) ?? .current }
  }

  var device: Device
  var preferences: Preferences
  let previous: String
  var items: [Reminder]
  let now: Date
  var undo: UndoReceipt?
  var settings: ControlPanel?
}

struct Reminder: Decodable, Identifiable, Hashable {
  let id: String
  var version: Int
  let note: String
  var due: Date
  var important: Bool
  let persistent: Int
  let recurring: Bool
  let repeatTitle: String
  let next: Date?
  let zone: String
  var phone: Bool?
  var escalate: Bool?

  enum CodingKeys: String, CodingKey {
    case id, version, note, due, important, persistent, recurring, next, zone, phone, escalate
    case repeatTitle = "repeat"
  }

  var metadata: String {
    [
      recurring ? repeatTitle : nil,
      persistent > 0 ? "Nudge " + Choices.cadence(persistent).lowercased() : nil,
    ]
    .compactMap { $0 }.joined(separator: "  ·  ")
  }
}

struct UndoReceipt: Decodable {
  let id: String
  let version: Int
  let undoUntil: Date
  let undoKind: String
}

struct Agenda {
  var calendar: Calendar
  let now: Date
  init(_ preferences: Dashboard.Preferences, _ now: Date) {
    calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = preferences.timeZone
    self.now = now
  }
  func today(_ date: Date) -> Bool { calendar.isDate(date, inSameDayAs: now) }
  func tomorrow(_ date: Date) -> Bool {
    guard let day = calendar.date(byAdding: .day, value: 1, to: now) else { return false }
    return calendar.isDate(date, inSameDayAs: day)
  }
  func label(_ date: Date, day: Bool = true, clock: Bool = false, zone: Bool = false) -> String {
    let formatter = DateFormatter()
    formatter.timeZone = calendar.timeZone
    formatter.dateStyle = day ? .medium : .none
    formatter.timeStyle = clock ? .short : .none
    return formatter.string(from: date)
      + (zone ? " " + (calendar.timeZone.abbreviation(for: date) ?? "") : "")
  }
  func title(_ date: Date) -> String {
    if today(date) { return "Today" }
    if tomorrow(date) { return "Tomorrow" }
    return label(date)
  }
  func groups(_ items: [Reminder], all: Bool) -> [(key: String, rows: [Reminder])] {
    var result: [(key: String, rows: [Reminder])] = []
    for item in items.sorted(by: { $0.due < $1.due }) {
      let due = item.due <= now
      if !due && !all && !today(item.due) { continue }
      let name = due ? "Due now" : (today(item.due) ? "Later today" : title(item.due))
      if name == result.last?.key {
        result[result.count - 1].rows.append(item)
      } else {
        result.append((name, [item]))
      }
    }
    return result
  }
}

enum Choices {
  static let rules = [
    "once", "hourly", "daily", "weekdays", "weekends", "weekly", "biweekly", "monthly", "yearly",
  ]
  static let labels = [
    "Once", "Every hour", "Every day", "Weekdays", "Weekends", "Every week", "Every two weeks",
    "Every month", "Every year",
  ]
  static let intervals = [0, 15, 30, 60, 180, 360, 1440]
  static func cadence(_ n: Int) -> String {
    switch n {
    case 0: return "Off"
    case 60: return "Every hour"
    case 1440: return "Every day"
    case 1..<60: return "Every \(n) minutes"
    default: return "Every \(n / 60) hours"
    }
  }
}
