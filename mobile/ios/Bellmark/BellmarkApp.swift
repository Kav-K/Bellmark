import SwiftUI

enum BellmarkSheet: Identifiable {
  case phone, settings, compose
  case detail(Reminder)
  var id: String {
    switch self {
    case .phone: return "phone"
    case .settings: return "settings"
    case .compose: return "new"
    case .detail(let row): return "row-" + row.id
    }
  }
}

@main
struct BellmarkApp: App {
  @UIApplicationDelegateAdaptor(NotificationDelegate.self) private var delegate
  @StateObject private var store = Store()
  @Environment(\.scenePhase) private var phase
  @State private var route: BellmarkSheet?
  var body: some Scene {
    WindowGroup {
      ZStack {
        Brand.paper.ignoresSafeArea()
        if store.starting {
          ProgressView().tint(Brand.leaf)
        } else if store.home != nil {
          AgendaScreen(route: $route)
            .privacySensitive()
        } else if store.connected {
          VStack(spacing: 20) {
            BellMark().frame(width: 76, height: 76).background(
              Brand.green, in: RoundedRectangle(cornerRadius: 22))
            Text("Reconnect to Bellmark").font(.title2.bold())
            Text(store.warning ?? "Updating your reminders…").multilineTextAlignment(.center)
            Button("Try again") { Task { await store.refresh() } }.buttonStyle(BellButton())
              .disabled(store.working)
          }.padding(28)
        } else {
          Welcome(working: store.working, message: store.warning, onPhone: { route = .phone }) {
            Task { await store.signIn() }
          }
        }
      }
      // Keep sheet presentation outside the periodic agenda redraw and sign-in transition.
      .sheet(item: $route) { target in
        Group {
          switch target {
          case .phone:
            NavigationStack {
              PhoneAgenda().toolbar {
                ToolbarItem(placement: .confirmationAction) {
                  Button("Close") { route = nil }
                }
              }
            }
          case .settings: SettingsScreen()
          case .compose: Composer()
          case .detail(let item):
            Details(item: item).presentationDetents([.medium, .large]).presentationDragIndicator(
              .visible)
          }
        }.tint(Brand.leaf).environmentObject(store).privacySensitive()
      }
      .onChange(of: delegate.pendingPhoneOpen, initial: true) { _, open in
        guard open else { return }
        delegate.pendingPhoneOpen = false
        // Leave an in-progress editor intact.
        if route == nil { route = .phone }
      }
      .environmentObject(store)
      .tint(Brand.leaf)
      .task { await store.load() }
      .onReceive(
        NotificationCenter.default.publisher(
          for: UIApplication.protectedDataDidBecomeAvailableNotification)
      ) { _ in
        Task { await store.load() }
      }
      .onChange(of: phase) { _, value in
        if value == .active && store.connected && !store.starting {
          Task { await store.refresh() }
        }
      }
      .onChange(of: route?.id) { _, id in
        store.showControls(id != nil && id != "phone")
      }
      .onChange(of: store.connected) { _, active in
        if !active && route?.id != "phone" { route = nil }
      }
      .onReceive(NotificationCenter.default.publisher(for: .bellmarkToken)) { event in
        if let token = event.object as? String { Task { await store.received(token) } }
      }
      .onReceive(NotificationCenter.default.publisher(for: .bellmarkRegisterError)) { _ in
        if store.registering { store.registrationFailed() }
      }
      .onReceive(NotificationCenter.default.publisher(for: .bellmarkRefresh)) { _ in
        Task { await store.refresh(register: false) }
      }
    }
  }
}

struct StatusBar: View {
  @EnvironmentObject var store: Store
  var body: some View {
    if let text = store.warning ?? store.message {
      let error = store.warning != nil
      HStack(spacing: 12) {
        Image(systemName: error ? "exclamationmark.circle" : "checkmark.circle")
        Text(text).font(.subheadline).frame(maxWidth: .infinity, alignment: .leading)
        if !error && store.receipt != nil {
          Button("Undo") { Task { await store.undo() } }.font(.headline).foregroundStyle(Brand.gold)
            .disabled(store.working)
        }
        Button {
          if error { store.warning = nil } else { store.dismissMessage() }
        } label: {
          Image(systemName: "xmark").frame(minWidth: 34, minHeight: 40)
        }
        .accessibilityLabel("Dismiss")
      }.foregroundStyle(.white).padding(.leading, 16).padding(.trailing, 6).padding(.vertical, 6)
        .background(
          error ? Color(red: 0.5, green: 0.17, blue: 0.10) : Brand.green,
          in: RoundedRectangle(cornerRadius: 16)
        )
        .padding(.horizontal, 16).padding(.vertical, 8)
        .accessibilityElement(children: .contain)
    }
  }
}
