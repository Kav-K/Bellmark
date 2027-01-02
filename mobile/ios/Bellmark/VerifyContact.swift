import SwiftUI

struct VerifyContact: View {
  let phone: PhoneContact
  let limit: Int
  let snapshot: Date
  @EnvironmentObject var store: Store
  @Environment(\.scenePhase) private var phase
  @State private var number = ""
  @State private var digits = ""
  @State private var changing = false
  @State private var call: SettingsConfirmation?
  @FocusState private var focus: Field?
  private enum Field { case phone, code }

  static func normalized(_ value: String) -> String? {
    let allowed = CharacterSet(charactersIn: "+0123456789 .()-")
    guard value.utf8.count <= 24, value.unicodeScalars.allSatisfy(allowed.contains),
      !value.dropFirst().contains("+")
    else { return nil }
    var number = value.filter(\.isNumber)
    if number.count == 11 && number.first == "1" { number.removeFirst() }
    guard number.count == 10,
      !value.hasPrefix("+") || (value.hasPrefix("+1") && value.filter(\.isNumber).count == 11),
      number.range(of: #"^[2-9][0-9]{2}[2-9][0-9]{6}$"#, options: .regularExpression) != nil
    else { return nil }
    return "+1" + number
  }
  var body: some View {
    Section {
      if limit == 0 {
        Text("Phone verification is temporarily paused.")
      } else {
        // Only the countdown needs a clock. Leave both text fields outside
        // it so typing and keyboard focus survive a tick.
        let pending = phone.pending.flatMap { $0 > store.now ? $0 : nil }
        VStack(alignment: .leading, spacing: 14) {
          if let pending, !changing {
            Text("Enter the six digits from your latest call.").foregroundStyle(Brand.ink)
            HStack {
              SecureField("Six-digit code", text: $digits)
                .keyboardType(.numberPad).textContentType(.oneTimeCode)
                .focused($focus, equals: .code).textFieldStyle(.roundedBorder)
                .privacySensitive().accessibilityIdentifier("verify-code")
                .onChange(of: digits) { _, value in
                  digits = String(value.filter { $0.isASCII && $0.isNumber }.prefix(6))
                }
              if focus == .code { finishTyping }
            }
            Button("Verify number") { verify() }.buttonStyle(BellButton()).disabled(
              digits.count != 6
            )
            .accessibilityIdentifier("verify-confirm")
            countdown(pending)
          } else {
            Text("Verify your US or Canadian number by call. Nothing is turned on automatically.")
            HStack {
              TextField("Phone number", text: $number).textContentType(.telephoneNumber)
                .keyboardType(.phonePad).textFieldStyle(.roundedBorder).privacySensitive()
                .focused($focus, equals: .phone).accessibilityIdentifier("verify-number")
              if focus == .phone { finishTyping }
            }
            Button("Request a call") { request() }.buttonStyle(BellButton())
              .disabled(Self.normalized(number) == nil).accessibilityIdentifier(
                "verify-start")
            if pending != nil {
              Button("Use the current code") {
                changing = false
                number = ""
                focus = .code
              }.buttonStyle(.borderless)
            }
          }
        }.padding(.vertical, 5)
      }
    } header: {
      Text("Phone verification")
    } footer: {
      Text(
        "Up to \(limit) verification calls per 24 hours. Each code lasts five minutes. Use a Discord account at least seven days old."
      )
    }
    .alert(item: $call) { $0.alert }
    .onChange(of: phase) { _, value in if value == .background { clear() } }
    .onChange(of: phone.revision) { _, _ in
      clear()
      changing = false
    }
    .onDisappear { clear() }
  }
  private func countdown(_ deadline: Date) -> some View {
    TimelineView(.periodic(from: .now, by: 1)) { _ in
      let remaining = max(
        0, Int(ceil(deadline.timeIntervalSince(store.now))))
      let wait = max(
        0,
        Int(
          ceil(
            snapshot.addingTimeInterval(Double(phone.retryMs) / 1000).timeIntervalSince(
              store.now))))
      VStack(alignment: .leading, spacing: 12) {
        Text("Expires in \(remaining / 60):\(String(format:"%02d", remaining%60))")
          .monospacedDigit().font(.footnote).foregroundStyle(Brand.secondary)
        Button(wait > 0 ? "Try again in \(wait)s" : "Request another call or change number") {
          digits = ""
          changing = true
          focus = .phone
        }.buttonStyle(.borderless).disabled(wait > 0).accessibilityIdentifier("another-code")
      }.onChange(of: remaining) { _, count in
        if count == 0 {
          clear()
          changing = true
        }
      }
    }
  }
  private var finishTyping: some View {
    Button {
      focus = nil
    } label: {
      Image(systemName: "keyboard.chevron.compact.down").frame(width: 44, height: 44)
    }
    .buttonStyle(.borderless).accessibilityLabel("Done typing")
    .accessibilityIdentifier("finish-phone-typing")
  }
  private func clear() {
    number = ""
    digits = ""
    call = nil
    focus = nil
  }
  private func request() {
    guard let value = Self.normalized(number),
      phone.retryMs <= 0 || snapshot.addingTimeInterval(Double(phone.retryMs) / 1000) <= store.now
    else { return }
    let revision = phone.revision
    focus = nil
    call = SettingsConfirmation(
      title: "Call ••• ••• \(value.suffix(4))?",
      message:
        "I own this number and request one automated Bellmark call now to read me a code. A new call replaces the previous code.",
      action: "Call me now"
    ) {
      number = ""
      Task {
        if await store.panel(
          "code", ["revision": revision, "number": value, "confirm": true, "channel": "voice"],
          success: "Verification call requested")
        {
          changing = false
        }
      }
    }
  }
  private func verify() {
    guard let deadline = phone.pending, deadline > store.now, digits.count == 6 else {
      clear()
      return
    }
    let value = digits
    let revision = phone.revision
    digits = ""
    focus = nil
    Task {
      await store.panel("verify", ["revision": revision, "code": value], success: "Phone verified")
    }
  }
}
