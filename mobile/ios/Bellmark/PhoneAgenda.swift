import SwiftUI

/// One-time reminders that never leave the phone, including when Discord is linked.
struct PhoneAgenda: View {
  @Environment(\.scenePhase) private var phase
  @StateObject private var list = PhoneList()
  private struct Draft: Identifiable {
    let id = UUID()
    let item: PhoneNote?
  }
  @State private var editor: Draft?
  @State private var removing: PhoneNote?
  @State private var visibleTime = Date()
  private func settings() {
    if let url = URL(string: UIApplication.openNotificationSettingsURLString) {
      UIApplication.shared.open(url)
    }
  }
  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 16) {
        if list.notes.isEmpty && list.ready {
          BellMark().frame(width: 56, height: 56).background(
            Brand.green, in: RoundedRectangle(cornerRadius: 17))
          Text("What’s on your mind?").font(.system(.title, design: .serif, weight: .semibold))
        }
        Text(
          "One-time reminders just for this iPhone. They stay separate from Discord and disappear seven days after they’re due."
        )
        .font(.subheadline).foregroundStyle(Brand.secondary)
        if let warning = list.warning {
          VStack(alignment: .leading, spacing: 8) {
            Text(warning)
            Button("Try again") {
              list.warning = nil
              Task { await list.load() }
            }
          }.card(Brand.blush)
        }
        if list.ready && !list.allowed && (list.blocked || !list.notes.isEmpty) {
          VStack(alignment: .leading, spacing: 5) {
            Label("Alerts are off", systemImage: "bell.slash").font(.headline)
            Text(
              "Your reminders are saved here. Turn on notifications to get an alert when they’re due."
            ).font(.subheadline)
            Button(list.blocked ? "Open iPhone settings" : "Allow notifications") {
              if list.blocked { settings() } else { Task { await list.load(ask: true) } }
            }.buttonStyle(BellButton(primary: false))
          }.card(Brand.mint)
        }
        if !list.ready && list.busy { ProgressView() }
        // Keep one row per reminder as it crosses its deadline. The
        // actions change in place, even while the user is scrolling.
        let firstUpcoming = list.notes.first { $0.due > visibleTime }?.id
        ForEach(list.notes) { item in
          let due = item.due <= visibleTime
          if item.id == list.notes.first?.id || item.id == firstUpcoming {
            Text(due ? "Due now" : "Upcoming").font(.headline).accessibilityAddTraits(.isHeader)
          }
          row(item, due: due)
        }
        if list.notes.count >= PhonePlan.limit {
          Text("This iPhone list is full. Remove a reminder to make room.").foregroundStyle(
            Brand.rust)
        }
      }.foregroundStyle(Brand.ink).frame(maxWidth: .infinity, alignment: .leading).padding(20)
    }
    .background(Brand.paper).refreshable { await list.load() }
    .navigationTitle("On this iPhone").navigationBarTitleDisplayMode(.inline)
    .safeAreaInset(edge: .bottom) {
      VStack(spacing: 8) {
        if let item = list.undo {
          HStack {
            Text("Reminder removed").font(.subheadline)
            Spacer()
            Button("Undo") { Task { await list.replace(item, restoring: true) } }.font(.headline)
          }.card(Brand.mint)
        }
        Button {
          editor = Draft(item: nil)
        } label: {
          Label("New reminder", systemImage: "plus").frame(maxWidth: .infinity, minHeight: 53)
        }.buttonStyle(BellButton()).disabled(
          !list.ready || list.busy || list.notes.count >= PhonePlan.limit
        )
        .accessibilityIdentifier("phone-new")
      }.padding(.horizontal, 20).padding(.vertical, 12).background(Brand.paper)
    }
    .alert(
      "Remove this reminder?",
      isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }),
      presenting: removing
    ) {
      item in
      Button("Remove", role: .destructive) { Task { await list.replace(nil, removing: item) } }
      Button("Keep", role: .cancel) {}
    }
    .sheet(item: $editor) { draft in
      PhoneEditor(list: list, item: draft.item).id(draft.id)
    }
    .task(id: phase) {
      if phase == .active {
        visibleTime = Date()
        await list.load()
      }
    }
    .onChange(of: list.notes) { _, _ in visibleTime = Date() }
    .onReceive(
      NotificationCenter.default.publisher(for: UIApplication.significantTimeChangeNotification)
    ) { _ in
      visibleTime = Date()
    }
    // Wake at the next deadline and cancel the wait when an edit, a
    // clock change or a background transition invalidates the schedule.
    .task(id: phase == .active ? visibleTime : nil) {
      guard phase == .active, let deadline = PhonePlan.nextDue(list.notes, after: visibleTime)
      else { return }
      while deadline.timeIntervalSinceNow > 0 {
        let seconds = min(86_400, max(0, deadline.timeIntervalSinceNow))
        do { try await Task.sleep(for: .seconds(seconds)) } catch { return }
      }
      if !Task.isCancelled { visibleTime = Date() }
    }
  }

  private func row(_ item: PhoneNote, due: Bool) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      Button {
        editor = Draft(item: item)
      } label: {
        VStack(alignment: .leading, spacing: 6) {
          HStack {
            Text(item.due.formatted(date: .abbreviated, time: .shortened)).font(
              .subheadline.weight(.medium)
            )
            .foregroundStyle(due ? Brand.rust : Brand.leaf)
            Spacer()
            Image(systemName: "pencil").font(.footnote).foregroundStyle(Brand.secondary)
          }
          Text(item.note).font(.headline.weight(.medium)).multilineTextAlignment(.leading)
        }.frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
          .contentShape(Rectangle())
      }.buttonStyle(.plain).accessibilityHint("Edit this reminder")
        .accessibilityIdentifier("phone-edit")
      if due {
        ReminderActions { actions(item) }
      } else {
        Button(role: .destructive) {
          removing = item
        } label: {
          Text("Remove").font(.subheadline).foregroundStyle(Brand.rust)
            .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
        }
      }
    }.card(due ? Brand.blush : Brand.shade).disabled(list.busy)
  }
  @ViewBuilder private func actions(_ item: PhoneNote) -> some View {
    Button("Done") { Task { await list.replace(nil, removing: item) } }.buttonStyle(BellButton())
    Button("Snooze 10 min") {
      var later = item
      later.due = Date().addingTimeInterval(600)
      Task { await list.replace(later, removing: item) }
    }.buttonStyle(BellButton(primary: false))
  }
}

