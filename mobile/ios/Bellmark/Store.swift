import SwiftUI
import UserNotifications

@MainActor final class Store: ObservableObject {
  @Published private(set) var home: Dashboard?
  @Published private(set) var working = false
  @Published private(set) var starting = true
  @Published private(set) var connected = false
  @Published private(set) var denied = false
  @Published private(set) var registering = false
  @Published var message: String?
  @Published var warning: String?
  @Published var receipt: UndoReceipt?
  private let browser = BrowserLogin()
  private var pendingAddress: String?
  // A switch can change while waiting for a fresh APNs registration.
  // Apply that intent only to the same signed-in device revision.
  private var pendingPreview: (id: String, revision: Int, enabled: Bool)?
  private var registeredAddress: String?
  private var refreshRequested = false
  private var includeSettings = false
  var controls: ControlPanel? { home?.settings }
  private var awaitingUnlock = false
  private var askingPermission = false
  private var loading = false
  private var notice: Task<Void, Never>?
  private var registrationTimeout: Task<Void, Never>?
  private var clockOffset: TimeInterval = 0
  var now: Date { Date().addingTimeInterval(clockOffset) }
  #if DEBUG && targetEnvironment(simulator)
    private let preview = SimulatorPreview.current
  #endif

  private func show(_ text: String, undo: UndoReceipt? = nil) {
    notice?.cancel()
    message = text
    receipt = undo
    notice = Task { [weak self] in
      try? await Task.sleep(for: .seconds(undo == nil ? 5 : 12))
      if !Task.isCancelled { self?.dismissMessage() }
    }
  }
  func dismissMessage() {
    message = nil
    receipt = nil
  }
  private func set(_ incoming: Dashboard) {
    var new = incoming
    // A newly issued feed URL belongs only to the sheet that requested it.
    if new.settings == nil && new.device.id == home?.device.id { new.settings = controls }
    new.settings?.newLink = nil
    new.settings?.uncertain = nil
    if let index = new.settings?.devices.firstIndex(where: { $0.id == new.device.id }) {
      new.settings?.devices[index].enabled = new.device.enabled
      new.settings?.devices[index].revision = new.device.revision
    }
    clockOffset = new.now.timeIntervalSinceNow
    if let current = home, current.device.enabled && !new.device.enabled {
      registrationTimeout?.cancel()
      pendingAddress = nil
      pendingPreview = nil
      registeredAddress = nil
      registering = false
      Notifications.clear()
    }
    home = new
    connected = true
    warning = nil
  }
  private func reset() {
    connected = false
    includeSettings = false
    refreshRequested = false
    awaitingUnlock = false
    home = nil
    pendingPreview = nil
    pendingAddress = nil
    registeredAddress = nil
    registrationTimeout?.cancel()
    registering = false
    warning = nil
    denied = false
    SecureValue.clear()
    Notifications.clear()
    dismissMessage()
  }
  private func fail(_ error: Error) {
    if error is CancellationError { return }
    if let failure = error as? ServiceError {
      if failure.status == 401 { reset() }
      warning = failure.message
    } else {
      warning = "Couldn’t reach Bellmark. Refresh before retrying a change."
    }
  }
  func load() async {
    guard starting || awaitingUnlock, !loading else { return }
    loading = true
    defer {
      starting = false
      loading = false
    }
    #if DEBUG && targetEnvironment(simulator)
      if let preview {
        set(preview.currentState())
        return
      }
    #endif
    do {
      let credential = try SecureValue.load()
      awaitingUnlock = false
      warning = nil
      connected = credential != nil
      if connected { await refresh() }
    } catch {
      // The Keychain may be inaccessible during unlock. Stay on the
      // reconnect screen, without offering to create a second session.
      awaitingUnlock = true
      connected = true
      fail(error)
    }
  }
  func signIn() async {
    guard !working, !connected else { return }
    working = true
    warning = nil
    do {
      let exchange = try await browser.authorize()
      let payload = try await API.call("exchange", body: exchange)
      let grant = try API.decode(API.Grant.self, payload)
      do {
        let snapshot = try API.decode(Dashboard.self, payload)
        try SecureValue.save(grant.token)
        set(snapshot)
      } catch {
        _ = try? await API.call("signout", token: grant.token)
        throw error
      }
    } catch {
      working = false
      fail(error)
      return
    }
    working = false
    await checkPermission()
  }
  func signOut() async {
    guard !working else { return }
    #if DEBUG && targetEnvironment(simulator)
      if preview != nil {
        reset()
        return
      }
    #endif
    working = true
    defer { working = false }
    do {
      if let token = try SecureValue.load() {
        _ = try await API.call("signout", token: token)
      }
      reset()
    } catch { fail(error) }
  }

