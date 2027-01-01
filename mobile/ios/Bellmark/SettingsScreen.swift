import SwiftUI

struct SettingsScreen: View {
  @EnvironmentObject var store: Store
  @Environment(\.dismiss) var dismiss
  @State private var dialog: Confirm?
  private enum Confirm: String, Identifiable {
    case signout, chat, preview, pause
    var id: String { rawValue }
    var title: String {
      switch self {
      case .chat: "Turn on reminder chat?"
      case .preview: "Show reminder notes?"
      case .signout: "Sign out of this iPhone?"
      case .pause: "Pause all reminders?"
      }
    }
    var message: String {
      switch self {
      case .chat:
        "Bellmark sends your messages to the bot, recent conversation and active reminder notes and schedules to OpenAI. Memory lasts 20 minutes. You review changes before saving."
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
      case .chat: "Enable chat"
      case .preview: "Show previews"
      case .signout: "Sign out"
      case .pause: "Pause delivery"
      }
    }
  }

  func update(_ key: String, _ value: Any) { Task { await store.settings([key: value]) } }
  func bind<T>(_ field: String, _ value: T) -> Binding<T> {
    Binding(get: { value }, set: { update(field, $0) })
  }
  private func confirm(_ d: Confirm) {
    switch d {
    case .pause: update("enabled", false)
    case .chat: Task { await store.settings(["chat": true], consent: true) }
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
          delivery(home.preferences)
          privacy(home.preferences)
          Section {
            Link("Text, call and calendar settings ↗", destination: Address.settings)
            NavigationLink {
              PhoneAgenda()
            } label: {
              Label("On this iPhone", systemImage: "iphone")
            }
            Link("Privacy policy", destination: Address.privacy)
            Link("Terms of use", destination: Address.terms)
            Link("Delete my Bellmark account ↗", destination: Address.account)
              .foregroundStyle(Brand.rust)
            Button("Sign out", role: .destructive) { dialog = .signout }
          } footer: {
            Text(home.device.label + "   ·   Bellmark 1.0")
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
          Text(
            preferences.zone?.replacingOccurrences(of: "_", with: " ") ?? "Choose your time zone"
          )
          .foregroundStyle(Brand.secondary).font(.subheadline)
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
      } else {
        Text(
          device.previews
            ? "Reminder notes may appear on your lock screen."
            : "Alerts keep the note private until you open Bellmark.")
      }
    }
  }
  @ViewBuilder func delivery(_ pref: Dashboard.Preferences) -> some View {
    Section {
      Toggle(
        "Deliver my reminders",
        isOn: Binding(
          get: { pref.enabled },
          set: { value in
            if value { update("enabled", true) } else { dialog = .pause }
          }))
      Picker(
        "Morning DM",
        selection: Binding(
          get: { pref.briefing ?? 0 },
          set: { hour in
            if hour == 0 { update("briefing", NSNull()) } else { update("briefing", hour) }
          })
      ) {
        Text("Off").tag(0)
        ForEach(5...11, id: \.self) { h in Text("\(h) AM").tag(h) }
      }.disabled(pref.zone == nil)
      Picker("Follow-up DMs", selection: bind("follow", pref.follow)) {
        Text("Off").tag(0)
        Text("One").tag(1)
        Text("Two").tag(2)
      }
      Picker("Important call delay", selection: bind("callDelay", pref.callDelay)) {
        Text("At due time").tag(0)
        Text("5 minutes").tag(5)
        Text("15 minutes").tag(15)
      }
    } header: {
      Text("Across Bellmark")
    } footer: {
      Text(
        "Follow-ups control persistent nudges. Calls require opt-in. These settings only apply to synced reminders."
      )
    }
  }
  @ViewBuilder func privacy(_ pref: Dashboard.Preferences) -> some View {
    Section {
      Toggle("Suggest times with AI", isOn: bind("timeHelp", pref.timeHelp))
      Toggle(
        "Chat in Bellmark DMs",
        isOn: Binding(
          get: { pref.chat },
          set: { on in
            if on { dialog = .chat } else { update("chat", false) }
          })
      ).disabled(pref.zone == nil)
    } header: {
      Text("Optional AI")
    } footer: {
      Text(
        "Time suggestions send uncertain time phrases and your local clock to OpenAI. Chat shares active notes and a short conversation. Turn it off to clear memory."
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
        Section("On this iPhone") { choice(TimeZone.current.identifier) }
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
