import StudioKit
import SwiftUI

/// An endless listing of tiles of mixed sizes, made only near the screen, which keeps its place as
/// pictures load, the window turns and a viewer over it closes.
struct FindGrid<Header: View, Footer: View>: View {
  @Environment(Session.self) private var session
  @Environment(\.zoomSpace) private var space
  @Environment(\.displayScale) private var scale
  @Environment(\.scenePhase) private var phase
  @Environment(\.accessibilityReduceMotion) private var still
  @AppStorage("browse.arrangement") private var arrangement = FindArrangement.masonry
  @AppStorage("browse.columns") private var chosen = 0
  @AppStorage("browse.captions") private var captions = true
  @AppStorage("browse.badges") private var badges = true
  @AppStorage("browse.clips") private var clips = true
  @ScaledMetric(relativeTo: .subheadline) private var footerHeight = 104.0
  @ScaledMetric(relativeTo: .caption) private var wordsHeight = 76.0

  let list: FindList
  @Binding var selection: Set<Find.ID>?
  @ViewBuilder let header: Header
  @ViewBuilder let footer: Footer

  @State private var frames = FindFrames()
  @State private var window = Window()
  @State private var position = ScrollPosition()
  @State private var width = 0.0
  @State private var band = 0
  @State private var playing: Set<Find.ID> = []
  @State private var showing = false
  @State private var pinched: Int?
  @State private var ahead: Task<Void, Never>?

  /// Where the screen is on the listing. Unobserved, as it changes with every frame scrolled.
  private final class Window {
    var top = 0.0
    var height = 0.0
    var head = 0.0
    var moving = false
    /// The tile at the top, to keep there as the layout changes.
    var anchor: Find.ID?
    var seen: ClosedRange<Double> { (top - head)...(top - head + max(height, 1)) }
  }

  /// A tile near the screen, the same view as others join before and after it.
  private struct Placed: Identifiable {
    let find: Find
    let frame: CGRect
    var id: Find.ID { find.id }
  }

  private struct Scroll: Equatable {
    let top: Double
    let height: Double
  }

  private var shape: FindFrames.Shape {
    // Posts of words read down one column.
    let words = if case .reddit(let query) = list.query { query.kind == .posts } else { false }
    let arrangement = words ? .feed : arrangement
    var shape = FindFrames.Shape(width: width, gap: arrangement == .feed ? 16 : 2, arrangement: arrangement)
    if arrangement == .feed {
      shape.width = max(0, width - 32)
      shape.columns = max(1, Int(shape.width / 420))
      (shape.footer, shape.words) = (footerHeight, wordsHeight)
    } else {
      shape.columns = FindArrangementMenu.columns(chosen, width: width)
    }
    return shape
  }

  var body: some View {
    let shape = shape
    let browse = session.browse
    let ratio = { (find: Find) in find.pictures.first.map(browse.ratio) ?? 1 }
    let _ = width > 0 ? frames.update(list.items, version: list.version, shape: shape, ratio: ratio) : ()
    ScrollView {
      VStack(spacing: 0) {
        header.onGeometryChange(for: Double.self) { $0.size.height } action: { window.head = $0 }
        tiles(shape)
        footer
      }
      .frame(maxWidth: .infinity)
    }
    .scrollPosition($position)
    .onGeometryChange(for: Double.self) { $0.size.width } action: { width = $0 }
    .onScrollGeometryChange(for: Scroll.self) { scroll in
      Scroll(top: ((scroll.contentOffset.y + scroll.contentInsets.top) / 40).rounded() * 40, height: scroll.containerSize.height)
    } action: { _, scroll in
      moved(scroll)
    }
    .onScrollPhaseChange { _, phase in
      window.moving = phase != .idle
      if phase == .idle { play() }
    }
    .onChange(of: list.items.count) { play() }
    .onChange(of: shape) { if let anchor = window.anchor { show(anchor, atTop: true) } }
    .onChange(of: list.focus) { if let focus = list.focus { show(focus, atTop: false) } }
    .onChange(of: phase) { play() }
    .onAppear {
      showing = true
      play()
    }
    .onDisappear {
      showing = false
      playing = []
      ahead?.cancel()
    }
    .simultaneousGesture(pinch(shape))
    .accessibilityIdentifier("finds")
  }

