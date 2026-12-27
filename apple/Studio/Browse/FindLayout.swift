import Foundation
import SwiftUI

/// How a listing's tiles are laid out and what they show, kept on this device.
enum FindArrangement: String, CaseIterable, Identifiable {
  case masonry, grid, feed

  var id: Self { self }
  var title: String {
    switch self {
    case .masonry: "Default"
    case .grid: "Grid"
    case .feed: "Feed"
    }
  }
  var symbol: String {
    switch self {
    case .masonry: "rectangle.3.group"
    case .grid: "square.grid.3x3"
    case .feed: "rectangle.grid.1x2"
    }
  }
}

/// Where every tile of a listing goes, worked out ahead so only those near the screen are made.
/// Each joins the shortest column and then stays in it, so nothing on screen changes sides.
final class FindFrames {
  struct Shape: Equatable {
    var width = 0.0
    var columns = 1
    var gap = 0.0
    var arrangement = FindArrangement.masonry
    /// What a feed's card adds under its picture, and what stands in for one on a post of words.
    var footer = 0.0
    var words = 0.0

    var side: Double { max(1, ((width - gap * Double(columns - 1)) / Double(columns)).rounded(.down)) }
  }

  private(set) var frames: [CGRect] = []
  private(set) var height = 0.0
  private var shape = Shape()
  private var version = -1
  private var ids: [Find.ID] = []
  private var ends: [Double] = []
  private var column: [Find.ID: Int] = [:]
  /// The tiles crossing each stretch of the listing, so finding those on screen never walks them all.
  private var bands: [[Int]] = []
  private static let band = 800.0

  func update(_ items: [Find], version: Int, shape: Shape, ratio: (Find) -> Double) {
    guard version != self.version || shape != self.shape else { return }
    if shape.columns != self.shape.columns { column = [:] }
    let grows = shape == self.shape && items.count >= ids.count && zip(ids, items).allSatisfy { $0 == $1.id }
    if !grows { (frames, ids, ends, bands) = ([], [], [], []) }
    if ends.count != shape.columns { ends = Array(repeating: 0, count: shape.columns) }
    (self.version, self.shape) = (version, shape)
    let side = shape.side
    for item in items[ids.count...] {
      let at = column[item.id] ?? ends.indices.min { ends[$0] < ends[$1] }!
      let shown = ratio(item)
      let height =
        switch shape.arrangement {
        case .grid: side
        // One long strip doesn't push everything else away.
        case .masonry: side / min(max(shown, 0.4), 3)
        case .feed: (item.pictures.isEmpty ? shape.words : side / min(max(shown, 0.66), 3)) + shape.footer
        }
      column[item.id] = at
      ids.append(item.id)
      let frame = CGRect(x: Double(at) * (side + shape.gap), y: ends[at], width: side, height: height.rounded())
      for band in Int(frame.minY / Self.band)...Int(frame.maxY / Self.band) {
        while bands.count <= band { bands.append([]) }
        bands[band].append(frames.count)
      }
      frames.append(frame)
      ends[at] += height.rounded() + shape.gap
    }
    height = max(0, (ends.max() ?? 0) - shape.gap)
  }

  /// The tiles within a stretch of the listing.
  func indices(in range: ClosedRange<Double>) -> [Int] {
    let first = max(0, Int(range.lowerBound / Self.band))
    let last = min(bands.count - 1, Int(range.upperBound / Self.band))
    guard first <= last else { return [] }
    var found: Set<Int> = []
    for band in first...last {
      found.formUnion(bands[band].filter { frames[$0].maxY >= range.lowerBound && frames[$0].minY <= range.upperBound })
    }
    return found.sorted()
  }
}

/// How tiles are laid out and what they show.
struct FindArrangementMenu: View {
  @AppStorage("browse.arrangement") private var arrangement = FindArrangement.masonry
  @AppStorage("browse.columns") private var chosen = 0
  @AppStorage("browse.captions") private var captions = true
  @AppStorage("browse.badges") private var badges = true
  @AppStorage("browse.clips") private var clips = true
  @Environment(\.horizontalSizeClass) private var sizeClass

  var body: some View {
    Picker("Layout", selection: $arrangement.animation(.snappy)) {
      ForEach(FindArrangement.allCases) { Label($0.title, systemImage: $0.symbol) }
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
