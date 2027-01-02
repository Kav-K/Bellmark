#if DEBUG && targetEnvironment(simulator)
  import Foundation
  extension ControlPanel {
    static func fixture(_ home: Dashboard, unverified: Bool) -> ControlPanel {
      let date = home.now
      var contact = PhoneContact(revision: "fixture", verified: !unverified, retryMs: 0, recent: [])
      if !unverified {
        contact.last = "0110"
        contact.until = date.addingTimeInterval(90 * 86400)
        contact.zone = "America/Toronto"
        contact.smsZone = contact.zone
        contact.calls = true
        contact.smsAvailable = true
        contact.notesAvailable = true
        let stopped = ProcessInfo.processInfo.arguments.contains("-CarrierStopped")
        contact.sms = !stopped
        contact.smsStopped = stopped
      }
      return ControlPanel(
        limits: .init(verify: 5, call: 3, sms: 30, repeats: 2, timeHelp: true),
        dmState: "sent", phone: contact,
        devices: [
          .init(
            id: home.device.id, platform: "ios", created: date, seen: date,
            expires: date.addingTimeInterval(90000), revision: 1, enabled: true),
          .init(
            id: "demo-Droid", platform: "android", created: date, seen: date,
            expires: date.addingTimeInterval(90000), revision: 2, enabled: false),
        ])
    }
    mutating func applyFixture(_ name: String, _ fields: [String: Any], at date: Date) throws {
      switch name {
      case "disconnect": devices.removeAll { $0.id == fields["id"] as? String }
      case "calendar":
        if fields["action"] as? String == "revoke" {
          subscription = nil
        } else {
          subscription = Link(
            revision: UUID().uuidString, titles: fields["titles"] as? Bool ?? false, created: date)
          newLink =
            Address.site.absoluteString + "/calendar/" + String(repeating: "A", count: 43) + ".ics"
        }
      case "discord": dmState = "sent"
      default:
        guard var p = phone, fields["revision"] as? String == p.revision else {
          throw ServiceError("Settings changed.", 409)
        }
        p.revision = UUID().uuidString
        switch name {
        case "code":
          p.pending = date.addingTimeInterval(300)
          p.retryMs = 15000
        case "verify":
          guard fields["code"] as? String == "123456" else {
            throw ServiceError("Invalid test code.", 400)
          }
          p.last = "0110"
          p.verified = true
          p.zone = "America/Toronto"
          p.smsAvailable = true
          p.pending = nil
          p.retryMs = 0
          p.until = date.addingTimeInterval(90 * 86400)
        case "calls":
          p.calls = fields["calls"] as? Bool
          p.urgent = fields["urgent"] as? Bool
          p.extendedWait = fields["extendedWait"] as? Bool
        case "sample":
          p.recent.insert(
            .init(
              kind: "call", at: date, state: "accepted", status: "completed", sample: true,
              signup: false), at: 0)
        case "delivery":
          p.smsPaused = fields["paused"] as? Bool
          p.sms = p.smsPaused != true
        case "format":
          p.detailed = fields["mode"] as? String == "notes"
          p.notesRequested = p.detailed
        case "unsubscribe":
          p.sms = false
          p.smsPaused = false
          p.notesRequested = false
          p.detailed = false
        case "remove":
          p = PhoneContact(revision: UUID().uuidString, verified: false, retryMs: 0, recent: [])
        case "phoneZone": break
        default: throw ServiceError("Unknown fixture action.")
        }
        phone = p
      }
    }
  }
#endif
