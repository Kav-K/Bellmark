import SwiftUI

struct AgendaScreen: View {
  @EnvironmentObject var store: Store
  @Binding var route: BellmarkSheet?
  @State private var all = false
  @State private var opening = 0
  @Environment(\.scenePhase) var phase
  @Environment(\.dynamicTypeSize) private var typeSize
  var body: some View {
    if let home = store.home {
      // Both primary actions stay outside the scroll gesture and clock redraw.
      VStack(spacing: 0) {
        header
        TimelineView(.periodic(from: .now, by: 15)) { timeline in
          let agenda = Agenda(home.preferences, store.now)
          let groups = agenda.groups(home.items, all: all)
          ScrollView {
            VStack(alignment: .leading, spacing: 20) {
              VStack(alignment: .leading, spacing: 6) {
                Text(agenda.label(agenda.now)).font(.subheadline).foregroundStyle(Brand.secondary)
                Text(all ? "All reminders" : "Today")
                  .font(.system(.largeTitle, design: .serif, weight: .semibold))
                  .accessibilityAddTraits(.isHeader)
              }
              HStack(spacing: 10) {
                ForEach([false, true], id: \.self) { mode in
                  Button {
                    withAnimation(.easeInOut(duration: 0.14)) { all = mode }
                  } label: {
                    Text(mode ? "All \(home.items.count)" : "Today").font(
                      .subheadline.weight(.semibold)
                    )
                    .padding(.horizontal, 19).frame(minHeight: 44)
                    .foregroundStyle(all == mode ? Color.white : Brand.secondary)
                    .background(all == mode ? Brand.green : Brand.mint, in: Capsule())
                  }.accessibilityAddTraits(all == mode ? .isSelected : [])
                }
              }
              if home.preferences.zone == nil {
                suggestion(
                  "Set your time zone", "Choose which clock your reminders follow.", "globe",
                  action: { route = .settings })
              } else if !home.preferences.enabled {
                suggestion(
                  "Delivery is paused", "Resume in Settings to receive reminders.", "pause.circle",
                  action: { route = .settings })
              } else if !home.device.enabled && home.device.available {
                suggestion(
                  "Get a heads-up", "Enable private alerts on this iPhone.", "bell",
                  action: { route = .settings })
              }
              if groups.isEmpty {
                VStack(alignment: .leading, spacing: 12) {
                  Image(systemName: "checkmark.sun").font(.title).foregroundStyle(Brand.leaf)
                  Text(all ? "A fresh start" : "You’re all caught up")
                    .font(.system(.title2, design: .serif, weight: .medium))
                  if let next = home.items.first {
                    Button {
                      route = .detail(next)
                    } label: {
                      VStack(alignment: .leading, spacing: 5) {
                        Text("Next · " + agenda.label(next.due, clock: true)).font(.footnote)
                        Text(next.note).multilineTextAlignment(.leading)
                      }
                    }
                  } else {
                    Text("Add your first reminder here or use /remind in Discord.").font(.callout)
                      .foregroundStyle(Brand.secondary)
                  }
                }.card()
              }
              ForEach(groups, id: \.key) { group in
                VStack(alignment: .leading, spacing: 10) {
                  HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(group.key).font(.headline).accessibilityAddTraits(.isHeader)
                    Text("\(group.rows.count)").font(.subheadline).foregroundStyle(Brand.secondary)
                  }.padding(.top, 2)
                  ForEach(group.rows) { item in
                    ReminderCard(item: item, agenda: agenda) { route = .detail(item) }
                  }
                }
              }
              if let zone = home.preferences.zone {
                Text("Times in " + zone.replacingOccurrences(of: "_", with: " ")).font(.caption)
                  .foregroundStyle(Brand.secondary)
              }
            }.foregroundStyle(Brand.ink).padding(.horizontal, 20).padding(.vertical, 10)
          }
          .id(opening)
          .refreshable { await store.refresh() }
        }
        VStack(spacing: 0) {
          StatusBar()
          Button {
            if home.preferences.zone == nil { route = .settings } else { route = .compose }
          } label: {
            Label(
              home.preferences.zone == nil ? "Set time zone" : "New reminder",
              systemImage: home.preferences.zone == nil ? "globe" : "plus"
            )
            .frame(maxWidth: .infinity, minHeight: 54)
          }.buttonStyle(BellButton()).accessibilityIdentifier("new")
            .padding(.horizontal, 20).padding(.vertical, 10)
        }.background(Brand.paper)
      }
      .onReceive(NotificationCenter.default.publisher(for: .bellmarkOpenToday)) { _ in
        // Leave an unfinished draft open. Its destination underneath is Today.
        if case .detail = route { route = nil }
        if case .settings = route { route = nil }
        all = false
        opening += 1
        Task { await store.refresh(register: false) }
      }
      .task(id: phase) {
        guard phase == .active else { return }
        while !Task.isCancelled {
          try? await Task.sleep(for: .seconds(60))
          guard !Task.isCancelled else { return }
          if route == nil && !store.working && store.warning == nil {
            await store.refresh(register: false)
          }
        }
      }
    }
  }
  private var header: some View {
    HStack(spacing: 9) {
      BellMark().frame(width: 34, height: 34)
        .background(Brand.green, in: RoundedRectangle(cornerRadius: 11))
        .accessibilityHidden(true)
      Text("Bellmark").font(.headline).foregroundStyle(Brand.ink)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge).lineLimit(1)
      Spacer(minLength: 4)
      if store.working { ProgressView().controlSize(.small) }
      Button {
        route = .settings
      } label: {
        HStack(spacing: 7) {
          Image(systemName: "slider.horizontal.3")
            .font(.body.weight(.medium)).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
          if typeSize <= .xLarge { Text("Settings").font(.subheadline.weight(.semibold)) }
        }
        .padding(.horizontal, typeSize <= .xLarge ? 14 : 0)
        .frame(minWidth: 44, minHeight: 44)
        .foregroundStyle(Brand.leaf)
        .background(Brand.shade, in: Capsule())
        .overlay(Capsule().stroke(Brand.line, lineWidth: 0.8).allowsHitTesting(false))
        .contentShape(Rectangle())
      }.buttonStyle(.plain).accessibilityLabel("Settings").accessibilityIdentifier("settings")
    }.padding(.horizontal, 20).padding(.vertical, 10)
  }

  func suggestion(_ title: String, _ subtitle: String, _ icon: String, action: @escaping () -> Void)
    -> some View
  {
    Button(action: action) {
      HStack(spacing: 12) {
        Image(systemName: icon)
        VStack(alignment: .leading, spacing: 3) {
          Text(title).font(.subheadline.weight(.semibold))
          Text(subtitle).font(.footnote).foregroundStyle(Brand.secondary)
        }.frame(maxWidth: .infinity, alignment: .leading)
        Image(systemName: "chevron.right").font(.footnote)
      }.multilineTextAlignment(.leading).card(Brand.mint)
    }
  }
}

