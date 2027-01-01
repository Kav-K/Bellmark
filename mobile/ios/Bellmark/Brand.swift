import SwiftUI

enum Brand {
  private static func palette(_ light: UInt32, _ dark: UInt32) -> Color {
    Color(
      uiColor: UIColor { style in
        let rgb = style.userInterfaceStyle == .dark ? dark : light
        return UIColor(
          red: CGFloat((rgb >> 16) & 255) / 255, green: CGFloat((rgb >> 8) & 255) / 255,
          blue: CGFloat(rgb & 255) / 255, alpha: 1)
      })
  }
  static let green = Color(red: 18 / 255, green: 62 / 255, blue: 55 / 255)
  static let gold = Color(red: 1, green: 212 / 255, blue: 110 / 255)
  static let vermilion = Color(red: 252 / 255, green: 101 / 255, blue: 66 / 255)
  static let ink = palette(0x153D35, 0xEBF4E5)
  static let paper = palette(0xFAF9F3, 0x101E1B)
  static let shade = palette(0xFFFEFA, 0x1A2C27)
  static let line = palette(0xD8DED3, 0x354E46)
  static let secondary = palette(0x52625D, 0xB4C5BC)
  static let mint = palette(0xE2EFDC, 0x243F34)
  static let leaf = palette(0x185B4E, 0x9ADCB4)
  static let rust = palette(0xA13D23, 0xFFAB8F)
  static let blush = palette(0xFCE7DD, 0x442A23)
}

struct BellButton: ButtonStyle {
  @Environment(\.isEnabled) private var enabled
  var primary = true
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.font(.body.weight(.semibold))
      .foregroundStyle(primary ? Color.white : Brand.ink)
      .padding(.horizontal, 16).frame(minHeight: 48)
      .contentShape(Rectangle())
      .background(primary ? Brand.green : Brand.mint, in: RoundedRectangle(cornerRadius: 16))
      .opacity(enabled ? (configuration.isPressed ? 0.72 : 1) : 0.5)
  }
}
// Keep one set of buttons and accessibility targets when a reminder
// becomes due or the user changes their preferred text size.
struct ReminderActions<Content: View>: View {
  @Environment(\.dynamicTypeSize) private var textSize
  @ViewBuilder let content: () -> Content

  var body: some View {
    let layout =
      textSize > .xLarge
      ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
      : AnyLayout(HStackLayout(spacing: 8))
    layout { content() }
  }
}

extension View {
  func card(_ background: Color = Brand.shade) -> some View {
    self.frame(maxWidth: .infinity, alignment: .leading).padding(16)
      .background(background, in: RoundedRectangle(cornerRadius: 20))
      .overlay(
        RoundedRectangle(cornerRadius: 20).stroke(Brand.line, lineWidth: 0.7).allowsHitTesting(
          false))
  }
}