  @discardableResult
  private func request(
    _ method: String, body: [String: Any] = [:], success: String? = nil,
    link: ((URL) -> Void)? = nil
  ) async
    -> Bool
  {
    guard connected, !working else { return false }
    working = true
    defer {
      working = false
      if refreshRequested {
        refreshRequested = false
        Task { await refresh() }
      } else if pendingAddress != nil {
        Task { await sendAddress() }
      }
    }
    do {
      let response = try await send(method, body)
      set(response)
      if let link {
        guard let url = ControlPanel.checkedLink(response.settings?.newLink) else {
          throw ServiceError("The calendar changed. Refresh before replacing its link.")
        }
        link(url)
      }
      if response.settings?.uncertain == true {
        warning =
          "The carrier hasn’t confirmed the call yet. Check recent activity before trying again."
      } else if let success {
        show(success, undo: response.undo)
      }
      return true
    } catch {
      let status = (error as? ServiceError)?.status
      if method != "sync" && (status == 409 || (status != 401 && body["panel"] != nil)) {
        // Keep the server's newer data and show the conflict. Never
        // replay a potentially destructive change on a new version.
        do {
          set(
            try await send(
              "sync", includeSettings || body["panel"] != nil ? ["settings": true] : [:]))
        } catch let revoked as ServiceError where revoked.status == 401 {
          fail(revoked)
          return false
        } catch { /* Present the original conflict. */  }
      }
      fail(error)
      return false
    }
  }

  private func send(_ method: String, _ body: [String: Any]) async throws -> Dashboard {
    #if DEBUG && targetEnvironment(simulator)
      if let preview { return try preview.request(method, body) }
    #endif
    guard let token = try SecureValue.load() else { throw ServiceError("Sign in again.", 401) }
    let data = try await API.call(method, token: token, body: body)
    let result = try API.decode(Dashboard.self, data)
    if (body["panel"] != nil || body["settings"] != nil) && result.settings == nil {
      throw ServiceError("Couldn’t load these settings. Try refreshing.")
    }
    return result
  }

  func showControls(_ visible: Bool) {
    includeSettings = visible
    if visible { Task { await refresh(register: false) } }
  }
  func refresh(register: Bool = true) async {
    if askingPermission {
      refreshRequested = true
      return
    }
    if awaitingUnlock {
      await load()
      return
    }
    guard connected else { return }
    if working {
      refreshRequested = true
      return
    }
    guard await request("sync", body: includeSettings ? ["settings": true] : [:]), register else {
      return
    }
    await checkPermission()
  }

  @discardableResult
  func settings(_ changes: [String: Any], consent: Bool = false) async -> Bool {
    guard let home else { return false }
    return await request(
      "preferences", body: ["changes": changes, "previous": home.previous, "chatConsent": consent],
      success: "Settings saved")
  }
  @discardableResult
  func panel(
    _ name: String, _ input: [String: Any] = [:], success: String? = nil,
    previous: String? = nil, link: ((URL) -> Void)? = nil
  ) async -> Bool {
    guard let home, name != "erase" else { return false }
    return await request(
      "preferences",
      body: ["panel": name, "input": input, "previous": previous ?? home.previous],
      success: success, link: link)
  }
  func eraseAccount() async {
    guard let home, connected, !working else { return }
    working = true
    defer {
      working = false
      if refreshRequested && connected {
        refreshRequested = false
        Task { await refresh() }
      }
    }
    do {
      #if DEBUG && targetEnvironment(simulator)
        if preview != nil {
          reset()
          return
        }
      #endif
      guard let token = try SecureValue.load() else { throw ServiceError("Sign in again.", 401) }
      let proof = try await browser.authorize()
      let data = try await API.call(
        "preferences", token: token,
        body: [
          "panel": "erase", "previous": home.previous,
          "input": ["proof": proof, "confirm": true] as [String: Any],
        ])
      struct Confirmation: Decodable { let signedOut: Bool }
      guard try API.decode(Confirmation.self, data).signedOut else {
        throw ServiceError("Account deletion wasn’t confirmed. Refresh before trying again.")
      }
      reset()
    } catch { fail(error) }
  }
  func create(
    note: String, due: Date, rule: String, persistent: Int, important: Bool,
    once: String, escalate: Bool, delivery: PhoneSelection
  ) async -> Bool {
    guard delivery.valid(controls, important: important) else {
      warning = "Your phone settings changed. Choose delivery again."
      return false
    }
    var data: [String: Any] = [
      "action": "create", "at": Int64(due.timeIntervalSince1970 * 1000), "rule": rule,
      "persistent": persistent, "important": important, "once": once, "note": note,
    ]
    data["escalate"] = escalate
    if let consent = delivery.consent { data["delivery"] = consent }
    return await request("action", body: data, success: "Reminder scheduled")
  }
  func delivery(
    _ item: Reminder, important: Bool, escalate: Bool, phone: PhoneSelection, keep: Bool
  ) async -> Bool {
    guard keep || phone.valid(controls, important: important) else {
      warning = "Your phone settings changed. Choose delivery again."
      return false
    }
    var body: [String: Any] = [
      "action": "delivery", "id": item.id, "version": item.version,
      "important": important, "escalate": escalate,
    ]
    if keep {
      body["delivery"] = "unchanged"
    } else if let consent = phone.consent {
      body["delivery"] = consent
    } else {
      body["delivery"] = false
    }
    return await request("action", body: body, success: "Delivery updated")
  }
  @discardableResult
  func update(_ item: Reminder, _ action: String, minutes: Int? = nil) async -> Bool {
    var body: [String: Any] = ["action": action, "id": item.id, "version": item.version]
    if let minutes { body["minutes"] = minutes }
    let success =
      switch action {
      case "done": item.recurring ? "Occurrence complete" : "Marked done"
      case "skip": "Occurrence skipped"
      case "snooze": "Snoozed for \(minutes ?? 10) minutes"
      default: item.recurring ? "Series cancelled" : "Reminder cancelled"
      }
    return await request("action", body: body, success: success)
  }
  func undo() async {
    guard let receipt else { return }
    await request(
      "action", body: ["action": "undo", "id": receipt.id, "version": receipt.version],
      success: "Reminder restored")
  }

