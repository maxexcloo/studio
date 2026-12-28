import StudioKit
import SwiftUI

/// An endless listing of tiles of mixed sizes, which keeps its place as pictures load, the window turns
/// and a viewer over it closes. The tiles are the system's own collection view's, as the gallery's are.
struct FindGrid<Header: View, Footer: View>: View {
  @Environment(Session.self) private var session
  @Environment(\.zoomSpace) private var space
  @Environment(\.scenePhase) private var phase
  @Environment(\.horizontalSizeClass) private var sizeClass
  @Environment(\.accessibilityReduceMotion) private var still
  @Environment(\.dynamicTypeSize) private var type
  @AppStorage("browse.arrangement") private var arrangement = TileArrangement.masonry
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

  /// Where the tile being opened, or closed back into, is.
  @State private var place: (id: Find.ID, frame: CGRect)?
  @State private var showing = false

  var body: some View {
    GeometryReader { whole in
      ZStack(alignment: .topLeading) {
        FindCollection(
          list: list, session: session, insets: whole.safeAreaInsets, shape: shape, look: .init(badges: badges, captions: captions, type: type, corner: arrangement == .masonry ? 8 : 0),
          plays: clips && showing && phase == .active && !still, selection: $selection, header: hosted(header), footer: hosted(footer),
          resize: { chosen = $0 }, place: { place = $0 })
        if let place {
          Color.clear
            .frame(width: place.frame.width, height: place.frame.height)
            .opensFind(place.id, in: space)
            .offset(x: place.frame.minX, y: place.frame.minY)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        }
      }
      .ignoresSafeArea()
    }
    .onAppear { showing = true }
    .onDisappear { showing = false }
  }

  private func hosted(_ content: some View) -> AnyView {
    let content = content.environment(session).environment(session.router)
    #if os(iOS)
      return AnyView(content.environment(\.horizontalSizeClass, sizeClass))
    #else
      return AnyView(content)
    #endif
  }

  private func shape(_ width: Double) -> TileShape {
    // Posts of words read down one column.
    let words = if case .reddit(let query) = list.query { query.kind == .posts } else { false }
    let arrangement = words ? .feed : arrangement
    var shape = TileShape(width: width, gap: arrangement == .feed ? 16 : arrangement == .masonry ? 6 : 2, arrangement: arrangement)
    if arrangement == .feed {
      shape.width = max(0, width - 32)
      shape.columns = max(1, Int(shape.width / 420))
      (shape.footer, shape.words) = (footerHeight, wordsHeight)
    } else {
      // As Gallery's: masonry keeps the gap at its edges too, and a grid runs to them.
      if arrangement == .masonry { shape.width = max(1, width - 12) }
      shape.columns = FindArrangementMenu.columns(chosen, width: width)
    }
    return shape
  }
}

#if os(iOS)
  typealias GridLayout = UICollectionViewLayout
  typealias GridAttributes = UICollectionViewLayoutAttributes
  private typealias Collection = UICollectionView
#else
  typealias GridLayout = NSCollectionViewLayout
  typealias GridAttributes = NSCollectionViewLayoutAttributes
  private typealias Collection = GridView
#endif

/// Puts tiles where the listing's frames say, under its header.
private final class FindGridLayout: GridLayout {
  var frames = TileFrames<Find>()
  var left = 0.0
  var width = 0.0
  var head = 0.0
  var foot = 0.0

  func frame(_ index: Int) -> CGRect { frames.frames[index].offsetBy(dx: left, dy: head) }

  func indices(in rect: CGRect) -> [Int] {
    rect.maxY < head ? [] : frames.indices(in: (rect.minY - head)...(rect.maxY - head))
  }

  private func attributes(_ index: Int) -> GridAttributes {
    #if os(iOS)
      let attributes = GridAttributes(forCellWith: IndexPath(item: index, section: 0))
    #else
      let attributes = GridAttributes(forItemWith: IndexPath(item: index, section: 0))
    #endif
    attributes.frame = frame(index)
    return attributes
  }

  #if os(iOS)
    override var collectionViewContentSize: CGSize { CGSize(width: width, height: head + frames.height + foot) }
    override func layoutAttributesForElements(in rect: CGRect) -> [GridAttributes]? { indices(in: rect).map(attributes) }
  #else
    override var collectionViewContentSize: CGSize { CGSize(width: width, height: head + frames.height + foot) }
    override func layoutAttributesForElements(in rect: CGRect) -> [GridAttributes] { indices(in: rect).map(attributes) }
  #endif

