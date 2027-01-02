import SwiftUI

struct LinkedDevices: View {
  @EnvironmentObject var store: Store
  @State private var confirm: SettingsConfirmation?
  var body: some View {
    Form {
      if let panel = store.controls {
        Section {
          ForEach(panel.devices) { device in
            let current = device.id == store.home?.device.id
            VStack(alignment: .leading, spacing: 6) {
              Label(
                current ? "This iPhone · \(device.id.suffix(5))" : device.label,
                systemImage: device.platform == "ios" ? "iphone" : "smartphone"
              )
              .font(.headline).foregroundStyle(Brand.ink)
              Text(device.enabled ? "Push on" : "Push off").font(.subheadline)
              Text("Linked \(device.created.formatted(date:.abbreviated,time:.shortened))")
              Text("Last active \(device.seen.formatted(date:.abbreviated,time:.shortened))")
              if !current {
                Button("Disconnect", role: .destructive) {
                  confirm = SettingsConfirmation(
                    title: "Disconnect \(device.label)?",
                    message:
                      "This phone will need to sign in again. A notification already sent may still arrive.",
                    action: "Disconnect", destructive: true
                  ) {
                    Task {
                      await store.panel(
                        "disconnect",
                        ["revision": device.revision, "id": device.id, "confirm": true],
                        success: "Phone disconnected")
                    }
                  }
                }.buttonStyle(.borderless).frame(minHeight: 40).accessibilityIdentifier(
                  "unlink-" + device.id)
              }
            }.font(.footnote).foregroundStyle(Brand.secondary).padding(.vertical, 4)
          }
        } footer: {
          Text(
            "Up to five phones can be linked. Disconnecting one stops new push alerts on it. Texts and calls are separate. To disconnect this phone, sign out."
          )
        }
      }
      Button("Refresh devices") { Task { await store.refresh(register: false) } }
    }.settingsPage("Linked phones", store).alert(item: $confirm) { $0.alert }
  }
}

struct CalendarSharing: View {
  @EnvironmentObject var store: Store
  @Environment(\.scenePhase) private var phase
  @Environment(\.openURL) private var openURL
  @State private var confirm: SettingsConfirmation?
  @State private var titles = false
  @State private var url: URL?
  @State private var copied = false
  @State private var visible = false
  @State private var revision: String?
  var body: some View {
    Form {
      if let panel = store.controls {
        let active = panel.subscription
        Section {
          if let active {
            Label("Subscription active", systemImage: "checkmark.circle.fill").foregroundStyle(
              Brand.leaf)
            Text(active.titles ? "Includes reminder notes" : "Titles are private")
            Text("Issued \(active.created.formatted(date:.abbreviated,time:.shortened))")
              .font(.footnote).foregroundStyle(Brand.secondary)
          } else {
            Label(
              "See your reminders in Apple Calendar or Google Calendar.", systemImage: "calendar")
          }
        } footer: {
          Text("This is a read-only calendar. Refresh times depend on your calendar app.")
        }
        if let url, revision == active?.revision {
          Section {
            Button {
              openCalendar(url)
            } label: {
              Label("Add to Apple Calendar", systemImage: "calendar.badge.plus")
            }
            .accessibilityIdentifier("apple-calendar")
            Button {
              UIPasteboard.general.setItems(
                [["public.utf8-plain": url.absoluteString]],
                options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(120)])
              copied = true
            } label: {
              Label(
                copied ? "Copied for 2 minutes" : "Copy private link",
                systemImage: copied ? "checkmark" : "doc.on.doc")
            }
            .accessibilityIdentifier("copy-calendar")
          } header: {
            Text("Your private link")
          } footer: {
            Text(
              "Copy now. The link disappears when you leave. In Google Calendar on the web choose Other calendars → From URL. Anyone with this link can read the feed."
            )
          }
        }
        Section {
          Toggle("Include reminder notes", isOn: $titles).accessibilityIdentifier("calendar-titles")
          Button(active == nil ? "Create private link" : "Replace private link") { issue(active) }
            .accessibilityIdentifier("create-feed")
        } header: {
          Text(active == nil ? "New subscription" : "New link")
        } footer: {
          Text(
            active == nil
              ? "Events are titled “Reminder” unless you include notes."
              : "Changing titles requires a new link. You’ll need to subscribe again on every calendar."
          )
        }
        if let active {
          Section {
            Button("Revoke link", role: .destructive) {
              confirm = SettingsConfirmation(
                title: "Revoke calendar access?",
                message:
                  "Subscribed calendars will stop receiving updates. They may keep events they’ve already downloaded.",
                action: "Revoke", destructive: true
              ) {
                Task {
                  if await store.panel(
                    "calendar", ["action": "revoke", "revision": active.revision, "confirm": true],
                    success: "Calendar access stopped")
                  {
                    forget()
                  }
                }
              }
            }.accessibilityIdentifier("revoke-feed")
          }
        }
      } else {
        Button("Refresh calendar settings") { Task { await store.refresh(register: false) } }
      }
    }.settingsPage("Calendar subscription", store).alert(item: $confirm) { $0.alert }
      .onAppear {
        visible = true
        titles = store.controls?.subscription?.titles ?? false
      }
      .onDisappear {
        visible = false
        forget()
      }
      .onChange(of: phase) { _, value in if value == .background { forget() } }
      .onChange(of: store.controls?.subscription?.revision) { _, new in
        if revision != new { forget() }
        titles = store.controls?.subscription?.titles ?? false
      }
  }
  private func forget() {
    url = nil
    copied = false
    revision = nil
    confirm = nil
  }
  private func openCalendar(_ url: URL) {
    guard var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return }
    parts.scheme = "webcal"
    if let destination = parts.url {
      openURL(destination) { accepted in
        if !accepted {
          store.warning = "Calendar couldn’t open. Copy the link to subscribe manually."
        }
      }
    }
  }
  private func issue(_ current: ControlPanel.Link?) {
    let include = titles
    let notice =
      include
      ? "Anyone with the link can read your reminder notes and times."
      : "Anyone with the link can see your reminder times."
    confirm = SettingsConfirmation(
      title: current == nil ? "Create a private link?" : "Replace the current link?",
      message: notice + (current == nil ? "" : " The old link will stop working."),
      action: current == nil ? "Create link" : "Replace link", destructive: current != nil
    ) {
      var input: [String: Any] = [
        "action": current == nil ? "create" : "rotate", "titles": include, "confirm": true,
      ]
      if let current { input["revision"] = current.revision }
      Task {
        await store.panel(
          "calendar", input,
          link: { value in
            guard visible && phase == .active else { return }
            revision = store.controls?.subscription?.revision
            url = value
            copied = false
          })
      }
    }
  }
}

