import SwiftUI

struct Composer: View {
  @EnvironmentObject private var store: Store
  @Environment(\.dismiss) private var dismiss
  @State private var note = ""
  @State private var due = Date().addingTimeInterval(3600)
  @State private var rule = "once"
  @State private var important = false
  @State private var interval = 0
  @State private var once: String?
  @FocusState private var typing: Bool
  private var trimmed: String { note.trimmingCharacters(in: .whitespacesAndNewlines) }
  private var valid: Bool {
    !trimmed.isEmpty && trimmed.unicodeScalars.count <= 240
      && due > store.now.addingTimeInterval(15) && once != nil
  }
  var body: some View {
    NavigationStack {
      if let pref = store.home?.preferences {
        Form {
          Section {
            TextField("What should I remind you about?", text: $note, axis: .vertical).lineLimit(
              3...7
            )
            .focused($typing).accessibilityIdentifier("new-note")
            .contentShape(Rectangle())
            .simultaneousGesture(TapGesture().onEnded { typing = true })
          } footer: {
            if note.count > 200 {
              Text("\(note.unicodeScalars.count) of 240").foregroundStyle(
                note.unicodeScalars.count > 240 ? Brand.rust : Brand.secondary)
            }
          }
          Section {
            DatePicker(
              "When", selection: $due, in: store.now.addingTimeInterval(16)...,
              displayedComponents: [.date, .hourAndMinute])
            Picker("Repeat", selection: $rule) {
              ForEach(Choices.rules.indices, id: \.self) { i in
                Text(Choices.labels[i]).tag(Choices.rules[i])
              }
            }
            Toggle("Important", isOn: $important)
            Picker("Keep nudging", selection: $interval) {
              ForEach(Choices.intervals, id: \.self) { i in Text(Choices.cadence(i)).tag(i) }
            }
          } header: {
            Text("Schedule")
          } footer: {
            Text(
              "Times in " + pref.timeZone.identifier.replacingOccurrences(of: "_", with: " ") + ".")
            if interval > 0 && pref.follow == 0 {
              Text("Turn on follow-ups in Settings for nudges.").foregroundStyle(Brand.rust)
            }
          }
          Section {
            Button {
              save()
            } label: {
              HStack {
                Spacer()
                if store.working { ProgressView() }
                Text("Schedule reminder").font(.headline)
                Spacer()
              }
            }
            .disabled(!valid || store.working).accessibilityIdentifier("schedule")
          } footer: {
            Text(
              pref.enabled
                ? "Uses Discord and linked phones with push on. For SMS, calls or custom schedules, use Discord or the website."
                : "Delivery is paused. Resume it in Settings to receive alerts.")
          }
        }
        .environment(\.timeZone, pref.timeZone)
        .scrollContentBackground(.hidden).background(Brand.paper)
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle("New reminder").navigationBarTitleDisplayMode(.inline)
        .toolbar {
          ToolbarItem(placement: .cancellationAction) {
            Button("Cancel") { dismiss() }.disabled(store.working)
          }
        }
        .safeAreaInset(edge: .bottom) { if store.warning != nil { StatusBar() } }
        .onAppear {
          if once == nil {
            typing = true
            once = try? SecureValue.random(16)
            due = store.now.addingTimeInterval(3600)
            if once == nil { store.warning = "Couldn’t start securely. Reopen this form." }
          }
        }
      }
    }.interactiveDismissDisabled(store.working || !note.isEmpty)
  }
  private func save() {
    guard valid, let once else { return }
    typing = false
    Task {
      if await store.create(
        note: trimmed, due: due, rule: rule, persistent: interval, important: important, once: once)
      {
        dismiss()
      }
    }
  }
}