  override func layoutAttributesForItem(at path: IndexPath) -> GridAttributes? {
    frames.frames.indices.contains(path.item) ? attributes(path.item) : nil
  }
}

struct FindCollection {
  let list: FindList
  let session: Session
  let insets: EdgeInsets
  let shape: (Double) -> TileShape
  let look: FindTileView.Look
  let plays: Bool
  @Binding var selection: Set<Find.ID>?
  let header: AnyView
  let footer: AnyView
  let resize: (Int) -> Void
  let place: ((id: Find.ID, frame: CGRect)?) -> Void

  func makeCoordinator() -> Coordinator { Coordinator(self) }

  final class Coordinator: NSObject {
    var grid: FindCollection
    private let layout = FindGridLayout()
    private var view: Collection!
    private var shape = TileShape()
    private var list: FindList?
    private var items: [Find] = []
    private var version = -1
    private var focus: Find.ID?
    private var look = FindTileView.Look()
    private var chosen: Set<Find.ID>?
    private var playing: Set<Find.ID> = []
    private var ahead: Task<Void, Never>?
    private var band = -1
    private var pinched = 0.0
    private var moved = Date.distantPast
    private var settling: Task<Void, Never>?
    private var browse: BrowseStore { grid.session.browse }

    #if os(iOS)
      var refresh: RefreshAction?
      private var insets = UIEdgeInsets.zero
      private var ends: [UIHostingController<AnyView>] = []
    #else
      private let scroll = NSScrollView()
      private var ends: [NSHostingView<AnyView>] = []
    #endif

    init(_ grid: FindCollection) { self.grid = grid }

    // MARK: Updating

    func update(to grid: FindCollection) {
      self.grid = grid
      inset()
      host()
      arrange()
      select()
      play()
    }

    /// The header and footer as they are drawn now. Each says how tall it is.
    private func host() {
      let views = [grid.header, grid.footer].enumerated().map { index, content in
        AnyView(
          content
            .fixedSize(horizontal: false, vertical: true)
            .onGeometryChange(for: Double.self) { $0.size.height } action: { [weak self] in self?.tall(index, $0) }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top))
      }
      if ends.isEmpty {
        ends = views.map { content in
          #if os(iOS)
            let made = UIHostingController(rootView: content)
            // It scrolls under the bars, so they never push what it shows aside.
            made.safeAreaRegions = []
            made.view.backgroundColor = .clear
            made.view.frame = CGRect(x: 0, y: 0, width: 320, height: 200)
            view.addSubview(made.view)
          #else
            let made = NSHostingView(rootView: content)
            made.sizingOptions = []
            made.safeAreaRegions = []
            made.frame = CGRect(x: 0, y: 0, width: 320, height: 200)
            view.addSubview(made)
          #endif
          return made
        }
      } else {
        for (end, content) in zip(ends, views) {
          end.rootView = content
        }
      }
    }

    private func tall(_ index: Int, _ height: Double) {
      guard height != (index == 0 ? layout.head : layout.foot) else { return }
      if index == 0 { layout.head = height } else { layout.foot = height }
      layout.invalidateLayout()
      placeEnds()
    }

    private func placeEnds() {
      guard ends.count == 2 else { return }
      let places = [
        CGRect(x: 0, y: 0, width: layout.width, height: max(layout.head, 1)),
        CGRect(x: 0, y: layout.head + layout.frames.height, width: layout.width, height: max(layout.foot, 1)),
      ]
      for (end, place) in zip(ends, places) {
        #if os(iOS)
          end.view.frame = place
        #else
          end.frame = place
        #endif
      }
    }

    /// Lays out what the listing holds, now and again as it changes.
    private func arrange() {
      let room = room
      guard room > 0 else {
        // The first update comes before the view has a size.
        DispatchQueue.main.async { [weak self] in if let self, self.room > 0 { arrange() } }
        return
      }
      let (list, shape) = (grid.list, grid.shape(room))
      let (next, focus) = withObservationTracking {
        (list.items, list.focus)
      } onChange: { [weak self] in
        Task { @MainActor in if let self, self.grid.list === list { self.arrange() } }
      }
      let height = { [browse] (find: Find) in
        let ratio = find.pictures.first.map(browse.ratio) ?? 1
        guard shape.arrangement == .feed else { return shape.height(of: ratio) }
        return (find.pictures.isEmpty ? shape.words : shape.side / min(max(ratio, 0.66), 3)) + shape.footer
      }
      let version = list.version
      let update = { [self] in
        items = next
        layout.frames.update(items, version: version, shape: shape, tall: height)
      }
      (layout.width, layout.left) = (room, (room - shape.width) / 2)

      if list !== self.list {
        (self.list, self.shape, self.focus) = (list, shape, focus)
        layout.frames = TileFrames<Find>()
        playing = []
        update()
        view.reloadData()
        settle(at: list.anchor)
      } else if shape != self.shape {
        let anchor = list.anchor
        self.shape = shape
        update()
        view.reloadData()
        settle(at: anchor)
      } else if version != self.version {
        change(to: next, update)
      }
      self.version = version
      placeEnds()
      if focus != self.focus {
        self.focus = focus
        if let focus { reveal(focus) }
      }
      watch()
    }

