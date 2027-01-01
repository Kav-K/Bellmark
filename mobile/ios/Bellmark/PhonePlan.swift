import Foundation
import UIKit
import UserNotifications

/// A separate, device-only list. Nothing here uses a session or the Bellmark API.
struct PhoneNote: Codable, Identifiable, Equatable {
  let id: UUID
  var note: String
  var due: Date
  var identifier: String { PhonePlan.prefix + id.uuidString }
  var request: UNNotificationRequest {
    let content = UNMutableNotificationContent()
    content.title = "Bellmark"
    content.body = "A reminder is due on this iPhone."
    content.sound = .default
    content.threadIdentifier = "bellmark.on-device"
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .gmt
    var components = calendar.dateComponents(
      [.year, .month, .day, .hour, .minute, .second], from: due)
    components.timeZone = .gmt
    components.calendar = calendar
    return UNNotificationRequest(
      identifier: identifier, content: content,
      trigger: UNCalendarNotificationTrigger(dateMatching: components, repeats: false))
  }
}

struct PhonePlan {
  static let prefix = "bellmark.local."
  static let limit = 48
  let folder: URL
  init(
    folder: URL = URL.applicationSupportDirectory.appending(
      path: "OnDevice", directoryHint: .isDirectory)
  ) {
    self.folder = folder
  }
  var file: URL { folder.appending(path: "agenda-v1.json") }
  func read() throws -> [PhoneNote] {
    // An unreadable protected file must never look like an empty plan.
    // Reconciliation would otherwise cancel every pending local reminder.
    do {
      return try JSONDecoder().decode([PhoneNote].self, from: Data(contentsOf: file)).sorted {
        $0.due < $1.due
      }
    } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
      return []
    }
  }
  func save(_ items: [PhoneNote]) throws {
    var dir = folder
    try FileManager.default.createDirectory(
      at: dir, withIntermediateDirectories: true,
      attributes: [.protectionKey: FileProtectionType.complete])
    var flags = URLResourceValues()
    flags.isExcludedFromBackup = true
    try dir.setResourceValues(flags)
    let data = try JSONEncoder().encode(items)
    try data.write(to: file, options: [.atomic, .completeFileProtection])
  }
  static func nextDue(_ notes: [PhoneNote], after instant: Date) -> Date? {
    notes.lazy.map(\.due).filter { $0 > instant }.min()
  }
  static func current(_ all: [PhoneNote], now: Date) -> [PhoneNote] {
    all.filter { $0.due.addingTimeInterval(7 * 86400) > now }.sorted { $0.due < $1.due }
  }
  static func obsolete(_ all: [String], keeping active: [PhoneNote]) -> [String] {
    let keep = Set(active.map(\.identifier))
    return all.filter { $0.hasPrefix(prefix) && !keep.contains($0) }
  }
}

@MainActor final class PhoneList: ObservableObject {
  private let plan = PhonePlan()
  private let center = UNUserNotificationCenter.current()
  @Published private(set) var notes: [PhoneNote] = []
  @Published private(set) var busy = false
  @Published private(set) var ready = false
  @Published private(set) var allowed = false
  @Published private(set) var blocked = false
  @Published var warning: String?
  @Published var undo: PhoneNote?
  private var clearUndo: Task<Void, Never>?
  private var needsRefresh = false

  private func finished() {
    busy = false
    if needsRefresh {
      needsRefresh = false
      Task { await load() }
    }
  }
  private func checkAccess(prompt: Bool) async {
    var status = await center.notificationSettings().authorizationStatus
    if prompt && status == .notDetermined {
      _ = try? await center.requestAuthorization(options: [.alert, .sound])
      status = await center.notificationSettings().authorizationStatus
    }
    allowed = Notifications.allowed(status)
    blocked = status == .denied
  }
  func load(ask: Bool = false) async {
    if busy {
      needsRefresh = true
      return
    }
    busy = true
    defer { finished() }
    do {
      guard UIApplication.shared.isProtectedDataAvailable else {
        throw CocoaError(.fileReadNoPermission)
      }
      let all = try plan.read()
      let current = PhonePlan.current(all, now: .now)
      if all.count != current.count { try plan.save(current) }
      notes = current
      ready = true
    } catch {
      ready = false
      warning = "Unlock your iPhone and try loading your reminders again."
      return
    }
    await checkAccess(prompt: ask)
    await reconcile()
  }
  /// Reconcile after permission changes or an interrupted save. Never touch remote alerts.
  private func reconcile() async {
    let pending = await center.pendingNotificationRequests()
    let future = notes.filter { $0.due > Date() }
    let stale = PhonePlan.obsolete(pending.map(\.identifier), keeping: future)
    if !stale.isEmpty { center.removePendingNotificationRequests(withIdentifiers: stale) }
    let delivered = await center.deliveredNotifications()
    let old = PhonePlan.obsolete(
      delivered.map { $0.request.identifier }, keeping: notes.filter { $0.due <= Date() })
    if !old.isEmpty { center.removeDeliveredNotifications(withIdentifiers: old) }
    guard allowed else { return }
    for item in future {
      let existing = pending.first(where: { $0.identifier == item.identifier })
      if let date = (existing?.trigger as? UNCalendarNotificationTrigger)?.nextTriggerDate(),
        abs(date.timeIntervalSince(item.due)) < 1
      {
        continue
      }
      guard item.due.timeIntervalSinceNow > 0.5 else { continue }
      do { try await center.add(item.request) } catch {
        warning = "Saved on this iPhone. iOS couldn’t schedule every alert. Pull down to retry."
      }
    }
  }

  @discardableResult
  func replace(_ updated: PhoneNote?, removing previous: PhoneNote? = nil, restoring: Bool = false)
    async -> Bool
  {
    guard ready && !busy else { return false }
    busy = true
    defer { finished() }
    var next = notes
    if let previous {
      guard let index = next.firstIndex(of: previous) else { return false }
      next.remove(at: index)
    }
    if let updated {
      guard !updated.note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
        updated.note.unicodeScalars.count <= 240, restoring || updated.due.timeIntervalSinceNow > 1,
        next.count < PhonePlan.limit, !next.contains(where: { $0.id == updated.id })
      else {
        warning = "Check the note, future time and available space."
        return false
      }
      next.append(updated)
      next.sort { $0.due < $1.due }
    }
    do { try plan.save(next) } catch {
      warning = "Couldn’t save on this iPhone. No changes were made."
      return false
    }
    warning = nil
    notes = next
    if let previous {
      center.removePendingNotificationRequests(withIdentifiers: [previous.identifier])
      center.removeDeliveredNotifications(withIdentifiers: [previous.identifier])
    }
    clearUndo?.cancel()
    undo = updated == nil ? previous : nil
    if undo != nil {
      clearUndo = Task { [weak self] in
        try? await Task.sleep(for: .seconds(12))
        if !Task.isCancelled { self?.undo = nil }
      }
    }
    if updated != nil { await checkAccess(prompt: !restoring) }
    await reconcile()
    return true
  }
}
