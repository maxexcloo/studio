import SwiftUI

/// How tiles are laid out and what they show.
struct FindArrangementMenu: View {
  @AppStorage("browse.arrangement") private var arrangement = TileArrangement.masonry
  @AppStorage("browse.columns") private var chosen = 0
  @AppStorage("browse.captions") private var captions = true
  @AppStorage("browse.badges") private var badges = true
  @AppStorage("browse.clips") private var clips = true
  @Environment(\.horizontalSizeClass) private var sizeClass

  var body: some View {
    Picker("Layout", selection: $arrangement.animation(.snappy)) {
      ForEach(TileArrangement.allCases) { Label($0.title, systemImage: $0.symbol) }
    }
    .pickerStyle(.inline)
    if arrangement != .feed {
      ControlGroup {
        Button("Larger Tiles", systemImage: "plus.magnifyingglass") { step(-1) }
        Button("Smaller Tiles", systemImage: "minus.magnifyingglass") { step(1) }
      }
    }
    Menu("Show", systemImage: "eye") {
      Toggle("Badges", isOn: $badges)
      Toggle("Captions", isOn: $captions)
      Toggle("Playing Videos", isOn: $clips)
    }
  }

  private func step(_ by: Int) {
    let now = chosen == 0 ? (sizeClass == .compact ? 2 : 4) : chosen
    withAnimation(.snappy) { chosen = Self.clamp(now + by) }
  }

  static func clamp(_ columns: Int) -> Int { min(max(columns, 1), 10) }

  /// The columns chosen, or as many as leave each tile a comfortable size.
  static func columns(_ chosen: Int, width: Double) -> Int { chosen > 0 ? chosen : clamp(max(2, Int(width / 230))) }
}