  private func checkPermission() async {
    #if DEBUG && targetEnvironment(simulator)
      if preview != nil { return }
    #endif
    guard let device = home?.device else { return }
    let status = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
    guard home?.device.id == device.id, home?.device.revision == device.revision else { return }
    denied = status == .denied
    if device.shouldOfferPush(status), home?.preferences.enabled == true,
      UIApplication.shared.applicationState == .active
    {
      await enable()
      return
    }
    guard device.enabled else { return }
    if !Notifications.allowed(status) {
      await disable()
    } else if home?.device.available == true && registeredAddress == nil && !registering {
      startRegistration()
    }
  }
  func enable() async {
    guard !working, !registering, !askingPermission, let d = home?.device, !d.enabled, d.available
    else { return }
    // iOS can re-activate the scene before requestAuthorization resumes.
    // Don't let a background sync consume the user's switch change.
    askingPermission = true
    registering = true
    var waitingForToken = false
    defer {
      askingPermission = false
      if !waitingForToken { registering = false }
      if refreshRequested && !working {
        refreshRequested = false
        Task { await refresh() }
      }
    }
    do {
      let center = UNUserNotificationCenter.current()
      let granted = try await center.requestAuthorization(options: [.alert, .sound])
      guard home?.device.id == d.id, home?.device.revision == d.revision else { return }
      denied = !granted
      if granted {
        #if DEBUG && targetEnvironment(simulator)
          if preview != nil {
            await request(
              "alerts", body: ["enabled": true, "previews": false], success: "Test notifications on"
            )
            return
          }
        #endif
        waitingForToken = true
        startRegistration()
      }
    } catch { warning = "Couldn’t request notification access. Check iPhone Settings." }
  }
  private func startRegistration() {
    guard home != nil else { return }
    registering = true
    registrationTimeout?.cancel()
    registrationTimeout = Task {
      try? await Task.sleep(for: .seconds(20))
      if !Task.isCancelled && registering { registrationFailed() }
    }
    UIApplication.shared.registerForRemoteNotifications()
  }
  func registrationFailed() {
    registrationTimeout?.cancel()
    pendingPreview = nil
    registering = false
    warning = "Apple couldn’t register this phone. Check your connection and try again."
  }
  func received(_ token: String) async {
    guard !askingPermission, registering || home?.device.enabled == true else { return }
    registrationTimeout?.cancel()
    pendingAddress = token
    if !working { await sendAddress() }
  }
  private func sendAddress() async {
    guard !working, let token = pendingAddress else { return }
    pendingAddress = nil
    defer { registering = false }
    guard let d = home?.device, registering || d.enabled else { return }
    let change = pendingPreview
    pendingPreview = nil
    let applyChange = change?.id == d.id && change?.revision == d.revision && d.enabled
    let previews = applyChange ? change?.enabled ?? d.previews : d.previews
    if token == registeredAddress && d.enabled && previews == d.previews { return }
    let success = !d.enabled ? "Notifications on" : applyChange ? "Previews updated" : nil
    if await alerts(token, preview: previews, success: success) {
      registeredAddress = token
      if !previews && d.previews {
        Notifications.removePushPreviews()
      }
    }
  }
  private func alerts(_ token: String, preview: Bool, success: String?) async -> Bool {
    guard let d = home?.device else { return false }
    return await request(
      "alerts",
      body: [
        "enabled": true, "revision": d.revision, "previews": preview,
        "environment": Notifications.environment, "token": token,
      ], success: success)
  }
  func previews(_ enabled: Bool) async {
    #if DEBUG && targetEnvironment(simulator)
      if preview != nil {
        await request(
          "alerts", body: ["enabled": true, "previews": enabled], success: "Previews updated")
        return
      }
    #endif
    guard let d = home?.device, d.enabled, !registering, !working else { return }
    guard let token = registeredAddress else {
      pendingPreview = (d.id, d.revision, enabled)
      startRegistration()
      return
    }
    if await alerts(token, preview: enabled, success: "Previews updated"), !enabled {
      Notifications.removePushPreviews()
    }
  }
  func disable() async {
    guard let d = home?.device, !working else { return }
    registrationTimeout?.cancel()
    registering = false
    pendingAddress = nil
    pendingPreview = nil
    await request(
      "alerts", body: ["revision": d.revision, "enabled": false], success: "Notifications off")
  }
  func test() async {
    await request("test", success: "Test accepted. Check your notifications.")
  }
}
