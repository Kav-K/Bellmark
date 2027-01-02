import SafariServices
import SwiftUI

enum ContactChannel: String {
  case text = "Text messages"
  case call = "Phone calls"
}

struct ContactSettings: View {
  let channel: ContactChannel
  @EnvironmentObject var store: Store
  @Environment(\.scenePhase) private var phase
  @State private var confirmation: SettingsConfirmation?
  @State private var signup = false

  var body: some View {
    Form {
      if let home = store.home, let panel = store.controls, let phone = panel.phone {
        let pref = home.preferences
        if phone.verified {
          if !pref.enabled {
            Section {
              Label("Delivery is paused in Settings.", systemImage: "pause.circle")
                .foregroundStyle(Brand.rust)
            }
          }
          if channel == .call { calls(phone, panel, pref) } else { texts(phone, panel, pref) }
          number(phone, pref)
          history(phone)
        } else if pref.zone == nil {
          Section {
            NavigationLink("Choose your time zone") { ZoneList() }
          } footer: {
            Text("Set your local hours before verifying your number.")
          }
        } else {
          VerifyContact(phone: phone, limit: panel.limits.verify, snapshot: home.now)
          if channel == .call { delay(pref) }
        }
      } else {
        Section {
          if store.working {
            ProgressView("Checking phone settings…")
          } else {
            Text("Phone settings are temporarily unavailable.")
            Button("Try again") { Task { await store.refresh(register: false) } }
          }
        }
      }
    }
    .scrollDismissesKeyboard(.immediately)
    .settingsPage(channel.rawValue, store)
    .alert(item: $confirmation) { $0.alert }
    .onChange(of: phase) { _, value in if value == .background { confirmation = nil } }
    .sheet(isPresented: $signup, onDismiss: { Task { await store.refresh(register: false) } }) {
      TextSignup().ignoresSafeArea()
    }
  }

  private func confirm(
    _ title: String, _ message: String, _ button: String, _ panel: String,
    _ phone: PhoneContact, fields: [String: Any] = [:], success: String, destructive: Bool = false
  ) {
    let previous = store.home?.previous
    var input = fields
    input["revision"] = phone.revision
    input["confirm"] = true
    confirmation = SettingsConfirmation(
      title: title, message: message, action: button, destructive: destructive
    ) {
      Task { await store.panel(panel, input, success: success, previous: previous) }
    }
  }

  @ViewBuilder private func number(_ phone: PhoneContact, _ p: Dashboard.Preferences) -> some View {
    Section {
      Label(phone.masked, systemImage: "checkmark.shield").monospacedDigit()
        .accessibilityLabel("Verified number ending in " + (phone.last ?? ""))
      if let zone = p.zone, phone.zone != zone || (phone.subscribed && phone.smsZone != zone) {
        Button("Use \(zone.replacingOccurrences(of:"_",with:" ")) for phone alerts") {
          confirm(
            "Update phone hours?",
            "Both texts and calls will use \(zone). Your delivery choices stay the same.",
            "Update hours", "phoneZone", phone, success: "Phone hours updated")
        }.accessibilityIdentifier("match-zone")
      }
      Button("Remove phone number", role: .destructive) {
        confirm(
          "Remove \(phone.masked)?",
          "This stops texts and calls. To use them again, verify a number and opt in again. Push alerts are separate.",
          "Remove number", "remove", phone, success: "Phone number removed", destructive: true)
      }.accessibilityIdentifier("remove-number")
    } header: {
      Text("Verified number")
    } footer: {
      if let until = phone.until {
        Text(
          "Renew by \(until.formatted(date:.abbreviated,time:.omitted)). To change numbers, remove this one first."
        )
      }
    }
  }

  @ViewBuilder private func history(_ phone: PhoneContact) -> some View {
    Section {
      if !phone.recent.isEmpty {
        ForEach(Array(phone.recent.prefix(5).enumerated()), id: \.offset) { _, event in
          LabeledContent {
            Text(event.result).font(.subheadline)
          } label: {
            Text(event.label)
            Text(event.at.formatted(date: .abbreviated, time: .shortened))
          }
        }
      }
      Button("Refresh status") { Task { await store.refresh(register: false) } }
        .accessibilityIdentifier("refresh-activity")
    } header: {
      Text("Recent phone activity")
    } footer: {
      Text("Last 24 hours. Shared limits also apply.")
    }
  }

  @ViewBuilder private func delay(_ pref: Dashboard.Preferences) -> some View {
    DeliveryTiming(
      title: "Call delay", id: "call-delay",
      choices: [("When due", 0), ("5 min", 5), ("15 min", 15)],
      selection: Binding(
        get: { pref.callDelay }, set: { n in Task { await store.settings(["callDelay": n]) } })
    )
  }