    private func change(to next: [Find], _ update: @escaping () -> Void) {
      let old = items.map(\.id)
      let new = next.map(\.id)
      func paths(_ indices: some Sequence<Int>) -> [IndexPath] { indices.map { IndexPath(item: $0, section: 0) } }
      if new == old {
        update()
        refill()
      } else if new.count > old.count, new.starts(with: old) {
        batch(moves: false, update) { [view] in view?.insert(paths(old.count..<new.count)) }
      } else if !old.isEmpty, abs(new.count - old.count) < 30 {
        let changes = new.difference(from: old)
        let gone = changes.removals.compactMap { if case .remove(let at, _, _) = $0 { at } else { nil } }
        let come = changes.insertions.compactMap { if case .insert(let at, _, _) = $0 { at } else { nil } }
        batch(moves: !still, update) { [view] in
          view?.delete(paths(gone))
          view?.insert(paths(come))
        }
      } else {
        update()
        view.reloadData()
      }
    }

    /// Fills the tiles on screen again.
    private func refill() {
      for path in view.shownPaths where path.item < items.count {
        if let cell = view.tile(at: path) { fill(cell, path.item) }
      }
    }

    private func fill(_ cell: FindGridCell, _ index: Int) {
      let find = items[index]
      let size = layout.frames.frames[index].size
      let selected = grid.selection.map { $0.contains(find.id) }
      var look = grid.look
      look.selected = selected
      mark(cell, find, look, size)
    }

    /// Shows a find on a tile or card, and again whenever what it says of it changes.
    private func mark(_ cell: FindGridCell, _ find: Find, _ look: FindTileView.Look, _ size: CGSize) {
      cell.turn += 1
      let turn = cell.turn
      let marks = withObservationTracking {
        browse.marks(find)
      } onChange: { [weak self, weak cell] in
        Task { @MainActor in if let cell, cell.turn == turn { self?.mark(cell, find, look, size) } }
      }
      let session = grid.session
      if carded(find) {
        let words = if case .post(let post) = find { browse.excerpt(post) } else { String?.none }
        cell.card.act = { [weak self] in self?.act($0, on: find) }
        cell.card.choices = { [weak self] in self?.menu(find) ?? [] }
        cell.card.show(find, marks: marks, look: look, size: size, footer: shape.arrangement == .feed ? shape.footer : 0, words: words, session: session)
        cell.card.tile.play(playing.contains(find.id), session)
      } else {
        cell.tile.show(find, marks: marks, look: look, size: size, session: session)
        cell.tile.play(playing.contains(find.id), session)
        cell.say(find.label, marks.value(of: find), selected: look.selected == true)
      }
    }

    private func act(_ action: FindCardView.Action, on find: Find) {
      switch action {
      case .like: browse.toggleLike([find])
      case .dislike: browse.toggleHidden([find])
      }
    }

    /// Whether it shows as a card: all of a feed, and a find without a picture.
    private func carded(_ find: Find) -> Bool { shape.arrangement == .feed || find.pictures.isEmpty }

    // MARK: Place

    /// Goes back to where a listing was, or to its top.
    private func settle(at anchor: (id: Find.ID, past: Double)?) {
      view.layoutNow()
      guard let anchor, let index = list?.index(of: anchor.id), items.indices.contains(index) else { return go(to: 0) }
      go(to: layout.frame(index).minY + anchor.past)
    }

    private func reveal(_ id: Find.ID) {
      guard let index = list?.index(of: id), items.indices.contains(index) else { return }
      let frame = layout.frame(index)
      if frame.minY < seen.minY || frame.maxY > seen.maxY { go(to: frame.midY - seen.height / 2) }
      view.layoutNow()
      open(from: index)
    }