private struct PhoneEditor: View {
  @ObservedObject var list: PhoneList
  let item: PhoneNote?
  @Environment(\.dismiss) private var dismiss
  @State private var note: String
  @State private var due: Date
  @FocusState private var typing: Bool
  @State private var saving = false
  @State private var newID = UUID()
  @Environment(\.dynamicTypeSize) private var textSize

  init(list: PhoneList, item: PhoneNote?) {
    self.list = list
    self.item = item
    _note = State(initialValue: item?.note ?? "")
    let next = Date().addingTimeInterval(1800)
    _due = State(
      initialValue: item.flatMap { $0.due.timeIntervalSinceNow > 15 ? $0.due : nil } ?? next)
  }
  private var valid: Bool {
    !saving && list.ready && !list.busy
      && !note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
      && note.unicodeScalars.count <= 240 && due.timeIntervalSinceNow > 1
  }

  private func save() {
    guard valid else { return }
    saving = true
    typing = false
    let row = PhoneNote(
      id: item?.id ?? newID, note: note.trimmingCharacters(in: .whitespacesAndNewlines), due: due)
    Task {
      if await list.replace(row, removing: item) { dismiss() } else { saving = false }
    }
  }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          TextField("What should I remind you about?", text: $note, axis: .vertical).lineLimit(
            2...7
          )
          .focused($typing).accessibilityIdentifier("phone-note")
          .contentShape(Rectangle())
          .simultaneousGesture(TapGesture().onEnded { typing = true })
          .onAppear { if item == nil { typing = true } }
          DatePicker(
            "When", selection: $due, in: Date().addingTimeInterval(5)...,
            displayedComponents: [.date, .hourAndMinute])
          let choices =
            textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
          choices {
            ForEach([1, 10, 60], id: \.self) { minutes in
              Button(minutes == 60 ? "In 1 hour" : "In \(minutes) min") {
                typing = false
                let t = Date().addingTimeInterval(Double(minutes * 60))
                due = Date(timeIntervalSince1970: ceil(t.timeIntervalSince1970))
              }.buttonStyle(.bordered).controlSize(.regular).frame(maxWidth: .infinity)
            }
          }
        } footer: {
          if note.unicodeScalars.count > 200 {
            Text("\(note.unicodeScalars.count) of 240").foregroundStyle(Brand.rust)
          }
          Text("iOS handles this alert on your phone. The notification hides your note.")
        }
        Section {
          Button(action: save) {
            HStack {
              Spacer()
              if saving { ProgressView() }
              Text(item == nil ? "Schedule reminder" : "Save changes").font(.headline)
              Spacer()
            }
          }.accessibilityIdentifier("phone-save")
            .disabled(!valid)
        }
        if let warning = list.warning { Text(warning).foregroundStyle(Brand.rust) }
      }
      .scrollDismissesKeyboard(.immediately)
      .navigationTitle(item == nil ? "New reminder" : "Edit reminder")
      .navigationBarTitleDisplayMode(.inline)
      .scrollContentBackground(.hidden).background(Brand.paper)
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel") { dismiss() }.disabled(saving || list.busy)
        }
        ToolbarItem(placement: .confirmationAction) {
          Button("Save", action: save)
            .disabled(!valid)
            .accessibilityLabel(item == nil ? "Schedule reminder" : "Save changes")
            .accessibilityIdentifier("phone-confirm")
        }
      }
      .disabled(saving)
    }.interactiveDismissDisabled(saving || list.busy || (note != (item?.note ?? "")))
  }
}
