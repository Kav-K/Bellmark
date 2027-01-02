import SwiftUI

struct SettingsScreen: View {
  @EnvironmentObject var store: Store
  @Environment(\.dismiss) var dismiss
  @State private var dialog: Confirm?
  private enum Confirm: String, Identifiable {
    case signout, preview, pause
    var id: String { rawValue }
    var title: String {
      switch self {
      case .preview: "Show reminder notes?"
      case .signout: "Sign out of this iPhone?"
      case .pause: "Pause all reminders?"
      }
    }
    var message: String {
      switch self {

      case .preview:
        "Apple will process the note, which may appear on your lock screen. You can turn previews off at any time."
      case .signout:
        "This phone will stop receiving new push notifications. Your reminders stay in Bellmark."
      case .pause:
        "Pauses synced reminders across Discord, texts, calls and linked phones. On-device reminders keep working."
      }
    }
    var confirm: String {
      switch self {
      case .preview: "Show previews"
      case .signout: "Sign out"
      case .pause: "Pause delivery"
      }
    }
  }

  func update(_ key: String, _ value: Any) { Task { await store.settings([key: value]) } }
  private func confirm(_ d: Confirm) {
    switch d {
    case .pause: update("enabled", false)
    case .preview: Task { await store.previews(true) }
    case .signout: Task { await store.signOut() }
    }
  }
  var body: some View {
    NavigationStack {
      if let home = store.home {
        Form {
          if home.preferences.zone == nil { zoneSection(home.preferences) }
          alerts(home.device)
          if home.preferences.zone != nil { zoneSection(home.preferences) }
          channels(home)
          Section {
            NavigationLink {
              LinkedDevices()
            } label: {
              SettingsRow(
                "Linked phones", "iphone.gen3.radiowaves.left.and.right",
                store.controls.map { String($0.devices.count) })
            }.accessibilityIdentifier("linked-phones")
            NavigationLink {
              CalendarSharing()
            } label: {
              SettingsRow(
                "Calendar subscription", "calendar.badge.clock",
                store.controls.map { $0.subscription == nil ? "Off" : "On" })
            }.accessibilityIdentifier("shared-calendar")
            NavigationLink {
              AISettings()
            } label: {
              SettingsRow("AI & privacy", "bubble.left.and.text.bubble.right", nil)
            }.accessibilityIdentifier("ai-options")
            NavigationLink {
              PhoneAgenda()
            } label: {
              SettingsRow("On this iPhone", "iphone", nil)
            }
          } header: {
            Text("Connections")
          }
          Section {
            NavigationLink {
              AccountSettings()
            } label: {
              SettingsRow("Account & support", "person.crop.circle", nil)
            }.accessibilityIdentifier("account-options")
            Button("Sign out", role: .destructive) { dialog = .signout }
          } footer: {
            Text(
              home.device.label + "   ·   Bellmark "
                + (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
                  ?? "1.0"))
          }
        }
        .scrollContentBackground(.hidden).background(Brand.paper)
        .refreshable { await store.refresh() }
        .navigationTitle("Settings").navigationBarTitleDisplayMode(.inline)
        .disabled(store.working)
        .toolbar {
          ToolbarItem(placement: .confirmationAction) {
            Button("Close") { dismiss() }.accessibilityIdentifier("close-settings")
          }
        }
        .alert(item: $dialog) { d in
          Alert(
            title: Text(d.title), message: Text(d.message),
            primaryButton: .default(Text(d.confirm), action: { confirm(d) }),
            secondaryButton: .cancel())
        }
        .safeAreaInset(edge: .bottom) { StatusBar() }
      }
    }
  }
  @ViewBuilder func zoneSection(_ preferences: Dashboard.Preferences) -> some View {
    Section {
      NavigationLink {
        ZoneList()
      } label: {
        VStack(alignment: .leading, spacing: 4) {
          Label("Time zone", systemImage: "globe")
          if let zone = preferences.zone {
            TimelineView(.everyMinute) { tick in
              Text(
                zone.replacingOccurrences(of: "_", with: " ") + " · "
                  + tick.date.formatted(
                    Date.FormatStyle(
                      date: .omitted, time: .shortened, timeZone: preferences.timeZone)))
            }.foregroundStyle(Brand.secondary).font(.subheadline)
          } else {
            Text("Choose your time zone").foregroundStyle(Brand.secondary).font(.subheadline)
          }
        }
      }.accessibilityIdentifier("zone")
    } footer: {
      if preferences.zone == nil { Text("Choose your time zone before setting a reminder.") }
    }
  }
  @ViewBuilder func alerts(_ device: Dashboard.Device) -> some View {
    Section {
      if store.denied {
        Button("Open iPhone notification settings") {
          if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
            UIApplication.shared.open(url)
          }
        }
      }
      Toggle(
        isOn: Binding(
          get: { device.enabled || store.registering },
          set: { on in
            Task { if on { await store.enable() } else { await store.disable() } }
          })
      ) {
        if store.registering {
          HStack {
            ProgressView()
            Text("Connecting…")
          }
        } else {
          Label("Push notifications", systemImage: "bell.badge")
        }
      }.disabled(
        store.working || store.registering
          || (!device.enabled && (!device.available || store.denied))
      )
      .accessibilityIdentifier("push")
      if device.enabled {
        Toggle(
          "Show note previews",
          isOn: Binding(
            get: { device.previews },
            set: { value in
              if value { dialog = .preview } else { Task { await store.previews(false) } }
            })
        ).disabled(store.registering)
        Button("Send a test notification") { Task { await store.test() } }.disabled(
          !device.available || store.registering)
      }
    } header: {
      Text("This iPhone")
    } footer: {
      if !device.available {
        Text("Apple push is being set up. You can still receive Discord reminders.")
      } else if store.denied {
        Text("Allow notifications in iPhone Settings, then enable push here.")
      } else if store.home?.preferences.enabled == false {
        Text("Push resumes when you turn on Deliver my reminders.")
      } else {
        Text(
          device.previews
            ? "Reminder notes may appear on your lock screen."
            : "Alerts keep the note private until you open Bellmark.")
      }
    }
  }
  @ViewBuilder private func channels(_ home: Dashboard) -> some View {
    let pref = home.preferences
    let controls = store.controls
    let phone = controls?.phone
    let unavailable = controls == nil ? "…" : "Unavailable"
    Section {
      Toggle(
        "Deliver my reminders",
        isOn: Binding(
          get: { pref.enabled }, set: { if $0 { update("enabled", true) } else { dialog = .pause } }
        )
      ).accessibilityIdentifier("all-delivery")
      if !pref.enabled {
        Text("Synced alerts are paused. Your delivery choices are saved.")
          .font(.subheadline).foregroundStyle(Brand.rust)
          .accessibilityIdentifier("synced-paused")
      }
      NavigationLink {
        DiscordPreferences()
      } label: {
        SettingsRow(
          "Discord", "bubble.left.and.bubble.right",
          !pref.enabled
            ? "Paused"
            : controls?.dmState == "blocked"
              ? "Check access" : pref.briefing.map { "\($0) AM briefing" } ?? "On")
      }.accessibilityIdentifier("discord-options")
      NavigationLink {
        ContactSettings(channel: .text)
      } label: {
        SettingsRow(
          "Text messages", "message",
          !pref.enabled && phone?.sms == true ? "Paused" : phone?.textsLabel ?? unavailable)
      }.accessibilityIdentifier("text-options")
      NavigationLink {
        ContactSettings(channel: .call)
      } label: {
        SettingsRow(
          "Phone calls", "phone",
          !pref.enabled && phone?.calls == true ? "Paused" : phone?.callsLabel ?? unavailable)
      }.accessibilityIdentifier("call-options")
    } header: {
      Text("Reminder delivery")
    } footer: {
      if !pref.enabled {
        Text("This includes Discord, texts, calls and linked phones. Local reminders keep working.")
      } else if let p = phone, p.verified {
        Text("Texts and calls use \(p.masked).")
      } else {
        Text("Texts and important calls are optional. Verify your number once to set them up.")
      }
    }
  }
}

