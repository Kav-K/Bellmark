import SwiftUI

struct ReminderChannels: View {
  let important: Bool
  let persistent: Int
  let due: Date
  @Binding var phone: PhoneSelection
  @Binding var follow: Bool
  var keepOriginal: Binding<Bool>?
  @EnvironmentObject var store: Store
  private var keeping: Bool { keepOriginal?.wrappedValue == true }
  var body: some View {
    if let home = store.home {
      let panel = home.settings
      let allowed = home.preferences.enabled && panel?.eligible(important) == true
      let enabled = keeping || phone.enabled
      let stale = phone.enabled && !phone.valid(panel, important: important)
      Section {
        if persistent == 0 {
          Toggle("Follow up in Discord", isOn: $follow).accessibilityIdentifier("item-follow")
        }
        if allowed || enabled {
          Toggle(
            isOn: Binding(
              get: { enabled },
              set: { value in
                keepOriginal?.wrappedValue = false
                phone.revision = value ? panel?.phone?.revision : nil
              })
          ) {
            Text("Use phone alerts")
            if let contact = panel?.phone, contact.verified { Text(contact.masked) }
          }.disabled(!allowed && !enabled).accessibilityIdentifier("item-phone")
        }
      } header: {
        Text("Delivery")
      } footer: {
        if phone.enabled && (!allowed || stale) {
          Text("Your delivery settings changed. Turn phone alerts off, then choose again.")
            .foregroundStyle(Brand.rust)
        } else if enabled && allowed, let panel {
          Text(
            panel.deliverySummary(
              important: important, when: due, delay: home.preferences.callDelay)
              + " Limits and calling hours apply.")
        } else if enabled {
          Text("Uses your saved phone choices when available.")
        } else if allowed {
          Text("Turn on to use your saved text and call settings for this reminder.")
        } else if !important && panel?.phone?.calls == true {
          Text("Calls are available for important reminders.")
        } else if panel?.phone == nil {
          Text("Phone options are unavailable. You can still save without them.")
        } else {
          Text("Set up optional texts and calls in Settings.")
        }
        if persistent == 0 && follow {
          Text(
            home.preferences.follow == 0
              ? "Follow-ups are off in Discord settings."
              : "If unacknowledged, follow up after 5 minutes"
                + (home.preferences.follow == 2 ? " and 15 minutes." : "."))
        }
      }
    }
  }
}
struct EditDelivery: View {
  let item: Reminder
  let saved: () -> Void
  @EnvironmentObject var store: Store
  @Environment(\.dismiss) private var dismiss
  @State private var important: Bool
  @State private var follow: Bool
  @State private var phone = PhoneSelection()
  @State private var keep: Bool
  init(item: Reminder, saved: @escaping () -> Void) {
    self.item = item
    self.saved = saved
    _important = State(initialValue: item.important)
    _follow = State(initialValue: item.escalate ?? false)
    _keep = State(initialValue: item.phone == true)
  }
  var body: some View {
    NavigationStack {
      Form {
        Section {
          Text(item.note).font(.headline)
          Toggle("Important", isOn: $important).onChange(of: important) { _, new in
            if keep && !item.important && new {
              keep = false
              phone.revision = nil
            }
          }.accessibilityIdentifier("edit-important")
        } footer: {
          if item.recurring { Text("These choices apply to the entire series.") }
        }
        ReminderChannels(
          important: important, persistent: item.persistent, due: item.due, phone: $phone,
          follow: $follow, keepOriginal: $keep)
      }.settingsPage("Delivery options", store)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button("Cancel") { dismiss() }.disabled(store.working)
          }
          ToolbarItem(placement: .confirmationAction) {
            Button("Save") {
              Task {
                if await store.delivery(
                  item, important: important, escalate: follow, phone: phone, keep: keep)
                {
                  dismiss()
                  saved()
                }
              }
            }.disabled(store.working || !phone.valid(store.controls, important: important))
              .accessibilityIdentifier("save-delivery")
          }
        }
    }
  }
}