    /// Tells the screen where a viewer of a tile opens from.
    private func open(from index: Int) {
      let place = grid.place
      let next = (items[index].id, view.convert(layout.frame(index), to: view.superview))
      DispatchQueue.main.async { place(next) }
    }

    private func go(to top: Double) {
      let far = max(0, layout.collectionViewContentSize.height - seen.height)
      jump(to: min(max(0, top), far))
      watch()
    }

    // MARK: Scrolling

    /// Follows the screen down the listing. Runs with every frame scrolled.
    private func watch() {
      guard let list, !items.isEmpty else { return }
      let seen = seen
      let shown = layout.indices(in: seen)
      if let last = shown.last { list.reached(last) }
      if let first = shown.first(where: { layout.frame($0).minY >= seen.minY - 1 }) ?? shown.first {
        list.anchor = seen.minY <= 1 ? nil : (items[first].id, seen.minY - layout.frame(first).minY)
      }
      // A flick makes no players: clips start once it comes to rest, though those gone stop at once.
      let gone = playing.subtracting(shown.map { items[$0].id })
      if !gone.isEmpty { set(playing.subtracting(gone)) }
      let now = Int(seen.minY / max(seen.height / 2, 200))
      if now != band {
        band = now
        prefetch(below: seen)
      }
      moved = .now
      guard settling == nil else { return }
      settling = Task { [weak self] in
        while let self, Date.now.timeIntervalSince(moved) < 0.12 { try? await Task.sleep(for: .milliseconds(60)) }
        self?.settling = nil
        self?.play()
      }
    }

    /// Plays the clips mostly in view, nearest the middle first.
    private func play() {
      guard settling == nil else { return }
      #if os(iOS)
        let plays = grid.plays && UIAccessibility.isVideoAutoplayEnabled
        let most = UIDevice.current.userInterfaceIdiom == .phone ? 4 : 6
      #else
        let plays = grid.plays
        let most = 6
      #endif
      guard plays else { return set([]) }
      let seen = seen
      let next = layout.indices(in: seen)
        .filter { index in
          let frame = layout.frame(index)
          return items[index].pictures.first?.video == true
            && min(frame.maxY, seen.maxY) - max(frame.minY, seen.minY) >= min(frame.height, seen.height) * 0.6
        }
        .sorted { abs(layout.frame($0).midY - seen.midY) < abs(layout.frame($1).midY - seen.midY) }
      set(Set(next.prefix(most).map { items[$0].id }))
    }

    private func set(_ next: Set<Find.ID>) {
      let changed = next.symmetricDifference(playing)
      guard !changed.isEmpty else { return }
      playing = next
      for path in view.shownPaths where path.item < items.count && changed.contains(items[path.item].id) {
        guard let cell = view.tile(at: path) else { continue }
        (carded(items[path.item]) ? cell.card.tile : cell.tile).play(next.contains(items[path.item].id), grid.session)
      }
    }

    /// Decodes the next screens' pictures before they scroll in.
    private func prefetch(below seen: CGRect) {
      let next = layout.indices(in: CGRect(x: 0, y: seen.maxY, width: 1, height: seen.height * 2))
      let requests = next.compactMap { index in
        items[index].pictures.first.map { picture in
          let size = layout.frames.frames[index].size
          let height = size.height - (shape.arrangement == .feed ? shape.footer : 0)
          return ImageRequest(address: picture.thumbnail, pixels: CGSize(width: size.width * scale, height: height * scale))
        }
      }
      ahead?.cancel()
      ahead = Task { [images = grid.session.account.images] in await images.prefetch(requests) }
    }

    // MARK: Choosing

    private func select() {
      let changed = grid.selection != chosen || grid.look != look
      (chosen, look) = (grid.selection, grid.look)
      choose()
      if changed { refill() }
    }

    fileprivate func tap(_ index: Int) {
      guard items.indices.contains(index) else { return }
      if grid.selection != nil { return toggle(index) }
      open(from: index)
      browse.open(items[index], among: grid.list.query)
    }

    private func toggle(_ index: Int) {
      let id = items[index].id
      if grid.selection?.remove(id) == nil { grid.selection?.insert(id) }
    }

    private func menu(_ find: Find) -> [MenuGroup] {
      FindRows(session: grid.session, finds: [find]).whole { [weak self] in
        self?.grid.selection = (self?.grid.selection ?? []).union([find.id])
      }
    }
  }
}