  private func changeCall(
    _ phone: PhoneContact, on: Bool, urgent: Bool, wait: Bool,
    title: String, message: String, action: String
  ) {
    confirm(
      title, message, action, "calls", phone,
      fields: ["calls": on, "urgent": urgent, "extendedWait": wait],
      success: on ? "Call preferences saved" : "Important calls off", destructive: !on)
  }

  @ViewBuilder private func calls(
    _ phone: PhoneContact, _ panel: ControlPanel, _ pref: Dashboard.Preferences
  ) -> some View {
    let active = phone.calls == true
    let urgent = phone.urgent == true
    let wait = phone.extendedWait == true
    let available = pref.enabled && panel.limits.call > 0
    let zone = pref.zone?.replacingOccurrences(of: "_", with: " ") ?? "your time zone"
    Section {
      Toggle(
        "Important calls",
        isOn: Binding(
          get: { active },
          set: { on in
            changeCall(
              phone, on: on, urgent: false, wait: false,
              title: on ? "Call \(phone.masked)?" : "Turn off important calls?",
              message: on
                ? "Bellmark will make automated calls for unacknowledged important reminders with phone alerts, including upcoming ones. Regular hours in \(zone) apply."
                : "This stops future reminder calls. Text and push settings stay the same.",
              action: on ? "Allow calls" : "Turn off")
          })
      ).disabled(!active && !available).accessibilityIdentifier("calls-toggle")
      delay(pref)
    } header: {
      Text(phone.masked)
    } footer: {
      if panel.limits.call == 0 {
        Text("Calling is temporarily paused.")
      } else {
        Text(
          "Mark a reminder done before the call starts to skip it. During the call, press 1 for Done or 2 to snooze 10 minutes."
        )
      }
    }
    if active {
      Section {
        Toggle(
          "Call during quiet hours",
          isOn: Binding(
            get: { urgent },
            set: { on in
              changeCall(
                phone, on: true, urgent: on, wait: wait,
                title: on ? "Allow calls at any hour?" : "Restore quiet hours?",
                message: on
                  ? "An important reminder can ring \(phone.masked) at night, including weekends."
                  : "Calls will follow regular hours in \(zone).",
                action: on ? "Allow anytime" : "Restore hours")
            })
        ).disabled(!available).accessibilityIdentifier("urgent-toggle")
        Toggle(
          "Wait longer for a line",
          isOn: Binding(
            get: { wait },
            set: { on in
              changeCall(
                phone, on: true, urgent: urgent, wait: on,
                title: on ? "Wait up to 75 minutes?" : "Use the standard wait?",
                message: on
                  ? "When both lines stay busy, keep your place for up to 75 minutes. Your calling hours still apply."
                  : "Bellmark will wait up to 25 minutes.",
                action: on ? "Wait longer" : "Use 25 minutes")
            })
        ).disabled(!available).accessibilityIdentifier("wait-toggle")
      } header: {
        Text("Timing")
      } footer: {
        Text(
          "Regular hours in \((phone.zone ?? zone).replacingOccurrences(of:"_",with:" ")) are 9 AM–9 PM weekdays and 10 AM–6 PM weekends. The usual wait for a busy line is up to 25 minutes."
        )
      }
    }
    Section {
      TimelineView(.periodic(from: .now, by: 1)) { _ in
        let next = phone.nextTest(panel.limits.call)
        let waiting = next.map { $0 > store.now } ?? false
        VStack(alignment: .leading, spacing: 6) {
          Button("Test call") {
            confirm(
              "Call \(phone.masked) now?",
              "Request one automated test. It counts toward your call limit and doesn’t change your settings.",
              "Call me now", "sample", phone, success: "Test call requested")
          }.disabled(!available || waiting).accessibilityIdentifier("call-sample")
          if waiting, let next {
            Text("Available after \(next.formatted(date:.abbreviated,time:.shortened)).")
              .font(.footnote).foregroundStyle(Brand.secondary)
          }
        }
      }
    } footer: {
      Text(
        "\(phone.counts("call")) of \(panel.limits.call) calls used in 24 hours. Reminder calls are at least two minutes apart. Tests require an hour since the last call."
      )
    }
  }

