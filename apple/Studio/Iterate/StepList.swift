import StudioKit
import SwiftUI

/// What a session's cells ask of its screen.
struct StepDoes {
  let open: (StoreMedia) -> Void
  let next: (StepNext, StoreMedia?, _ prompt: String) -> Void
  let animate: (StoreMedia) -> Void
  let from: (String) -> Void
  /// Deleting asks first, beside what goes.
  let delete: (Step, CGRect) -> Void
  let deleteItem: (StoreMedia, CGRect) -> Void
  /// Asked for older steps as the start comes near.
  let older: () -> Void
}

/// A session's steps, newest last, as the system's own collection view: its cells are reused as steps
/// scroll, where SwiftUI's lazy stack takes longer than a frame to make a step.
struct StepList {
  let steps: [Step]
  let session: Session
  let insets: EdgeInsets
  let compact: Bool
  let type: DynamicTypeSize
  /// Whether a writing model can vary a prompt, and a video model animate a picture.
  let varies: Bool
  let animates: Bool
  /// Whether its pictures carry marks, as the gallery's do.
  let badges: Bool
  /// The names of the sessions its steps' pictures came from.
  let sources: [String: String]
  /// Each change goes to the newest step.
  let jump: Int
  @Binding var away: Bool
  /// Where each picture in view is, as one opens.
  let place: ([(id: Int, frame: CGRect)]) -> Void
  let does: StepDoes

  func makeCoordinator() -> StepListCoordinator { StepListCoordinator(self) }
}

final class StepListCoordinator: NSObject {
  var list: StepList
  let layout = StepLayout()
  private var steps: [String: Step] = [:]
  private var shown: [Step] = []
  private var setup: [AnyHashable] = []
  private var whole: Set<String> = []
  private var width = 0.0
  private var jump = 0
  /// Whether it keeps to the newest step, until the reader scrolls up from it.
  private var following = true
  /// Set while it scrolls to the newest step by itself.
  var seeking = false
  /// Set while it moves the steps itself, which isn't the reader scrolling.
  private var arranging = false
  private var ahead: Task<Void, Never>?

  #if os(iOS)
    var view: UICollectionView!
    var source: UICollectionViewDiffableDataSource<Int, StepPart>!
  #else
    let scroll = NSScrollView()
    let view = GridView()
    /// Whether a scroll is under way.
    var moving = false
    var source: NSCollectionViewDiffableDataSource<Int, StepPart>!
  #endif

  init(_ list: StepList) {
    self.list = list
    jump = list.jump
  }

  // MARK: What each cell holds

  var look: TileLook { TileLook(notes: [:], badges: list.badges, whole: false) }

  func step(_ part: StepPart) -> Step? { steps[part.step] }

  func item(_ part: StepPart?) -> StoreMedia? {
    guard let part else { return nil }
    switch part {
    case .picture(_, let id), .nexts(_, let id): return step(part)?.items.first { $0.id == id }
    default: return nil
    }
  }

  private func words(_ step: Step) -> StepWords { StepWords(step, source: step.source.flatMap { list.sources[$0] }) }

  /// What a step can have done next; a varied step's pictures each have their own.
  private func nexts(_ step: Step) -> [StepNext] {
    var all: [StepNext] = []
    if !step.prompt.isEmpty, !step.varied { all = list.varies ? [.vary, .edit] : [.edit] }
    if step.picture != nil { all.append(.branch) }
    return all
  }

  func show(_ part: StepPart, in heading: StepHeading) {
    guard let step = step(part) else { return }
    heading.show(words(step), whole: whole.contains(step.id)) { [weak self] in step.source.map { self?.list.does.from($0) } }
  }

  func show(_ part: StepPart, in actions: StepActions) {
    guard let step = step(part) else { return }
    actions.show(nexts(step), deletes: !step.isSeed) { [weak self] in
      self?.list.does.next($0, step.picture, step.prompt)
    } delete: { [weak self] in
      guard let self else { return }
      let row = spot(part)
      list.does.delete(step, CGRect(x: row.maxX - StepActions.bin, y: row.minY, width: StepActions.bin, height: StepButton.height))
    }
  }

  func show(_ part: StepPart, in nexts: StepNexts) {
    guard let item = item(part) else { return }
    nexts.show(list.varies ? [.vary, .edit, .branch] : [.edit, .branch], of: item) { [weak self] in
      self?.list.does.next($0, item, item.prompt)
    }
  }

  func waiting(_ part: StepPart, size: CGSize) -> WaitingTile? {
    guard case .waiting(_, let id) = part, let step = step(part), let slot = step.waiting.first(where: { $0.id == id }) else { return nil }
    return WaitingTile(slot: slot, job: slot.job.flatMap { id in step.jobs.first { $0.id == id } }, size: size)
  }