#if os(iOS)
  extension FindCollection: UIViewRepresentable {
    func makeUIView(context: Context) -> UICollectionView { context.coordinator.make() }

    func updateUIView(_ view: UICollectionView, context: Context) {
      context.coordinator.refresh = context.environment.refresh
      context.coordinator.update(to: self)
    }
  }

  extension FindCollection.Coordinator: UICollectionViewDataSource, UICollectionViewDelegate, UICollectionViewDragDelegate {
    func make() -> UICollectionView {
      view = UICollectionView(frame: .zero, collectionViewLayout: layout)
      view.backgroundColor = .clear
      view.contentInsetAdjustmentBehavior = .never
      view.alwaysBounceVertical = true
      view.keyboardDismissMode = .onDrag
      view.allowsMultipleSelectionDuringEditing = true
      (view.dataSource, view.delegate, view.dragDelegate) = (self, self, self)
      view.register(FindGridCell.self, forCellWithReuseIdentifier: "tile")
      view.register(FindGridCell.self, forCellWithReuseIdentifier: "card")
      view.accessibilityIdentifier = "finds"
      let pull = UIRefreshControl()
      pull.addAction(
        UIAction { [weak self] _ in
          Task {
            await self?.refresh?()
            self?.view.refreshControl?.endRefreshing()
          }
        }, for: .valueChanged)
      view.refreshControl = pull
      view.addGestureRecognizer(UIPinchGestureRecognizer(target: self, action: #selector(pinch)))
      return view
    }

    private var still: Bool { UIAccessibility.isReduceMotionEnabled }
    private var scale: Double { view.traitCollection.displayScale }
    private var room: Double { view.bounds.width - view.contentInset.left - view.contentInset.right }
    private var seen: CGRect { view.bounds.inset(by: view.contentInset) }

    private func inset() {
      let insets = UIEdgeInsets(top: grid.insets.top, left: grid.insets.leading, bottom: grid.insets.bottom, right: grid.insets.trailing)
      guard insets != self.insets else { return }
      let top = view.contentOffset.y <= -view.contentInset.top + 1
      view.move(from: self.insets, to: insets)
      self.insets = insets
      if top { view.contentOffset = CGPoint(x: -insets.left, y: -view.contentInset.top) }
    }

    private func jump(to top: Double) { view.contentOffset = CGPoint(x: -view.contentInset.left, y: top - view.contentInset.top) }

    private func batch(moves: Bool, _ update: @escaping () -> Void, _ changes: @escaping () -> Void) {
      let run = { [self] in
        view.performBatchUpdates {
          update()
          changes()
        }
      }
      if moves { run() } else { UIView.performWithoutAnimation(run) }
    }

    private func choose() {
      let editing = grid.selection != nil
      if view.isEditing != editing { view.isEditing = editing }
      let wanted = grid.selection ?? []
      let now = Set((view.indexPathsForSelectedItems ?? []).filter { $0.item < items.count }.map { items[$0.item].id })
      guard wanted != now else { return }
      for (index, find) in items.enumerated() where wanted.contains(find.id) != now.contains(find.id) {
        let path = IndexPath(item: index, section: 0)
        if wanted.contains(find.id) { view.selectItem(at: path, animated: false, scrollPosition: []) } else { view.deselectItem(at: path, animated: false) }
      }
    }

    func collectionView(_ view: UICollectionView, numberOfItemsInSection section: Int) -> Int { items.count }

    func collectionView(_ view: UICollectionView, cellForItemAt path: IndexPath) -> UICollectionViewCell {
      let cell = view.dequeueReusableCell(withReuseIdentifier: carded(items[path.item]) ? "card" : "tile", for: path) as! FindGridCell
      fill(cell, path.item)
      return cell
    }

    func scrollViewDidScroll(_ view: UIScrollView) { watch() }

    func collectionView(_ view: UICollectionView, didHighlightItemAt path: IndexPath) {
      // Before the tap lands, so the viewer has a tile to open out of.
      if !view.isEditing { open(from: path.item) }
    }

    func collectionView(_ view: UICollectionView, didSelectItemAt path: IndexPath) {
      if view.isEditing {
        grid.selection?.insert(items[path.item].id)
      } else {
        view.deselectItem(at: path, animated: false)
        tap(path.item)
      }
    }

    func collectionView(_ view: UICollectionView, didDeselectItemAt path: IndexPath) {
      if view.isEditing { grid.selection?.remove(items[path.item].id) }
    }

    func collectionView(_ view: UICollectionView, shouldBeginMultipleSelectionInteractionAt path: IndexPath) -> Bool { true }

    func collectionView(_ view: UICollectionView, didBeginMultipleSelectionInteractionAt path: IndexPath) {
      if grid.selection == nil { grid.selection = [] }
    }

    func collectionView(
      _ view: UICollectionView, contextMenuConfigurationForItemsAt paths: [IndexPath], point: CGPoint
    ) -> UIContextMenuConfiguration? {
      guard let index = paths.first?.item, items.indices.contains(index) else { return nil }
      return UIContextMenuConfiguration(actionProvider: { [weak self] _ in self.map { MenuGroup.menu($0.menu($0.items[index])) { _ in } } })
    }

    func collectionView(_ view: UICollectionView, itemsForBeginning session: UIDragSession, at path: IndexPath) -> [UIDragItem] {
      drag(path)
    }

    func collectionView(
      _ view: UICollectionView, itemsForAddingTo session: UIDragSession, at path: IndexPath, point: CGPoint
    ) -> [UIDragItem] { drag(path) }

    private func drag(_ path: IndexPath) -> [UIDragItem] {
      browse.page(items[path.item]).map { [UIDragItem(itemProvider: NSItemProvider(object: $0 as NSURL))] } ?? []
    }

    @objc private func pinch(_ gesture: UIPinchGestureRecognizer) {
      guard shape.arrangement != .feed else { return }
      if gesture.state == .began { pinched = Double(shape.columns) }
      guard gesture.state == .changed else { return }
      let next = FindArrangementMenu.clamp(Int((pinched / gesture.scale).rounded()))
      if next != shape.columns { grid.resize(next) }
    }
  }

  extension UICollectionView {
    fileprivate var shownPaths: [IndexPath] { indexPathsForVisibleItems }
    fileprivate func tile(at path: IndexPath) -> FindGridCell? { cellForItem(at: path) as? FindGridCell }
    fileprivate func insert(_ paths: [IndexPath]) { insertItems(at: paths) }
    fileprivate func delete(_ paths: [IndexPath]) { deleteItems(at: paths) }
    fileprivate func layoutNow() { layoutIfNeeded() }
  }

  /// A tile or a card, whichever its kind of cell holds.
  private final class FindGridCell: UICollectionViewCell {
    lazy var tile = fill(FindTileView(frame: contentView.bounds))
    lazy var card = fill(FindCardView(frame: contentView.bounds))
    private weak var shown: (any FindShowing)?

    private func fill<View: UIView & FindShowing>(_ made: View) -> View {
      made.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      contentView.addSubview(made)
      shown = made
      return made
    }
    var turn = 0

    override func prepareForReuse() {
      super.prepareForReuse()
      turn += 1
      shown?.clear()
    }

    func say(_ label: String, _ value: String, selected: Bool) {
      isAccessibilityElement = true
      accessibilityIdentifier = "find"
      (accessibilityLabel, accessibilityValue) = (label, value)
      accessibilityTraits = selected ? [.image, .button, .selected] : [.image, .button]
    }
  }
#else
  extension FindCollection: NSViewRepresentable {
    func makeNSView(context: Context) -> NSScrollView { context.coordinator.make() }
    func updateNSView(_ view: NSScrollView, context: Context) { context.coordinator.update(to: self) }
  }

  extension FindCollection.Coordinator: NSCollectionViewDataSource, NSCollectionViewDelegate {
    func make() -> NSScrollView {
      view = GridView()
      view.collectionViewLayout = layout
      view.backgroundColors = [.clear]
      view.isSelectable = true
      view.allowsMultipleSelection = true
      (view.dataSource, view.delegate) = (self, self)
      view.setDraggingSourceOperationMask(.copy, forLocal: false)
      view.register(FindGridCell.self, forItemWithIdentifier: Self.tile)
      view.register(FindGridCell.self, forItemWithIdentifier: Self.card)
      view.setAccessibilityIdentifier("finds")
      view.clicked = { [weak self] path, adding in
        guard let self, grid.selection == nil else { return }
        if adding {
          grid.selection = Set(view.selectionIndexPaths.map { self.items[$0.item].id })
        } else {
          view.deselectAll(nil)
          tap(path.item)
        }
      }
      view.chosen = { [weak self] in self?.tap($0.item) }
      view.pressed = { [weak self] in self?.press($0) ?? false }
      view.all = { [weak self] in
        guard let self else { return }
        grid.selection = Set(items.map(\.id))
      }
      view.asked = { [weak self] path in self.map { MenuGroup.menu($0.menu($0.items[path.item])) { _ in } } }
      view.pinched = { [weak self] by in
        guard let self, shape.arrangement != .feed else { return }
        grid.resize(FindArrangementMenu.clamp(shape.columns - by))
      }
      scroll.contentView = UprightClip()
      scroll.documentView = view
      scroll.hasVerticalScroller = true
      scroll.drawsBackground = false
      scroll.automaticallyAdjustsContentInsets = false
      scroll.contentView.postsBoundsChangedNotifications = true
      NotificationCenter.default.addObserver(
        self, selector: #selector(scrolled), name: NSView.boundsDidChangeNotification, object: scroll.contentView)
      return scroll
    }

    private static let tile = NSUserInterfaceItemIdentifier("find-tile")
    private static let card = NSUserInterfaceItemIdentifier("find-card")

    private var still: Bool { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }
    private var scale: Double { Double(view.window?.backingScaleFactor ?? 2) }
    private var room: Double { scroll.bounds.width - scroll.contentInsets.left - scroll.contentInsets.right }
    private var seen: CGRect {
      let bounds = scroll.contentView.bounds
      let insets = scroll.contentInsets
      return CGRect(x: 0, y: bounds.minY + insets.top, width: room, height: max(1, bounds.height - insets.top - insets.bottom))
    }

    @objc private func scrolled() { watch() }

    private func inset() {
      let insets = NSEdgeInsets(top: grid.insets.top, left: grid.insets.leading, bottom: grid.insets.bottom, right: grid.insets.trailing)
      guard !NSEdgeInsetsEqual(scroll.contentInsets, insets) else { return }
      let top = scroll.contentView.bounds.minY <= -scroll.contentInsets.top + 1
      scroll.contentInsets = insets
      if top { jump(to: 0) }
    }

    private func jump(to top: Double) {
      scroll.contentView.scroll(to: CGPoint(x: -scroll.contentInsets.left, y: top - scroll.contentInsets.top))
      scroll.reflectScrolledClipView(scroll.contentView)
    }

    private func batch(moves: Bool, _ update: @escaping () -> Void, _ changes: @escaping () -> Void) {
      NSAnimationContext.runAnimationGroup { context in
        context.duration = moves ? 0.25 : 0
        let target = moves ? view.animator() : view!
        target.performBatchUpdates {
          update()
          changes()
        }
      }
    }

    /// The arrow keys mark a find, and others act on it: open, like or dislike it. Escape ends a selection.
    private func press(_ event: NSEvent) -> Bool {
      guard event.modifierFlags.isDisjoint(with: [.command, .option, .control]) else { return false }
      if event.keyCode == 53 {
        guard grid.selection != nil else { return false }
        grid.selection = nil
        return true
      }
      guard grid.selection == nil else { return false }
      let marked = view.selectionIndexPaths.first.map(\.item).flatMap { items.indices.contains($0) ? $0 : nil }
      if let key = event.specialKey, [.upArrow, .downArrow, .leftArrow, .rightArrow].contains(key) {
        guard let next = marked.map({ beside($0, key) }) ?? layout.indices(in: seen).first else { return true }
        view.selectionIndexPaths = [IndexPath(item: next, section: 0)]
        let frame = layout.frame(next)
        if frame.minY < seen.minY { go(to: frame.minY) } else if frame.maxY > seen.maxY { go(to: min(frame.minY, frame.maxY - seen.height)) }
        return true
      }
      guard let marked else { return false }
      switch (event.specialKey, event.charactersIgnoringModifiers) {
      case (.carriageReturn, _), (.enter, _), (_, " "): tap(marked)
      case (_, "f"): act(.like, on: items[marked])
      case (_, "d"): act(.dislike, on: items[marked])
      default: return false
      }
      return true
    }

    /// The nearest find an arrow points at. The system's own arrows change column among tiles of mixed heights.
    private func beside(_ index: Int, _ key: NSEvent.SpecialKey) -> Int {
      let frame = layout.frame(index)
      let near = items.indices.filter { other in
        let next = layout.frame(other)
        return switch key {
        case .upArrow: next.maxY <= frame.minY && next.minX < frame.maxX && next.maxX > frame.minX
        case .downArrow: next.minY >= frame.maxY && next.minX < frame.maxX && next.maxX > frame.minX
        case .leftArrow: next.maxX <= frame.minX && next.minY < frame.maxY && next.maxY > frame.minY
        default: next.minX >= frame.maxX && next.minY < frame.maxY && next.maxY > frame.minY
        }
      }
      func far(_ other: Int) -> Double { hypot(layout.frame(other).midX - frame.midX, layout.frame(other).midY - frame.midY) }
      return near.min { far($0) < far($1) } ?? index
    }

    private func choose() {
      // Without a selection, what is chosen is the arrow keys' mark.
      guard grid.selection != nil || view.selecting else { return }
      view.selecting = grid.selection != nil
      let wanted = grid.selection ?? []
      let paths = wanted.isEmpty ? [] : Set(items.indices.filter { wanted.contains(items[$0].id) }.map { IndexPath(item: $0, section: 0) })
      if view.selectionIndexPaths != paths { view.selectionIndexPaths = paths }
    }

    /// Selection as the grid holds it, after a click or a drag across tiles changed it.
    private func read() {
      guard grid.selection != nil else { return }
      let now = Set(view.selectionIndexPaths.map { items[$0.item].id })
      if grid.selection != now { grid.selection = now }
    }

    func collectionView(_ view: NSCollectionView, didSelectItemsAt paths: Set<IndexPath>) { read() }
    func collectionView(_ view: NSCollectionView, didDeselectItemsAt paths: Set<IndexPath>) { read() }
    func collectionView(_ view: NSCollectionView, numberOfItemsInSection section: Int) -> Int { items.count }

    func collectionView(_ view: NSCollectionView, itemForRepresentedObjectAt path: IndexPath) -> NSCollectionViewItem {
      let cell = view.makeItem(withIdentifier: carded(items[path.item]) ? Self.card : Self.tile, for: path) as! FindGridCell
      fill(cell, path.item)
      return cell
    }

    func collectionView(_ view: NSCollectionView, pasteboardWriterForItemAt path: IndexPath) -> (any NSPasteboardWriting)? {
      browse.page(items[path.item]).map { $0 as NSURL }
    }
  }

  extension NSCollectionView {
    fileprivate var shownPaths: Set<IndexPath> { indexPathsForVisibleItems() }
    fileprivate func tile(at path: IndexPath) -> FindGridCell? { item(at: path) as? FindGridCell }
    fileprivate func insert(_ paths: [IndexPath]) { insertItems(at: Set(paths)) }
    fileprivate func delete(_ paths: [IndexPath]) { deleteItems(at: Set(paths)) }
    fileprivate func layoutNow() { layoutSubtreeIfNeeded() }
  }

  /// A tile or a card, whichever its kind of cell holds.
  private final class FindGridCell: NSCollectionViewItem {
    lazy var tile = fill(FindTileView(frame: view.bounds))
    lazy var card = fill(FindCardView(frame: view.bounds))
    private weak var shown: (any FindShowing)?

    private func fill<View: NSView & FindShowing>(_ made: View) -> View {
      made.autoresizingMask = [.width, .height]
      view.addSubview(made)
      shown = made
      return made
    }
    var turn = 0

    override func loadView() {
      view = Pressed()
      view.wantsLayer = true
    }

    override func prepareForReuse() {
      super.prepareForReuse()
      turn += 1
      shown?.clear()
    }

    override var isSelected: Bool {
      didSet {
        let marked = isSelected && (collectionView as? GridView)?.selecting == false
        view.layer?.borderWidth = marked ? 4 : 0
        view.layer?.borderColor = NSColor.controlAccentColor.cgColor
        view.layer?.cornerRadius = (shown as? FindTileView)?.corner ?? (shown as? NSView)?.layer?.cornerRadius ?? 0
      }
    }

    func say(_ label: String, _ value: String, selected: Bool) {
      view.setAccessibilityElement(true)
      view.setAccessibilityRole(.button)
      view.setAccessibilityIdentifier("find")
      view.setAccessibilityLabel(label)
      view.setAccessibilityValue(value)
      view.setAccessibilitySelected(selected)
    }

    private final class Pressed: NSView {
      override func accessibilityPerformPress() -> Bool { pressFind() }
    }
  }

  extension NSView {
    /// Opens or chooses the find this is part of, as a click on it does.
    func pressFind() -> Bool {
      var above = superview
      while let view = above, !(view is GridView) { above = view.superview }
      guard let grid = above as? GridView,
        let path = grid.indexPathForItem(at: grid.convert(CGPoint(x: bounds.midX, y: bounds.midY), from: self))
      else { return false }
      grid.chosen(path)
      return true
    }
  }
#endif
