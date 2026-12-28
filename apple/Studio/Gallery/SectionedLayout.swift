import StudioKit
import SwiftUI

/// What the gallery's layout works its tiles' places out from.
struct SectionedPlan {
  let sections: [GridSection]
  /// Counts each change of the sections.
  let version: Int
  let shape: TileShape
  /// How wide the whole grid is, its columns in the middle of it.
  let width: Double
  let heading: Double
  /// Leaves every tile in its column, for a change made while further down the list.
  let keeping: Bool
}

/// Puts the gallery's tiles in columns under their days' headings. Every place is worked out once for each change,
/// and only those near the screen are handed over.
final class SectionedLayout: GridLayout {
  /// A tile that stays where it is on screen while the rest are laid out around it.
  struct Hold {
    let id: Int
    /// How far down the tile the point held is, from 0 to 1, and how far down the screen.
    let part, at: Double
  }

  private struct Section {
    let heading: GridSection.Heading?
    let frames: TileFrames<StoreMedia>
    /// Where its heading begins, then its tiles, then the next section.
    let top, start, end: Double
  }

  /// What the next pass lays out, once the collection view holds the same items.
  var plan: SectionedPlan?
  var hold: Hold?
  /// The room the bars take over the top of the grid, and the height it shows between them.
  var inset = 0.0
  var room = 0.0
  private var sections: [Section] = []
  private var width = 0.0
  private var left = 0.0
  private var headed = 0.0

  /// How far in headings begin, over a feed in the middle of a wide grid.
  var margin: Double { max(0, left - 6) }

  override func prepare() {
    super.prepare()
    guard let plan, let view = collectionView, view.numberOfSections == plan.sections.count,
      plan.sections.indices.allSatisfy({ view.numberOfItems(inSection: $0) == plan.sections[$0].items.count })
    else { return }
    self.plan = nil
    let known = Dictionary(sections.map { ($0.heading, $0.frames) }) { first, _ in first }
    (width, headed, left) = (plan.width, plan.heading, max(0, (plan.width - plan.shape.used) / 2))
    var top = 0.0
    sections = plan.sections.map { section in
      let frames = known[section.heading] ?? TileFrames()
      frames.update(section.items, version: plan.version, shape: plan.shape, keeping: plan.keeping, tall: { plan.shape.height(of: $0) })
      let start = top + (section.heading == nil ? 0 : headed)
      let end = start + frames.height + (frames.ids.isEmpty ? 0 : plan.shape.gap)
      defer { top = end }
      return Section(heading: section.heading, frames: frames, top: top, start: start, end: end)
    }
  }

  /// Forgets another list's places.
  func clear() { sections = [] }

  override var collectionViewContentSize: CGSize { CGSize(width: width, height: sections.last?.end ?? 0) }

  // MARK: Places

  func frame(at path: IndexPath) -> CGRect? {
    guard sections.indices.contains(path.section) else { return nil }
    let section = sections[path.section]
    guard section.frames.frames.indices.contains(path.item) else { return nil }
    return section.frames.frames[path.item].offsetBy(dx: left, dy: section.start)
  }

  private func frame(of id: Int) -> CGRect? {
    for (index, section) in sections.enumerated() {
      if let item = section.frames.ids.firstIndex(of: id) { return frame(at: IndexPath(item: item, section: index)) }
    }
    return nil
  }

  /// The tiles crossing a stretch of the grid, in order.
  private func paths(from top: Double, to bottom: Double) -> [IndexPath] {
    near(top, bottom).flatMap { index in
      let section = sections[index]
      guard bottom >= section.start else { return [IndexPath]() }
      return section.frames.indices(in: (top - section.start)...(bottom - section.start)).map { IndexPath(item: $0, section: index) }
    }
  }

  private func near(_ top: Double, _ bottom: Double) -> [Int] {
    guard top <= bottom else { return [] }
    return sections.indices.filter { sections[$0].end >= top && sections[$0].top <= bottom }
  }

  private func item(_ path: IndexPath) -> GridAttributes? {
    guard let frame = frame(at: path) else { return nil }
    #if os(iOS)
      let attributes = GridAttributes(forCellWith: path)
    #else
      let attributes = GridAttributes(forItemWith: path)
    #endif
    attributes.frame = frame
    return attributes
  }

  private func heading(_ section: Int) -> GridAttributes? {
    guard sections.indices.contains(section), sections[section].heading != nil else { return nil }
    let attributes = GridAttributes(forSupplementaryViewOfKind: Self.header, with: IndexPath(item: 0, section: section))
    attributes.frame = CGRect(x: 0, y: sections[section].top, width: width, height: headed)
    return attributes
  }