  func menu(_ item: StoreMedia) -> [MenuGroup] {
    let does = list.does
    var own: [MenuRow] = []
    if item.iterates {
      own.append(.button("Edit Prompt", "pencil") { does.next(.edit, item, item.prompt) })
      if list.varies { own.append(.button("Vary", "shuffle") { does.next(.vary, item, item.prompt) }) }
    }
    return ItemMenuRows(item: item, session: list.session) { [weak self] in
      guard let self else { return }
      let part = layout.now.parts.first { if case .picture(_, item.id) = $0 { true } else { false } }
      does.deleteItem(item, part.map(spot) ?? .zero)
    }.groups(opening: own)
  }

  func size(at path: IndexPath) -> CGSize { layout.now.frames.indices.contains(path.item) ? layout.now.frames[path.item].size : .zero }

  // MARK: Arranging

  func update(to list: StepList) {
    self.list = list
    let moved = inset(list.insets)
    let setup: [AnyHashable] = [list.compact, list.type, list.varies, list.animates, list.badges, list.sources]
    if list.steps != shown || setup != self.setup || room != width {
      self.setup = setup
      arrange()
    } else if moved, following {
      toNewest()
    }
    if list.jump != jump {
      jump = list.jump
      following = true
      seek()
    }
  }

  /// Lays the steps out again, holding the newest step or the first one in view where it is.
  func arrange(animated: Bool = false) {
    guard room > 0 else { return }
    let first = layout.index(after: top)
    let anchor = layout.now.parts.indices.contains(first) ? (layout.now.parts[first], layout.now.frames[first].minY - top) : nil
    let resized = room != width
    (width, shown) = (room, list.steps)
    steps = Dictionary(shown.map { ($0.id, $0) }) { first, _ in first }
    let next = StepArrangement(shown, width: width, compact: list.compact, whole: whole, words: words, nexts: nexts)
    let same = next.parts == layout.next.parts
    layout.next = next
    arranging = true
    var goal: Double?
    if following, !held {
      if !seeking { goal = max(0, next.height - window) }
    } else if !animated, let anchor, let at = next.parts.firstIndex(of: anchor.0) {
      goal = resized && anchor.1 > 0 ? next.frames[at].minY : next.frames[at].minY - anchor.1
    }
    // Set out from where it will be, so cells are made for there alone and not first for where it was.
    if !same, let goal { move(to: goal) }
    if same {
      relay(animated: animated)
    } else {
      var snapshot = NSDiffableDataSourceSnapshot<Int, StepPart>()
      snapshot.appendSections([0])
      snapshot.appendItems(next.parts)
      source.apply(snapshot, animatingDifferences: false)
      settleLayout()
    }
    refill()
    if let goal { top = goal }
    arranging = false
    scrolled()
  }

  func toggle(_ part: StepPart) {
    guard case .heading(let id) = part else { return }
    if whole.remove(id) == nil { whole.insert(id) }
    arrange(animated: !still)
  }

  func scrolled() {
    guard !arranging else { return }
    let gone = layout.now.height - (top + window) > 80
    if !seeking { following = !gone }
    let away = gone && !following
    if away != list.away {
      // SwiftUI may be updating as this is called.
      DispatchQueue.main.async { [weak self] in self?.list.away = away }
    }
    guard !shown.isEmpty else { return }
    if top < window * 2 { list.does.older() } else { readAhead() }
  }

  /// Older steps come while nothing moves, well ahead of being reached, as adding them takes more than a frame.
  private func readAhead() {
    guard top < window * 10, ahead == nil else { return }
    ahead = Task { [weak self] in
      try? await Task.sleep(for: .milliseconds(150))
      guard let self else { return }
      ahead = nil
      if moving { readAhead() } else { list.does.older() }
    }
  }

  private func toNewest() {
    arranging = true
    top = newest
    arranging = false
  }

  /// The height that puts the newest step at the end.
  var newest: Double { max(0, layout.now.height - window) }

  private func onScreen(_ frame: CGRect) -> CGRect { frame.offsetBy(dx: edge, dy: start - top) }

  private func spot(_ part: StepPart) -> CGRect { layout.now.parts.firstIndex(of: part).map { onScreen(layout.now.frames[$0]) } ?? .zero }

  /// Keeps where every picture in view is, for the viewer to open out of and close into.
  func mark() {
    var places: [(id: Int, frame: CGRect)] = []
    for at in layout.index(after: top)..<layout.now.parts.count {
      let frame = layout.now.frames[at]
      if frame.minY > top + window { break }
      if case .picture(_, let id) = layout.now.parts[at] {
        places.append((id, onScreen(frame)))
      }
    }
    let place = list.place
    DispatchQueue.main.async { place(places) }
  }

  func prefetch(_ paths: [IndexPath]) {
    let requests = paths.compactMap { path -> ImageRequest? in
      guard let item = item(source.itemIdentifier(for: path)) else { return nil }
      let pixels = pixels(size(at: path))
      return ImageRequest(media: item.shown.id, .thumb, pixels: CGSize(width: pixels, height: pixels))
    }
    let images = list.session.account.images
    if !requests.isEmpty { Task { await images.prefetch(requests) } }
  }

  func pixels(_ size: CGSize) -> Double { max(size.width, size.height) * scale }
}
