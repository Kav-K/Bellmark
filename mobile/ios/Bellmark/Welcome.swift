import SwiftUI

struct BellMark: View {
  var body: some View {
    Canvas { context, size in
      let unit = min(size.width, size.height) / 96
      context.scaleBy(x: unit, y: unit)
      context.translateBy(x: 48, y: 48)
      context.rotate(by: .degrees(-12))
      context.translateBy(x: -48, y: -48)
      context.stroke(
        Path(ellipseIn: CGRect(x: 42, y: 18, width: 12, height: 12)), with: .color(Brand.gold),
        lineWidth: 5)
      context.fill(
        Path(ellipseIn: CGRect(x: 39, y: 60, width: 18, height: 18)),
        with: .color(Color(red: 1, green: 0.58, blue: 0.44)))
      var body = Path()
      body.move(to: CGPoint(x: 20, y: 65))
      body.addCurve(
        to: CGPoint(x: 26, y: 48), control1: CGPoint(x: 20, y: 61), control2: CGPoint(x: 26, y: 58))
      body.addLine(to: CGPoint(x: 26, y: 44))
      body.addCurve(
        to: CGPoint(x: 48, y: 22), control1: CGPoint(x: 26, y: 31), control2: CGPoint(x: 35, y: 22))
      body.addCurve(
        to: CGPoint(x: 70, y: 44), control1: CGPoint(x: 61, y: 22), control2: CGPoint(x: 70, y: 31))
      body.addLine(to: CGPoint(x: 70, y: 48))
      body.addCurve(
        to: CGPoint(x: 76, y: 65), control1: CGPoint(x: 70, y: 58), control2: CGPoint(x: 76, y: 61))
      body.addQuadCurve(to: CGPoint(x: 72, y: 68), control: CGPoint(x: 76, y: 68))
      body.addLine(to: CGPoint(x: 24, y: 68))
      body.addQuadCurve(to: CGPoint(x: 20, y: 65), control: CGPoint(x: 20, y: 68))
      context.fill(body, with: .color(Brand.gold))
      var tab = Path()
      tab.addLines([
        CGPoint(x: 39, y: 22), CGPoint(x: 39, y: 50), CGPoint(x: 48, y: 44), CGPoint(x: 57, y: 50),
        CGPoint(x: 57, y: 22),
      ])
      context.fill(tab, with: .color(Brand.vermilion))
    }
    .aspectRatio(1, contentMode: .fit).accessibilityHidden(true)
  }
}

struct Welcome: View {
  let working: Bool
  let message: String?
  let onPhone: () -> Void
  let signIn: () -> Void
  var body: some View {
    ZStack {
      Brand.green.ignoresSafeArea()
      GeometryReader { viewport in
        ScrollView {
          welcomeContent.frame(maxWidth: .infinity, minHeight: viewport.size.height)
        }.scrollBounceBehavior(.basedOnSize)
      }
    }.foregroundStyle(.white)
  }
  private var welcomeContent: some View {
    VStack(alignment: .leading, spacing: 18) {
      HStack(spacing: 4) {
        BellMark().frame(width: 48, height: 48)
        Text("Bellmark").font(.title2.weight(.semibold))
      }
      Spacer(minLength: 36)
      VStack(alignment: .leading, spacing: 10) {
        Text("A little nudge,").foregroundStyle(.white)
        Text("right on time.").foregroundStyle(Brand.gold)
      }
      .font(.system(size: 46, weight: .semibold, design: .serif)).minimumScaleFactor(0.72)
      Text(
        "See what’s due and snooze reminders. Allow notifications to get alerts with notes hidden."
      )
      .font(.title3).foregroundStyle(.white.opacity(0.86)).lineSpacing(3)
      Spacer(minLength: 24)
      if let message { Text(message).font(.callout).foregroundStyle(Brand.gold) }
      Button(action: signIn) {
        HStack {
          if working { ProgressView().tint(Brand.green) }
          Text(working ? "Connecting…" : "Continue with Discord").font(.headline)
          if !working { Image(systemName: "arrow.right") }
        }
        .frame(maxWidth: .infinity, minHeight: 56)
        .contentShape(Rectangle())
        .background(Brand.gold, in: RoundedRectangle(cornerRadius: 16))
        .foregroundStyle(Brand.green)
      }.buttonStyle(.plain).disabled(working)
      Button(action: onPhone) {
        Label("Use on this iPhone", systemImage: "iphone")
          .font(.headline).frame(maxWidth: .infinity, minHeight: 48)
          .overlay(
            RoundedRectangle(cornerRadius: 16).stroke(.white.opacity(0.35)).allowsHitTesting(false)
          )
          .contentShape(Rectangle())
      }.buttonStyle(.plain).disabled(working).accessibilityIdentifier("phone-only")
      Text("Use Discord to sync, or keep reminders only on this iPhone.")
        .font(.footnote).foregroundStyle(.white.opacity(0.8))
      Link("Privacy policy", destination: URL(string: "https://remind.kaveenk.com/privacy")!)
        .font(.footnote.weight(.medium)).foregroundStyle(Brand.gold)
    }
    .frame(maxWidth: 480, alignment: .leading).frame(maxWidth: .infinity)
    .padding(.horizontal, 28).padding(.vertical, 28)

  }
}