struct SettingsRow: View {
  let title, symbol: String
  let value: String?
  init(_ title: String, _ symbol: String, _ value: String?) {
    self.title = title
    self.symbol = symbol
    self.value = value
  }
  var body: some View {
    HStack(spacing: 12) {
      Image(systemName: symbol)
        .foregroundStyle(Brand.leaf)
        .dynamicTypeSize(...DynamicTypeSize.xLarge)
        .frame(width: 26).accessibilityHidden(true)
      ViewThatFits(in: .horizontal) {
        HStack {
          Text(title).fixedSize()
          Spacer(minLength: 6)
          if let value {
            Text(value).font(.subheadline).foregroundStyle(Brand.secondary).fixedSize()
          }
        }
        VStack(alignment: .leading, spacing: 3) {
          Text(title)
          if let value { Text(value).font(.subheadline).foregroundStyle(Brand.secondary) }
        }.frame(maxWidth: .infinity, alignment: .leading)
      }
    }.accessibilityElement(children: .combine)
  }
}

extension View {
  func settingsPage(_ title: String, _ store: Store) -> some View {
    self.scrollContentBackground(.hidden).background(Brand.paper)
      .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
      .refreshable { await store.refresh(register: false) }
      .disabled(store.working)
      .safeAreaInset(edge: .bottom) { StatusBar() }
  }
}
struct SettingsConfirmation: Identifiable {
  let id = UUID()
  let title, message, action: String
  var destructive = false
  let run: () -> Void
  var alert: Alert {
    let primary: Alert.Button =
      destructive ? .destructive(Text(action), action: run) : .default(Text(action), action: run)
    return Alert(
      title: Text(title), message: Text(message), primaryButton: primary, secondaryButton: .cancel()
    )
  }
}
struct DeliveryTiming: View {
  let title: String
  let id: String
  let choices: [(String, Int)]
  @Binding var selection: Int
  @Environment(\.dynamicTypeSize) private var typeSize
  private var picker: some View {
    Picker(title, selection: $selection) {
      ForEach(choices.indices, id: \.self) { i in
        Text(choices[i].0).tag(choices[i].1)
      }
    }
    .accessibilityIdentifier(id)
  }
  var body: some View {
    if typeSize >= .xxLarge {
      picker.pickerStyle(.inline)
    } else {
      VStack(alignment: .leading, spacing: 10) {
        Text(title).accessibilityHidden(true)
        picker.pickerStyle(.segmented).labelsHidden()
      }.padding(.vertical, 5)
    }
  }
}