  private func tiles(_ shape: FindFrames.Shape) -> some View {
    let near = Double(band) * max(window.height, 600) / 2
    let reach = max(window.height, 600)
    let shown = width > 0 ? frames.indices(in: (near - reach)...(near + reach * 2.5)).map { Placed(find: list.items[$0], frame: frames.frames[$0]) } : []
    return ZStack(alignment: .topLeading) {
      Color.clear
      ForEach(shown) { cell($0, shape).offset(x: $0.frame.minX, y: $0.frame.minY) }
    }
    .frame(width: shape.width, height: frames.height, alignment: .topLeading)
  }

  private func cell(_ placed: Placed, _ shape: FindFrames.Shape) -> some View {
    FindCell(
      find: placed.find, size: placed.frame.size, footer: shape.arrangement == .feed ? shape.footer : 0, playing: playing.contains(placed.id),
      badges: badges, captions: captions && shape.arrangement != .feed, query: list.query, selection: $selection)
  }

  // MARK: Scrolling

  private func moved(_ scroll: Scroll) {
    (window.top, window.height) = (scroll.top, scroll.height)
    let now = max(0, Int((scroll.top - window.head) / (max(scroll.height, 600) / 2)))
    if now != band {
      band = now
      prefetch()
    }
    let seen = window.seen
    let indices = frames.indices(in: seen)
    window.anchor = indices.first { frames.frames[$0].minY >= seen.lowerBound - 1 }.map { list.items[$0].id }
    if let last = indices.last { list.reached(last) }
    // A flick makes no players: clips start once it slows to a stop, though those gone stop at once.
    let gone = playing.subtracting(indices.map { list.items[$0].id })
    if !gone.isEmpty { playing.subtract(gone) }
    if !window.moving { play() }
  }

  /// Plays the clips mostly in view, nearest the middle first.
  private func play() {
    #if os(iOS)
      let plays = clips && showing && phase == .active && !still && UIAccessibility.isVideoAutoplayEnabled
      let most = UIDevice.current.userInterfaceIdiom == .phone ? 4 : 6
    #else
      let plays = clips && showing && phase == .active && !still
      let most = 6
    #endif
    guard plays, list.version >= 0, frames.frames.count == list.items.count else {
      if !playing.isEmpty { playing = [] }
      return
    }
    let seen = window.seen
    let middle = (seen.lowerBound + seen.upperBound) / 2
    let next = frames.indices(in: seen)
      .filter { index in
        let frame = frames.frames[index]
        let shown = min(frame.maxY, seen.upperBound) - max(frame.minY, seen.lowerBound)
        return list.items[index].pictures.first?.clip != nil && shown >= min(frame.height, window.height) * 0.6
      }
      .sorted { abs(frames.frames[$0].midY - middle) < abs(frames.frames[$1].midY - middle) }
      .prefix(most)
    let ids = Set(next.map { list.items[$0].id })
    if ids != playing { playing = ids }
  }

  /// Decodes the next screens' pictures before they scroll in.
  private func prefetch() {
    let from = window.top - window.head + window.height * 1.5
    let next = frames.indices(in: from...(from + window.height * 2)).filter { $0 < list.items.count }
    let requests = next.compactMap { index in
      list.items[index].pictures.first.map { picture in
        let size = frames.frames[index].size
        return ImageRequest(address: picture.thumbnail, pixels: CGSize(width: size.width * scale, height: size.height * scale))
      }
    }
    ahead?.cancel()
    ahead = Task { await session.account.images.prefetch(requests) }
  }

  /// Brings a tile into view, where it isn't already wholly there.
  private func show(_ id: Find.ID, atTop: Bool) {
    guard let index = list.index(of: id), frames.frames.indices.contains(index) else { return }
    let frame = frames.frames[index]
    let seen = window.seen
    if !atTop, frame.minY >= seen.lowerBound, frame.maxY <= seen.upperBound { return }
    let y = window.head + (atTop ? frame.minY : frame.midY - window.height / 2)
    position.scrollTo(y: max(0, min(y, window.head + frames.height - window.height / 2)))
  }

  private func pinch(_ shape: FindFrames.Shape) -> some Gesture {
    MagnifyGesture()
      .onChanged { value in
        guard shape.arrangement != .feed else { return }
        let start = pinched ?? shape.columns
        pinched = start
        let next = FindArrangementMenu.clamp(Int((Double(start) / value.magnification).rounded()))
        if next != shape.columns { withAnimation(.snappy) { chosen = next } }
      }
      .onEnded { _ in pinched = nil }
  }
}