struct ReminderCard: View {
  let item: Reminder
  let agenda: Agenda
  let open: () -> Void
  @EnvironmentObject private var store: Store
  var body: some View {
    let due = item.due <= agenda.now
    VStack(alignment: .leading, spacing: 10) {
      Button(action: open) {
        HStack(alignment: .center, spacing: 10) {
          VStack(alignment: .leading, spacing: 7) {
            HStack(spacing: 6) {
              if item.important {
                Image(systemName: "flag.fill").accessibilityLabel("Important").foregroundStyle(
                  Brand.rust)
              }
              Text(agenda.label(item.due, day: due && !agenda.today(item.due), clock: true))
                .monospacedDigit()
            }.font(.subheadline.weight(.medium)).foregroundStyle(due ? Brand.rust : Brand.leaf)
            Text(item.note).font(.body.weight(.medium)).lineLimit(3).multilineTextAlignment(
              .leading
            ).fixedSize(horizontal: false, vertical: true)
            if !item.metadata.isEmpty {
              Text(item.metadata).font(.footnote).foregroundStyle(Brand.secondary)
                .multilineTextAlignment(.leading)
            }
          }.frame(maxWidth: .infinity, alignment: .leading)
          Image(systemName: "chevron.right").font(.footnote).foregroundStyle(Brand.secondary)
        }.contentShape(Rectangle())
      }.buttonStyle(.plain).accessibilityIdentifier("reminder-" + item.id)
      if due {
        ReminderActions { actions }.disabled(store.working)
      }
    }.card(due ? Brand.blush : Brand.shade)
  }
  @ViewBuilder private var actions: some View {
    Button {
      Task { await store.update(item, "done") }
    } label: {
      Label("Done", systemImage: "checkmark").fixedSize()
    }.buttonStyle(BellButton()).accessibilityIdentifier("done-" + item.id)
    Button {
      Task { await store.update(item, "snooze", minutes: 10) }
    } label: {
      Label("10 min", systemImage: "clock.arrow.circlepath").fixedSize()
    }.buttonStyle(BellButton(primary: false)).accessibilityLabel("Snooze 10 minutes")
  }
}

