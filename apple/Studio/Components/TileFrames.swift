import Foundation

/// How a grid lays out its tiles: Default's masonry, even squares, or one below another.
enum TileArrangement: String, CaseIterable, Identifiable {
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

/// The columns tiles are laid out in.
struct TileShape: Equatable {
  var width = 0.0
  var columns = 1
  var gap = 0.0
  var arrangement = TileArrangement.masonry
  /// What a feed's card adds under its picture, and what stands in for one on a post of words.
  var footer = 0.0
  var words = 0.0
  /// The tallest a feed's picture may be, where that is held to the screen.
  var tallest = 0.0
  /// How many of the screen's own dots make a point, which a tile's edges keep to.
  var scale = 1.0

  var side: Double { max(1, ((width - gap * Double(columns - 1)) / Double(columns) * scale).rounded(.down) / scale) }
  /// The width its columns take, less than what they have where that doesn't divide evenly.
  var used: Double { side * Double(columns) + gap * Double(columns - 1) }

  /// How tall a picture is in one of its columns: whole, though one long strip doesn't push everything else away.
  func height(of ratio: Double) -> Double { arrangement == .grid ? side : side / min(max(ratio, 0.4), 3) }
}

/// Where every tile of a list goes, worked out ahead so only those near the screen are made.
/// Each joins the shortest column and then stays in it, so nothing on screen changes sides.
final class TileFrames<Item: Identifiable> {
  private(set) var frames: [CGRect] = []
  private(set) var height = 0.0
  private var shape = TileShape()
  private var version = -1
  private(set) var ids: [Item.ID] = []
  private var ends: [Double] = []
  private var column: [Item.ID: Int] = [:]
  /// The tiles crossing each stretch of the list, so finding those on screen never walks them all.
  private var bands: [[Int]] = []
  private static var band: Double { 800 }

  /// `keeping` leaves each tile in the column it had; without it they are shared out afresh.
  func update(_ items: [Item], version: Int, shape: TileShape, keeping: Bool = true, tall: (Item) -> Double) {
    guard version != self.version || shape != self.shape else { return }
    let grows = shape == self.shape && items.count >= ids.count && zip(ids, items).allSatisfy { $0 == $1.id }
    if shape.columns != self.shape.columns || (!grows && !keeping) { column = [:] }
    if !grows { (frames, ids, ends, bands) = ([], [], [], []) }
    if ends.count != shape.columns { ends = Array(repeating: 0, count: shape.columns) }
    (self.version, self.shape) = (version, shape)
    let side = shape.side
    for item in items[ids.count...] {
      let at = column[item.id] ?? ends.indices.min { ends[$0] < ends[$1] }!
      let height = tall(item).rounded()
      column[item.id] = at
      ids.append(item.id)
      let frame = CGRect(x: Double(at) * (side + shape.gap), y: ends[at], width: side, height: height)
      for band in Int(frame.minY / Self.band)...Int(frame.maxY / Self.band) {
        while bands.count <= band { bands.append([]) }
        bands[band].append(frames.count)
      }
      frames.append(frame)
      ends[at] += height + shape.gap
    }
    height = max(0, (ends.max() ?? 0) - shape.gap)
  }

  /// The tiles within a stretch of the list.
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
