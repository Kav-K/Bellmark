import Foundation

struct ControlPanel: Decodable {
  struct Limits: Decodable {
    let verify, call, sms, repeats: Int
    let timeHelp: Bool
  }
  struct Link: Decodable {
    let revision: String
    let titles: Bool
    let created: Date
  }
  struct Device: Decodable, Identifiable {
    let id, platform: String
    let created, seen, expires: Date
    var revision: Int
    var enabled: Bool
    var label: String { (platform == "ios" ? "iPhone" : "Android") + " · " + String(id.suffix(5)) }
  }
  let limits: Limits
  var dmState: String?
  var phone: PhoneContact?
  var devices: [Device]
  var subscription: Link?
  var newLink: String?
  var uncertain: Bool?

  // Only the exact Bellmark feed URL may reach the pasteboard or Calendar.
  static func checkedLink(_ value: String?) -> URL? {
    guard let value,
      value.range(
        of: #"^https://remind\.kaveenk\.com/calendar/[A-Za-z0-9_-]{43}\.ics\z"#,
        options: .regularExpression) != nil
    else { return nil }
    return URL(string: value)
  }
  func eligible(_ important: Bool) -> Bool {
    guard let p = phone, p.verified else { return false }
    return (limits.sms > 0 && p.sms == true && p.smsAvailable == true)
      || (important && limits.call > 0 && p.calls == true)
  }

  func deliverySummary(important: Bool, when due: Date, delay: Int) -> String {
    guard let p = phone, p.verified else { return "Verify your number in Settings." }
    var lines = [String]()
    if limits.sms > 0 && p.sms == true && p.smsAvailable == true {
      if p.isQuiet(due, voice: false) {
        lines.append("No text during quiet hours.")
      } else {
        lines.append(p.detailed == true ? "Text with eligible notes." : "Private text alert.")
      }
    }
    if limits.call > 0 && p.calls == true {
      if !important {
        lines.append("Calls are for important reminders.")
      } else if p.isQuiet(due.addingTimeInterval(Double(delay * 60)), voice: true) {
        lines.append("No call during quiet hours.")
      } else {
        lines.append(delay == 0 ? "Call at the due time." : "Call after \(delay) min if still due.")
      }
    }
    return lines.joined(separator: " ")
  }
}

struct PhoneContact: Decodable {
  struct Event: Decodable {
    let kind: String
    let at: Date
    let state: String
    let status: String?
    let sample, signup: Bool
    var label: String {
      if kind == "verify" { return "Verification" }
      if sample { return "Test call" }
      if signup { return "SMS signup" }
      return kind == "call" ? "Important call" : "Text message"
    }
    var result: String {
      switch status ?? state {
      case "no-answer": return "No answer"
      case "uncertain": return "Unconfirmed"
      case "in-progress": return "In progress"
      default: return (status ?? state).capitalized
      }
    }
  }
  var revision: String
  var verified: Bool
  var last, zone, smsZone: String?
  var until, pending: Date?
  var retryMs: Int
  var calls, urgent, extendedWait: Bool?
  var sms, smsPaused, smsPending, smsStopped, smsAvailable: Bool?
  var detailed, notesRequested, notesAvailable, detailsAvailable: Bool?
  var recent: [Event]

  var subscribed: Bool { sms == true || smsPaused == true }
  var masked: String { last.map { "••• ••• " + $0 } ?? "Verified number" }
  var textsLabel: String {
    if !verified { return pending == nil ? "Set up" : "Verify" }
    if smsPending == true { return "Confirming" }
    if smsStopped == true { return "Stopped" }
    if smsPaused == true { return "Paused" }
    if sms == true { return detailed == true ? "With notes" : "On" }
    return "Off"
  }
  var callsLabel: String {
    if !verified { return pending == nil ? "Set up" : "Verify" }
    return calls == true ? "Important only" : "Off"
  }
  func isQuiet(_ date: Date, voice: Bool) -> Bool {
    var local = Calendar(identifier: .gregorian)
    guard let tz = (voice ? zone : smsZone ?? zone).flatMap(TimeZone.init(identifier:)) else {
      return false
    }
    local.timeZone = tz
    let hour = local.component(.hour, from: date)
    if !voice { return !(8..<21).contains(hour) }
    if urgent == true { return false }
    let weekend = [1, 7].contains(local.component(.weekday, from: date))
    return !(weekend ? 10..<18 : 9..<21).contains(hour)
  }
  func counts(_ kind: String) -> Int { recent.filter { $0.kind == kind }.count }
  func nextTest(_ limit: Int) -> Date? {
    let calls = recent.filter { $0.kind == "call" }.map(\.at).sorted(by: >)
    guard let last = calls.first, limit > 0 else { return nil }
    let hourly = last.addingTimeInterval(3600)
    return calls.count < limit ? hourly : max(hourly, calls[limit - 1].addingTimeInterval(86400))
  }
}

// Follow saved delivery until the first explicit choice, including switching off.
// A changed number or consent revision must never be picked up mid-draft.
struct NewReminderPhone {
  private var initialRevision: String?
  var override: PhoneSelection?
  mutating func load(_ revision: String?) {
    if initialRevision == nil { initialRevision = revision }
  }
  func selection(_ panel: ControlPanel?, important: Bool, enabled: Bool) -> PhoneSelection {
    if let override { return override }
    guard enabled, let initialRevision, initialRevision == panel?.phone?.revision,
      panel?.eligible(important) == true
    else { return PhoneSelection() }
    return PhoneSelection(revision: initialRevision)
  }
}

struct PhoneSelection {
  var revision: String?
  var enabled: Bool { revision != nil }
  var consent: [String: Any]? { revision.map { ["revision": $0, "confirm": true] } }
  func valid(_ panel: ControlPanel?, important: Bool) -> Bool {
    !enabled || (revision == panel?.phone?.revision && panel?.eligible(important) == true)
  }
}