struct DiscordPreferences: View {
  @EnvironmentObject var store: Store
  var body: some View {
    Form {
      if let p = store.home?.preferences {
        Section {
          Picker(
            "Morning briefing",
            selection: Binding(
              get: { p.briefing ?? 0 },
              set: { hour in
                Task {
                  if hour == 0 {
                    await store.settings(["briefing": NSNull()])
                  } else {
                    await store.settings(["briefing": hour])
                  }
                }
              })
          ) {
            Text("Off").tag(0)
            ForEach(5...11, id: \.self) { h in Text("\(h) AM").tag(h) }
          }.disabled(p.zone == nil)
            .accessibilityValue(Text(p.briefing.map { "\($0) AM" } ?? "Off"))
            .accessibilityIdentifier("briefing")
          DeliveryTiming(
            title: "Follow-up DMs", id: "follow",
            choices: [("Off", 0), ("5 min", 1), ("5 & 15 min", 2)],
            selection: Binding(
              get: { p.follow }, set: { n in Task { await store.settings(["follow": n]) } })
          )
        } footer: {
          Text(
            "Briefings follow your time zone. Follow-up DMs go out after the reminder is due. Turning them off also stops persistent nudges."
          )
          if let cap = store.controls?.limits.repeats, p.follow > cap {
            Text("Currently limited to \(cap) follow-ups per reminder.")
          }
        }
        Section {
          Button("Send a test DM") {
            Task { await store.panel("discord", success: "Test sent to Discord") }
          }
          .accessibilityIdentifier("test-discord")
          Link("Refresh Discord commands", destination: Address.refresh)
        } footer: {
          if store.controls?.dmState == "blocked" {
            Text("Allow direct messages from Bellmark in Discord, then test again.")
              .foregroundStyle(Brand.rust)
          } else {
            Text("Test your connection without scheduling a reminder.")
          }
        }
      }
    }.settingsPage("Discord", store)
  }
}