struct Details: View {
  let item: Reminder
  @EnvironmentObject var store: Store
  @Environment(\.dismiss) var dismiss
  @State private var cancel = false
  @State private var editDelivery = false
  private func act(_ action: String, _ minutes: Int? = nil) {
    Task { if await store.update(item, action, minutes: minutes) { dismiss() } }
  }
  var body: some View {
    if let home = store.home {
      let agenda = Agenda(home.preferences, store.now)
      let current = home.items.first(where: { $0.id == item.id })?.version == item.version
      ScrollView {
        VStack(alignment: .leading, spacing: 17) {
          HStack {
            Text(item.important ? "Important" : "Reminder").font(.subheadline.weight(.medium))
              .foregroundStyle(item.important ? Brand.rust : Brand.secondary)
            Spacer()
            Button {
              dismiss()
            } label: {
              Image(systemName: "xmark.circle.fill").font(.title2).frame(width: 42, height: 42)
            }.accessibilityLabel("Close")
          }
          Text(item.note).font(.system(.title2, design: .serif, weight: .medium)).textSelection(
            .enabled)
          Text(agenda.label(item.due, clock: true, zone: true))
          if !item.metadata.isEmpty {
            Label(item.metadata, systemImage: "repeat").font(.subheadline)
          }
          if let next = item.next {
            Text("Next · " + agenda.label(next, clock: true, zone: true)).font(.footnote)
              .foregroundStyle(Brand.secondary)
          }
          if current {
            if item.due <= agenda.now {
              Button {
                act("done")
              } label: {
                Label("Done", systemImage: "checkmark").frame(maxWidth: .infinity)
              }.buttonStyle(BellButton())
              Menu {
                ForEach([10, 30, 60], id: \.self) { n in
                  Button("Snooze \(n) minutes") { act("snooze", n) }
                }
              } label: {
                Label("Snooze", systemImage: "clock").frame(maxWidth: .infinity)
              }.buttonStyle(BellButton(primary: false))
            } else if item.recurring {
              Button("Skip this occurrence") { act("skip") }.buttonStyle(BellButton(primary: false))
            }
            if item.due > agenda.now {
              if item.phone == true {
                Label("Phone alerts selected", systemImage: "phone")
                  .font(.subheadline).accessibilityIdentifier("phone-selected")
              }
              Button {
                editDelivery = true
              } label: {
                Label("Delivery options", systemImage: "bell.badge").frame(maxWidth: .infinity)
              }.buttonStyle(BellButton(primary: false)).accessibilityIdentifier("edit-delivery")
            }
            Button(item.recurring ? "Cancel series" : "Cancel reminder", role: .destructive) {
              cancel = true
            }
            .frame(minHeight: 44)
            .foregroundStyle(Brand.rust)
            .alert(
              item.recurring ? "Cancel the entire series?" : "Cancel this reminder?",
              isPresented: $cancel
            ) {
              Button(
                item.recurring ? "Cancel entire series" : "Remove reminder", role: .destructive
              ) { act("cancel") }
              Button("Keep reminder", role: .cancel) {}
            }
          } else {
            Text("This reminder changed. Close to see the latest version.")
          }
        }.disabled(store.working).padding(24)
      }.foregroundStyle(Brand.ink).background(Brand.paper)
        .safeAreaInset(edge: .bottom) { if store.warning != nil { StatusBar() } }
        .sheet(isPresented: $editDelivery) {
          EditDelivery(item: item) { dismiss() }.privacySensitive()
        }
    }
  }
}