  private func elements(in rect: CGRect) -> [GridAttributes] {
    let (top, bottom) = (Double(rect.minY), Double(rect.maxY))
    return near(top, bottom).filter { sections[$0].start >= top }.compactMap(heading) + paths(from: top, to: bottom).compactMap(item)
  }

  #if os(iOS)
    static let header = UICollectionView.elementKindSectionHeader
    override func layoutAttributesForElements(in rect: CGRect) -> [GridAttributes]? { elements(in: rect) }
    override func layoutAttributesForSupplementaryView(ofKind kind: String, at path: IndexPath) -> GridAttributes? { heading(path.section) }

    /// Where the grid ends up as items come and go, which keeps what is on screen where it is.
    override func targetContentOffset(forProposedContentOffset proposed: CGPoint) -> CGPoint {
      held.map { CGPoint(x: proposed.x, y: $0 - inset) } ?? proposed
    }
  #else
    static let header = NSCollectionView.elementKindSectionHeader
    override func layoutAttributesForElements(in rect: NSRect) -> [GridAttributes] { elements(in: rect) }
    override func layoutAttributesForSupplementaryView(
      ofKind kind: NSCollectionView.SupplementaryElementKind, at path: IndexPath
    ) -> GridAttributes? { heading(path.section) }
  #endif

  override func layoutAttributesForItem(at path: IndexPath) -> GridAttributes? { item(path) }

  // MARK: Staying put

  /// What to hold while `top` is at the top of the screen: the tile at a point, else the first whole one, unless it is the list's own top.
  func holding(_ id: (IndexPath) -> Int?, top: Double, under point: CGPoint? = nil) -> Hold? {
    let shown = paths(from: max(0, top), to: top + room)
    if let point, let path = shown.first(where: { frame(at: $0)?.contains(point) == true }), let frame = frame(at: path), let id = id(path) {
      return Hold(id: id, part: (point.y - frame.minY) / frame.height, at: point.y - top)
    }
    guard top > 1, let path = shown.first(where: { (frame(at: $0)?.minY ?? 0) >= top }) ?? shown.first, let frame = frame(at: path), let id = id(path)
    else { return nil }
    return Hold(id: id, part: 0, at: frame.minY - top)
  }

  /// What the top of the view shows once the tile held is back in its place.
  var held: Double? {
    guard let hold, let frame = frame(of: hold.id) else { return nil }
    let far = max(0, collectionViewContentSize.height - room)
    return min(max(0, frame.minY + hold.part * frame.height - hold.at), far)
  }

  #if os(macOS)
    /// The nearest tile an arrow points at. The system's own arrows change column among tiles of mixed heights.
    func beside(_ path: IndexPath, _ key: NSEvent.SpecialKey) -> IndexPath? {
      guard let from = frame(at: path) else { return nil }
      let near = paths(from: from.minY - 4000, to: from.maxY + 4000).compactMap { path in frame(at: path).map { (path: path, frame: $0) } }
        .filter { _, next in
          switch key {
          case .upArrow: next.maxY <= from.minY && next.minX < from.maxX && next.maxX > from.minX
          case .downArrow: next.minY >= from.maxY && next.minX < from.maxX && next.maxX > from.minX
          case .leftArrow: next.maxX <= from.minX && next.minY < from.maxY && next.maxY > from.minY
          default: next.minX >= from.maxX && next.minY < from.maxY && next.maxY > from.minY
          }
        }
      func far(_ next: CGRect) -> Double { hypot(next.midX - from.midX, next.midY - from.midY) }
      return near.min { far($0.frame) < far($1.frame) }?.path
    }
  #endif
}

extension TileShape {
  /// The gallery's columns in a grid `width` wide, where `room` is the height it shows at once.
  static func gallery(_ arrangement: TileArrangement, columns: Int, width: Double, room: Double, foot: Double, scale: Double) -> TileShape {
    switch arrangement {
    case .masonry:
      // The same gap at the edges as between the columns.
      TileShape(width: max(1, width - 12), columns: columns, gap: 6, arrangement: arrangement, scale: scale)
    case .grid: TileShape(width: width, columns: columns, gap: 2, arrangement: arrangement, scale: scale)
    case .feed: TileShape(width: min(width, 640), gap: 20, arrangement: arrangement, footer: foot, tallest: max(320, room - foot), scale: scale)
    }
  }

  /// How tall an item's tile is, with what is under its picture.
  func height(of item: StoreMedia) -> Double {
    switch arrangement {
    case .feed: (item.kind == "audio" ? 120 : min(side / item.ratio, tallest)).rounded() + footer
    case .masonry: height(of: item.kind == "audio" ? 1.6 : item.ratio)
    case .grid: side
    }
  }
}