struct AccountSettings: View {
  @EnvironmentObject var store: Store
  @State private var confirm = false
  var body: some View {
    Form {
      Section {
        Label("Signed in with Discord", systemImage: "person.crop.circle.badge.checkmark")
        Button("Sign out of this iPhone", role: .destructive) { confirm = true }
      } footer: {
        Text("Signing out stops new push notifications here. Your reminders stay in Bellmark.")
      }
      Section("Support") {
        Link("Contact support", destination: URL(string: "mailto:hello@kaveenk.com")!)
        Link("Privacy policy", destination: Address.privacy)
        Link("Terms of use", destination: Address.terms)
        Link("Verify the live server", destination: Address.site.appending(path: "verify"))
      }
      Section {
        NavigationLink {
          DeleteAccount()
        } label: {
          Label("Delete my account", systemImage: "trash").foregroundStyle(Brand.rust)
        }.accessibilityIdentifier("delete-account")
      }
    }.settingsPage("Account & support", store)
      .alert("Sign out of this iPhone?", isPresented: $confirm) {
        Button("Sign out", role: .destructive) { Task { await store.signOut() } }
        Button("Cancel", role: .cancel) {}
      }
  }
}

private struct DeleteAccount: View {
  @EnvironmentObject var store: Store
  @Environment(\.scenePhase) private var phase
  @State private var confirmed = false
  @State private var prompt = false
  var body: some View {
    Form {
      Section {
        Text(
          "Delete your synced reminders, calendar feed, phone enrollment and preferences. You’ll be signed out on every linked device."
        )
        Text(
          "Reminders saved only on this iPhone are separate. Delivered messages, billing and required consent records may remain."
        )
        Link("Read about data retention", destination: Address.privacy)
      }
      Section {
        Toggle("I understand this cannot be undone", isOn: $confirmed).accessibilityIdentifier(
          "erase-check")
        Button("Delete account", role: .destructive) { prompt = true }
          .disabled(!confirmed).accessibilityIdentifier("erase-button")
      } footer: {
        Text("Confirm once more with the same Discord account to finish.")
      }
    }.settingsPage("Delete account", store)
      .onChange(of: phase) { _, value in
        if value == .background {
          confirmed = false
          prompt = false
        }
      }
      .alert("Permanently delete Bellmark data?", isPresented: $prompt) {
        Button("Continue with Discord", role: .destructive) { Task { await store.eraseAccount() } }
        Button("Cancel", role: .cancel) {}
      } message: {
        Text("After Discord confirms your identity, the account will be deleted immediately.")
      }
  }
}
