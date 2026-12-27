import StudioKit
import SwiftUI

#if os(iOS)
  typealias CollectionLayout = UICollectionViewLayout
  typealias CollectionAttributes = UICollectionViewLayoutAttributes
#else
  typealias CollectionLayout = NSCollectionViewLayout
  typealias CollectionAttributes = NSCollectionViewLayoutAttributes
#endif

/// One cell of a session: a step's words, a picture, what a varied step's picture can have done next, a
/// result still to come, or the step's own actions.
nonisolated enum StepPart: Hashable {
  case heading(String), picture(String, Int), nexts(String, Int), waiting(String, String), actions(String)

  var step: String {
    switch self {
    case .heading(let id), .picture(let id, _), .nexts(let id, _), .waiting(let id, _), .actions(let id): id
    }
  }
}

/// Where every cell of a session goes. All sizes are worked out here, as steps change rather than as they
/// scroll in, so nothing is measured while scrolling.
struct StepArrangement {
  private(set) var parts: [StepPart] = []
  private(set) var frames: [CGRect] = []
  private(set) var height = 0.0

  static let gap = 2.0

  init() {}

  init(_ steps: [Step], width: Double, compact: Bool, whole: Set<String>, words: (Step) -> StepWords, nexts: (Step) -> [StepNext]) {
    guard width > 0 else { return }
    let columns = compact ? 2 : max(2, min(4, Int(width / 180)))
    let margin = compact ? 0.0 : 16
    let side = max(1, ((width - margin * 2 - Self.gap * Double(columns - 1)) / Double(columns)).rounded(.down))
    var y = 0.0
    func add(_ part: StepPart, _ frame: CGRect) {
      parts.append(part)
      frames.append(frame)
    }
    for (at, step) in steps.enumerated() {
      if at > 0 { y += 20 }
      let heading = words(step).height(width: width - 32, whole: whole.contains(step.id))
      add(.heading(step.id), CGRect(x: 16, y: y, width: width - 32, height: heading))
      y += heading + 8
      let tile = CGSize(width: side, height: compact ? side : (side / step.ratio).rounded(.down))
      let tiles = step.items.map { StepPart.picture(step.id, $0.id) } + step.waiting.map { .waiting(step.id, $0.id) }
      for start in stride(from: 0, to: tiles.count, by: columns) {
        let row = tiles[start..<min(start + columns, tiles.count)]
        func x(_ at: Int) -> Double { margin + Double(at - start) * (side + Self.gap) }
        for at in row.indices { add(tiles[at], CGRect(origin: CGPoint(x: x(at), y: y), size: tile)) }
        y += tile.height
        let own = step.varied ? row.indices.filter { step.items.indices.contains($0) && step.items[$0].iterates } : []
        for at in own { add(.nexts(step.id, step.items[at].id), CGRect(x: x(at), y: y, width: side, height: StepNexts.height)) }
        y += (own.isEmpty ? 0 : StepNexts.height) + Self.gap
      }
      let next = nexts(step)
      if step.acts, !next.isEmpty || !step.isSeed {
        let height = StepActions.arrange(next, width: width - 32, deletes: !step.isSeed).height
        add(.actions(step.id), CGRect(x: 16, y: y + 6, width: width - 32, height: height))
        y += 6 + height
      }
    }
    height = y + 16
  }
}

nonisolated extension StoreMedia {
  /// Whether its prompt can be edited or varied into another step.
  var iterates: Bool { kind == "image" && !prompt.isEmpty }
}

nonisolated extension Step {
  /// Whether there is anything to act on: a step still being written has only the change typed, not yet a
  /// prompt or a job to stop.
  var acts: Bool { !items.isEmpty || !jobs.isEmpty }
}

/// Puts each cell in its arranged place.
final class StepLayout: CollectionLayout {
  /// Taken up as the view next lays out, so it never places old cells by new frames.
  var next = StepArrangement()
  private(set) var now = StepArrangement()

  override func prepare() {
    super.prepare()
    now = next
  }

  override var collectionViewContentSize: CGSize { CGSize(width: collectionView?.bounds.width ?? 0, height: now.height) }

  override func layoutAttributesForItem(at path: IndexPath) -> CollectionAttributes? {
    guard now.frames.indices.contains(path.item) else { return nil }
    #if os(iOS)
      let place = CollectionAttributes(forCellWith: path)
    #else
      let place = CollectionAttributes(forItemWith: path)
    #endif
    place.frame = now.frames[path.item]
    return place
  }

  override func layoutAttributesForElements(in rect: CGRect) -> [CollectionAttributes] {
    var places: [CollectionAttributes] = []
    for at in index(after: rect.minY)..<now.frames.count {
      if now.frames[at].minY > rect.maxY { break }
      if let place = layoutAttributesForItem(at: IndexPath(item: at, section: 0)) { places.append(place) }
    }
    return places
  }

  override func shouldInvalidateLayout(forBoundsChange bounds: CGRect) -> Bool { false }

  /// The first cell that ends below a height.
  func index(after y: Double) -> Int {
    var (low, high) = (0, now.frames.count)
    while low < high {
      let middle = (low + high) / 2
      if now.frames[middle].maxY <= y { low = middle + 1 } else { high = middle }
    }
    return low
  }
}