struct AISettings: View {
  @EnvironmentObject var store: Store
  @State private var chat = false
  var body: some View {
    Form {
      if let p = store.home?.preferences {
        Section {
          Toggle(
            "Suggest times with AI",
            isOn: Binding(
              get: { p.timeHelp }, set: { on in Task { await store.settings(["timeHelp": on]) } })
          )
          .accessibilityIdentifier("ai-time")
        } footer: {
          Text(
            "When the time is unclear, Bellmark sends the time phrase and your local clock to OpenAI."
          )
          if store.controls?.limits.timeHelp == false {
            Text("AI time suggestions are temporarily unavailable.")
          }
        }
        Section {
          Toggle(
            "Use AI for complex DMs",
            isOn: Binding(
              get: { p.chat },
              set: { on in
                if on { chat = true } else { Task { await store.settings(["chat": false]) } }
              })
          ).disabled(p.zone == nil).accessibilityIdentifier("ai-chat")
        } footer: {
          Text("Simple DM commands work without AI. Turning this off clears conversation memory.")
        }
        Link("Privacy policy", destination: Address.privacy)
      }
    }.settingsPage("AI & privacy", store)
      .alert("Use AI for complex DMs?", isPresented: $chat) {
        Button("Use AI") { Task { await store.settings(["chat": true], consent: true) } }
        Button("Cancel", role: .cancel) {}
      } message: {
        Text(
          "OpenAI receives your messages, recent replies, local time and active reminder notes and schedules. Memory lasts 20 minutes. Type “forget” to clear it."
        )
      }
  }
}

struct ZoneList: View {
  @EnvironmentObject var store: Store
  @Environment(\.dismiss) var dismiss
  @State private var query = ""
  private let choices = Array(Set(TimeZone.knownTimeZoneIdentifiers + ["UTC"])).sorted()
  var body: some View {
    List {
      if query.isEmpty {
        Section {
          choice(TimeZone.current.identifier)
        } header: {
          Text("On this iPhone")
        } footer: {
          Text(
            "New reminders use this time zone. Existing series keep their original times. Review text and call hours separately."
          )
        }
      }
      Section("All time zones") {
        ForEach(
          choices.filter {
            query.isEmpty
              || $0.replacingOccurrences(of: "_", with: " ").localizedCaseInsensitiveContains(query)
          }, id: \.self
        ) { zone in
          choice(zone)
        }
      }
    }.searchable(text: $query, prompt: "Search cities").navigationTitle("Time zone")
      .disabled(store.working).safeAreaInset(edge: .bottom) { StatusBar() }
  }
  private func choice(_ zone: String) -> some View {
    Button {
      Task { if await store.settings(["zone": zone]) { dismiss() } }
    } label: {
      HStack {
        Text(zone.replacingOccurrences(of: "_", with: " ")).foregroundStyle(Brand.ink)
        Spacer()
        if zone == store.home?.preferences.zone { Image(systemName: "checkmark") }
      }
    }
  }
}