  @ViewBuilder private func texts(
    _ phone: PhoneContact, _ panel: ControlPanel, _ pref: Dashboard.Preferences
  ) -> some View {
    let active = phone.sms == true
    let available = pref.enabled && panel.limits.sms > 0 && phone.smsAvailable == true
    Section {
      if phone.subscribed {
        Toggle(
          "Reminder texts",
          isOn: Binding(
            get: { active },
            set: { on in
              Task {
                await store.panel(
                  "delivery", ["revision": phone.revision, "paused": !on],
                  success: on ? "Texts resumed" : "Texts paused")
              }
            })
        ).disabled(!active && !available).accessibilityIdentifier("sms-toggle")
        if phone.smsPaused == true {
          Text("Paused. Your subscription and format are saved.").font(.subheadline)
            .foregroundStyle(Brand.secondary)
        }
      } else if phone.smsPending == true {
        Label("Waiting for signup confirmation", systemImage: "clock")
      } else {
        if phone.smsStopped == true {
          Text(
            "To receive texts again, reply START to your last Bellmark text. Then sign up again here."
          )
          .foregroundStyle(Brand.secondary).accessibilityIdentifier("carrier-stopped")
        }
        if available {
          // Only a new carrier-confirmed web signup can clear a previous STOP.
          Button(phone.smsStopped == true ? "Sign up after START" : "Set up text messages") {
            signup = true
          }.accessibilityIdentifier("start-sms")
          Text(
            "Sign in with the same Discord account on the page that opens. Check the last four digits, save your choice and close the page to return."
          )
          .font(.subheadline).foregroundStyle(Brand.secondary)
        }
      }
      if panel.limits.sms == 0 || phone.smsAvailable != true {
        Text("Text delivery is currently unavailable.").foregroundStyle(Brand.rust)
      }
    } header: {
      Text(phone.masked)
    } footer: {
      Text(
        "8 AM–9 PM in \((phone.smsZone ?? phone.zone ?? "your time zone").replacingOccurrences(of:"_",with:" ")). At least 2 minutes apart. \(phone.counts("sms")) of \(panel.limits.sms) texts used in 24 hours."
      )
    }
    if phone.subscribed {
      let details = phone.detailed == true || phone.notesRequested == true
      if phone.notesAvailable == true || details {
        Section {
          Toggle(
            "Include my note and time",
            isOn: Binding(
              get: { details },
              set: { on in
                if on {
                  confirm(
                    "Show notes in texts?",
                    "This includes existing reminders. Twilio and your carrier can see eligible notes and times. They can appear on your lock screen. Long messages may use several SMS segments.",
                    "Include notes", "format", phone, fields: ["mode": "notes"],
                    success: "Text format updated")
                } else {
                  Task {
                    await store.panel(
                      "format", ["revision": phone.revision, "mode": "private"],
                      success: "Private text alerts on")
                  }
                }
              })
          ).disabled(!details && !available).accessibilityIdentifier("sms-notes")
          if phone.detailsAvailable == true && phone.detailed == true {
            Toggle(
              "Include Discord links",
              isOn: Binding(
                get: { phone.notesRequested != true },
                set: { on in
                  confirm(
                    "Change text details?",
                    on
                      ? "Twilio and your carrier can see the Discord message link. It may appear on your lock screen."
                      : "Eligible typed notes and times will remain visible. Discord links stay private.",
                    "Change details", "format", phone, fields: ["mode": on ? "details" : "notes"],
                    success: "Text format updated")
                })
            ).disabled(!available)
          }
        } header: {
          Text("Privacy")
        } footer: {
          Text(
            phone.detailsAvailable == true
              ? "Private alerts omit reminder notes and links."
              : "Saved Discord messages and notes with links or phone numbers get private alerts."
          )
        }
      }
    }
    if phone.subscribed || phone.smsPending == true {
      Section {
        Button("Unsubscribe from texts", role: .destructive) {
          confirm(
            "Unsubscribe \(phone.masked)?",
            phone.smsPending == true
              ? "This cancels enrollment. An SMS already sent may still arrive."
              : "This ends your subscription. To pause temporarily, turn off Reminder texts instead.",
            "Unsubscribe", "unsubscribe", phone, success: "Unsubscribed from texts",
            destructive: true)
        }.accessibilityIdentifier("unsubscribe-sms")
      } footer: {
        Text(
          "You can also reply STOP to unsubscribe or HELP for help. Message and data rates may apply."
        )
      }
    }
  }
}

// SMS enrollment stays on the registered website. Safari handles its login
// and cookies. No bearer, phone number or verification code is in the URL.
private struct TextSignup: UIViewControllerRepresentable {
  // Safari dismisses its own presentation. SwiftUI then runs onDismiss.
  // A second dismissal from the delegate would also close Settings.
  func makeUIViewController(context: Context) -> SFSafariViewController {
    SFSafariViewController(url: Address.signup)
  }
  func updateUIViewController(_ uiViewController: SFSafariViewController, context: Context) {}
}
