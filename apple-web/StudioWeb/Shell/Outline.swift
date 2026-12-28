import SwiftUI

/// The shape of a page before anything of it can be drawn: tiles for pictures, rows for a list.
struct Outline: View {
  @Environment(\.accessibilityReduceMotion) private var calm
  let place: String
  @State private var dim = false

  var body: some View {
    Canvas { context, size in
      if ["chat", "iterate"].contains(place) { rows(&context, size) } else { tiles(&context, size) }
    }
    .opacity(dim ? 0.5 : 1)
    .animation(calm ? nil : .easeInOut(duration: 0.9).repeatForever(), value: dim)
    .onAppear { dim = true }
    .accessibilityLabel("Loading")
  }

  /// Beneath where the page's own row of buttons goes.
  private let top = 46.0

  private func tiles(_ context: inout GraphicsContext, _ size: CGSize) {
    let count = max(2, Int(size.width / 210)), gap = 4.0
    let width = (size.width - gap * Double(count + 1)) / Double(count)
    for column in 0..<count {
      var y = top, row = 0
      while y < size.height {
        let height = width * [0.75, 1.33, 1, 0.75, 0.66][(row * 2 + column * 3) % 5]
        fill(CGRect(x: gap + Double(column) * (width + gap), y: y, width: width, height: height), 6, &context)
        y += height + gap
        row += 1
      }
    }
  }

  private func rows(_ context: inout GraphicsContext, _ size: CGSize) {
    let width = min(size.width, 420) - 32
    for row in 0..<Int(max(0, size.height - top) / 60) {
      let y = top + Double(row) * 60
      fill(CGRect(x: 16, y: y + 8, width: width * [0.7, 0.5, 0.62][row % 3], height: 14), 4, &context)
      fill(CGRect(x: 16, y: y + 30, width: width * [0.35, 0.45, 0.3][row % 3], height: 10), 4, &context)
    }
  }

  private func fill(_ rect: CGRect, _ radius: Double, _ context: inout GraphicsContext) {
    context.fill(Path(roundedRect: rect, cornerRadius: radius), with: .color(.gray.opacity(0.16)))
  }
}
