#if os(macOS)
  import StudioKit
  import SwiftUI
  import UniformTypeIdentifiers

  struct CollectionGrid: NSViewRepresentable {
    let sections: [GridSection]
    let shape: GridShape
    let list: MediaList
    let session: Session
    let arrangement: TileArrangement
    let columns: Int
    let insets: EdgeInsets
    let look: TileLook
    let feed: Feed?
    @Binding var selection: Set<Int>?
    let resize: (Int) -> Void
    let place: ((id: Int, frame: CGRect)) -> Void
    let open: (StoreMedia) -> Void
    /// Opens a run under way, whose tile stands among the items.
    let follow: (Int) -> Void
    let mark: (StoreMedia?) -> Void
    let menu: (StoreMedia) -> [MenuGroup]
    let delete: ([Int]) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeNSView(context: Context) -> NSScrollView { context.coordinator.make() }
    func updateNSView(_ view: NSScrollView, context: Context) { context.coordinator.update(to: self) }

    final class Coordinator: NSObject, NSCollectionViewDelegate, NSCollectionViewPrefetching {
      var grid: CollectionGrid
      private let scroll = NSScrollView()
      private let view = GridView()
      private let layout = SectionedLayout()
      private var source: NSCollectionViewDiffableDataSource<GridSection.Heading?, Int>!
      /// What the grid holds, as it was last laid out.
      private var sections: [GridSection] = []
      private var ids: [[Int]] = []
      private var version = 0
      private var tiles = TileShape()
      private var shape: GridShape?
      private weak var list: MediaList?
      /// Where the pointer was as a pinch changed the columns, until those are laid out.
      private var pinching: CGPoint?
      private var headings: [GridSection.Heading?] = []
      private var focus: Int?
      private var ahead: [Int: Task<Void, Never>] = [:]
      private var width = 0.0

      init(_ grid: CollectionGrid) { self.grid = grid }

      func make() -> NSScrollView {
        view.collectionViewLayout = layout
        view.backgroundColors = [.clear]
        view.isSelectable = true
        view.allowsMultipleSelection = true
        view.delegate = self
        view.prefetchDataSource = self
        view.setDraggingSourceOperationMask(.copy, forLocal: false)
        view.register(TileItem.self, forItemWithIdentifier: TileItem.id)
        view.register(PendingItem.self, forItemWithIdentifier: PendingItem.id)
        view.register(Heading.self, forSupplementaryViewOfKind: NSCollectionView.elementKindSectionHeader, withIdentifier: Heading.id)
        view.setAccessibilityIdentifier("gallery")
        view.clicked = { [weak self] in self?.click($0, adding: $1) }
        view.pressed = { [weak self] in self?.press($0) ?? false }
        view.all = { [weak self] in
          guard let self else { return }
          grid.selection = Set(ids.joined().filter { $0 > 0 })
        }
        view.pasted = { [weak self] in self?.grid.session.importClipboard() }
        view.copied = { [weak self] in
          guard let self else { return }
          grid.session.copy(marked.compactMap(grid.list.item))
        }
        view.asked = { [weak self] path in
          guard let self, let id = source.itemIdentifier(for: path), let item = grid.list.item(id) else { return nil }
          return MenuGroup.menu(grid.menu(item)) { [weak self] in self?.share($0, from: path) }
        }
        view.pinched = { [weak self] in
          guard let self, tiles.arrangement != .feed else { return }
          pinching = view.window.map { view.convert($0.mouseLocationOutsideOfEventStream, from: nil) }
          grid.resize(GridSizing.clamp(tiles.columns - $0))
        }
        source = NSCollectionViewDiffableDataSource(collectionView: view) { [weak self] view, path, id in
          if id < 0 {
            let item = view.makeItem(withIdentifier: PendingItem.id, for: path)
            if let self { (item as? PendingItem)?.show(id, corner: grid.look.corner, session: grid.session) }
            return item
          }
          let item = view.makeItem(withIdentifier: TileItem.id, for: path)
          if let self, let item = item as? TileItem { fill(item, with: id) }
          return item
        }
        source.supplementaryViewProvider = { [weak self] view, kind, path in
          let heading = view.makeSupplementaryView(ofKind: kind, withIdentifier: Heading.id, for: path) as? Heading
          heading?.title.stringValue = self?.headings[path.section]?.title ?? ""
          heading?.margin = self.map { $0.layout.margin } ?? 0
          return heading
        }
        scroll.contentView = UprightClip()
        scroll.documentView = view
        scroll.hasVerticalScroller = true
        scroll.drawsBackground = false
        scroll.automaticallyAdjustsContentInsets = false
        return scroll
      }

      private var side: Double { tiles.side }
      private var pixels: Double { side * (view.window?.backingScaleFactor ?? 2) }

      private func fill(_ tile: TileItem, with id: Int) {
        guard let item = grid.list.item(id) else { return }
        tile.show(item, pixels: pixels, session: grid.session, selecting: grid.selection != nil, look: grid.look, feed: grid.feed,
          size: CGSize(width: side, height: tiles.height(of: item) - (grid.feed?.foot ?? 0)))
      }

      func update(to grid: CollectionGrid) {
        self.grid = grid
        view.selecting = grid.selection != nil
        let insets = NSEdgeInsets(
          top: grid.insets.top, left: grid.insets.leading, bottom: grid.insets.bottom, right: grid.insets.trailing)
        if !NSEdgeInsetsEqual(scroll.contentInsets, insets) {
          let top = scroll.contentView.bounds.minY <= -scroll.contentInsets.top + 1
          scroll.contentInsets = insets
          if top { scroll.contentView.scroll(to: CGPoint(x: 0, y: -insets.top)) }
        }
        resize()
        show()
        select()
        if grid.list.focus != focus {
          focus = grid.list.focus
          if let path = focus.flatMap(source.indexPath) {
            view.scrollToItems(at: [path], scrollPosition: .nearestVerticalEdge)
            if grid.selection == nil { view.selectionIndexPaths = [path] }
          }
        }
      }


      /// The height a feed's picture has to fit in.
      private var room: Double { scroll.bounds.height - scroll.contentInsets.top - scroll.contentInsets.bottom }

      private func resize() {
        let width = scroll.bounds.width - scroll.contentInsets.left - scroll.contentInsets.right
        guard width > 0 else {
          // The first update comes before the view has a size.
          DispatchQueue.main.async { [weak self] in
            guard let self, scroll.bounds.width > 0 else { return }
            resize()
          }
          return
        }
        let next = TileShape.gallery(
          grid.arrangement, columns: grid.columns, width: width, room: room, foot: grid.feed?.foot ?? 0, scale: Double(view.window?.backingScaleFactor ?? 2))
        guard next != tiles || width != self.width else { return }
        hold()
        (self.width, tiles) = (width, next)
        plan(keeping: false)
        layout.invalidateLayout()
        view.layoutSubtreeIfNeeded()
        settle()
        for case let heading as Heading in view.visibleSupplementaryViews(ofKind: SectionedLayout.header) { heading.margin = layout.margin }
        refill()
      }

      /// Gives the layout what the grid now holds, once there is a width to lay it out in.
      private func plan(keeping: Bool) {
        guard width > 0 else { return }
        layout.plan = SectionedPlan(sections: sections, version: version, shape: tiles, width: width, heading: GridSection.height, keeping: keeping)
      }

      private var top: Double { scroll.contentView.bounds.minY + scroll.contentInsets.top }

      /// Keeps the tile under a pinch, or the first one showing, where it is through the next change.
      private func hold() {
        (layout.inset, layout.room) = (scroll.contentInsets.top, room)
        layout.hold = layout.holding({ source.itemIdentifier(for: $0) }, top: top, under: pinching)
        pinching = nil
      }

      private func settle() {
        guard layout.hold != nil else { return }
        view.layoutSubtreeIfNeeded()
        if let held = layout.held, abs(held - top) > 0.5 {
          scroll.contentView.scroll(to: CGPoint(x: -scroll.contentInsets.left, y: held - layout.inset))
          scroll.reflectScrolledClipView(scroll.contentView)
        }
        layout.hold = nil
      }

      private func refill() {
        tell()
        for path in view.indexPathsForVisibleItems() {
          if let id = source.itemIdentifier(for: path), let tile = view.item(at: path) as? TileItem { fill(tile, with: id) }
        }
      }

      private func show() {
        guard grid.shape != shape else { return refill() }
        shape = grid.shape
        let next = grid.sections.map { $0.items.map(\.id) }
        let nextHeadings = grid.sections.map(\.heading)
        guard next != ids || nextHeadings != headings else { return refill() }
        let before = ids.reduce(0) { $0 + $1.count }
        let after = next.reduce(0) { $0 + $1.count }
        let moves = before > 0 && after > 0 && abs(after - before) < 30 && !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        if grid.list === list { hold() } else { layout.clear() }
        (list, sections, ids, headings) = (grid.list, grid.sections, next, nextHeadings)
        version += 1
        plan(keeping: layout.hold != nil && tiles.arrangement == .masonry)
        var snapshot = NSDiffableDataSourceSnapshot<GridSection.Heading?, Int>()
        for (index, items) in next.enumerated() {
          snapshot.appendSections([nextHeadings[index]])
          snapshot.appendItems(items, toSection: nextHeadings[index])
        }
        source.apply(snapshot, animatingDifferences: moves)
        settle()
      }

      private func select() {
        // One item stays marked while nothing is being selected, as where the arrow keys are.
        guard let selection = grid.selection else {
          if view.selectionIndexPaths.count > 1 { view.deselectAll(nil) }
          return
        }
        let paths = Set(selection.compactMap(source.indexPath))
        if view.selectionIndexPaths != paths { view.selectionIndexPaths = paths }
      }

      /// Selection as the grid holds it, after a click or a drag across tiles changed it.
      private func read() {
        // Several marked, by dragging or with Shift, begin a selection.
        guard grid.selection != nil || view.selectionIndexPaths.count > 1 else { return tell() }
        let now = Set(view.selectionIndexPaths.compactMap(source.itemIdentifier).filter { $0 > 0 })
        if grid.selection != now { grid.selection = now }
        tell()
      }

      /// The Item menu acts on the one item marked.
      private func tell() {
        let one = view.selectionIndexPaths.count == 1 ? view.selectionIndexPaths.first.flatMap(source.itemIdentifier) : nil
        grid.mark(one.flatMap(grid.list.item))
      }

      func collectionView(_ view: NSCollectionView, didSelectItemsAt paths: Set<IndexPath>) { read() }
      func collectionView(_ view: NSCollectionView, didDeselectItemsAt paths: Set<IndexPath>) { read() }

      /// A click opens an item; with Command or Shift it begins a selection, as in Finder.
      private func click(_ path: IndexPath, adding: Bool) {
        guard grid.selection == nil, let id = source.itemIdentifier(for: path) else { return }
        if id < 0 { return grid.follow(id) }
        guard let item = grid.list.item(id) else { return }
        if adding {
          grid.selection = Set(view.selectionIndexPaths.compactMap(source.itemIdentifier).filter { $0 > 0 })
        } else {
          grid.open(item)
        }
      }

      /// Keys act on the marked item: open, rate or delete it. Escape ends a selection.
      private func press(_ event: NSEvent) -> Bool {
        guard event.modifierFlags.isDisjoint(with: [.command, .option, .control]) else { return false }
        if event.specialKey == nil, event.keyCode == 53 {
          guard grid.selection != nil else { return false }
          view.deselectAll(nil)
          grid.selection = nil
          return true
        }
        let arrows: [NSEvent.SpecialKey] = [.upArrow, .downArrow, .leftArrow, .rightArrow]
        if let key = event.specialKey, arrows.contains(key), grid.selection == nil, !event.modifierFlags.contains(.shift) {
          guard let marked = view.selectionIndexPaths.first else {
            if let first = view.indexPathsForVisibleItems().min() { view.selectionIndexPaths = [first] }
            tell()
            return true
          }
          if let next = layout.beside(marked, key) {
            view.selectionIndexPaths = [next]
            tell()
            view.scrollToItems(at: [next], scrollPosition: .nearestVerticalEdge)
          }
          return true
        }
        guard !view.selectionIndexPaths.isEmpty else { return false }
        let ids = marked
        let items = ids.compactMap(grid.list.item)
        switch (event.specialKey, event.charactersIgnoringModifiers) {
        case (.carriageReturn, _), (.enter, _), (_, " "):
          guard grid.selection == nil else { return false }
          if let run = ids.first, run < 0 {
            grid.follow(run)
            return true
          }
          guard let item = items.first else { return false }
          grid.open(item)
        case (.delete, _), (.backspace, _), (.deleteForward, _): grid.delete(ids.filter { $0 > 0 })
        case (_, "f"): return rate(items, of: ids, .star)
        case (_, "d"): return rate(items, of: ids, .hide)
        default: return false
        }
        return true
      }

      /// The items chosen, or the one the arrow keys are on.
      private var marked: [Int] {
        (grid.selection ?? Set(view.selectionIndexPaths.compactMap(source.itemIdentifier))).sorted(by: >)
      }

      private func rate(_ items: [StoreMedia], of ids: [Int], _ rating: GalleryQuery.Rating) -> Bool {
        // Several wait until all are loaded, as Undo needs the ratings they had.
        guard let first = items.first, items.count == ids.count else { return false }
        if grid.selection == nil { grid.session.rate(first, rating) } else { Task { await grid.session.rate(together: items, rating) } }
        return true
      }

      private func share(_ file: MediaFile, from path: IndexPath) {
        guard let tile = view.item(at: path)?.view else { return }
        Task {
          await grid.session.perform {
            let url = try await file.fetch()
            NSSharingServicePicker(items: [url]).show(relativeTo: tile.bounds, of: tile, preferredEdge: .minY)
          }
        }
      }

      func collectionView(_ view: NSCollectionView, pasteboardWriterForItemAt path: IndexPath) -> (any NSPasteboardWriting)? {
        guard let id = source.itemIdentifier(for: path), let item = grid.list.item(id) else { return nil }
        let file = MediaFile(item: item, client: grid.session.account.client)
        return DraggedItem(file)
      }

      // MARK: Scrolling

      func collectionView(_ view: NSCollectionView, willDisplay item: NSCollectionViewItem, forRepresentedObjectAt path: IndexPath) {
        if let id = source.itemIdentifier(for: path) { grid.list.reached(id) }
      }

      func collectionView(_ view: NSCollectionView, prefetchItemsAt paths: [IndexPath]) {
        let items = paths.compactMap(source.itemIdentifier).compactMap(grid.list.item)
        guard let first = items.first else { return }
        let requests = items.map { TilePicture.request($0, pixels: pixels, large: grid.feed != nil) }
        let images = grid.session.account.images
        ahead[first.id] = Task { [weak self] in
          await images.prefetch(requests)
          self?.ahead[first.id] = nil
        }
      }

      func collectionView(_ view: NSCollectionView, cancelPrefetchingForItemsAt paths: [IndexPath]) {
        for id in paths.compactMap(source.itemIdentifier) { ahead.removeValue(forKey: id)?.cancel() }
      }
    }
  }

  /// Keeps the grid beside the sidebar, where showing a tile the arrow keys reach would slide it under.
  final class UprightClip: NSClipView {
    override func constrainBoundsRect(_ proposed: NSRect) -> NSRect {
      var bounds = super.constrainBoundsRect(proposed)
      bounds.origin.x = -contentInsets.left
      return bounds
    }
  }

  final class GridView: NSCollectionView, NSMenuItemValidation {
    var selecting = false
    var clicked: (IndexPath, _ adding: Bool) -> Void = { _, _ in }
    var asked: (IndexPath) -> NSMenu? = { _ in nil }
    var pinched: (Int) -> Void = { _ in }
    var pressed: (NSEvent) -> Bool = { _ in false }
    /// What VoiceOver's press does.
    var chosen: (IndexPath) -> Void = { _ in }
    var all: () -> Void = {}
    private var stretch = 0.0

    override func selectAll(_ sender: Any?) { all() }

    var pasted: (() -> Void)?
    var copied: (() -> Void)?
    @objc func paste(_ sender: Any?) { pasted?() }
    @objc func copy(_ sender: Any?) { copied?() }

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
      switch item.action {
      case #selector(paste(_:)): pasted != nil
      case #selector(copy(_:)): copied != nil && !selectionIndexPaths.isEmpty
      default: true
      }
    }

    override func viewDidMoveToWindow() {
      super.viewDidMoveToWindow()
      // The keys work from the start, unless someone is typing.
      DispatchQueue.main.async { [self] in if !(window?.firstResponder is NSText) { window?.makeFirstResponder(self) } }
    }

    override func viewDidChangeBackingProperties() {
      super.viewDidChangeBackingProperties()
      ImagePipeline.screen = window?.screen?.colorSpace?.cgColorSpace ?? ImagePipeline.screen
    }

    override func keyDown(with event: NSEvent) {
      if !pressed(event) { super.keyDown(with: event) }
    }

    override func mouseDown(with event: NSEvent) {
      let path = indexPathForItem(at: convert(event.locationInWindow, from: nil))
      let adding = !event.modifierFlags.isDisjoint(with: [.command, .shift])
      // While selecting, a plain click adds or takes away, as a tap does.
      let event = selecting && !adding ? event.adding(.command) ?? event : event
      super.mouseDown(with: event)
      // Returns once the button is up, or a drag has begun.
      guard let path, let last = NSApp.currentEvent, last.type == .leftMouseUp,
        indexPathForItem(at: convert(last.locationInWindow, from: nil)) == path
      else { return }
      clicked(path, adding)
    }

    override func menu(for event: NSEvent) -> NSMenu? {
      indexPathForItem(at: convert(event.locationInWindow, from: nil)).flatMap(asked)
    }

    override func magnify(with event: NSEvent) {
      if event.phase == .began { stretch = 0 }
      stretch += event.magnification
      if abs(stretch) > 0.25 {
        pinched(stretch > 0 ? 1 : -1)
        stretch = 0
      }
    }
  }

  extension NSEvent {
    fileprivate func adding(_ flags: ModifierFlags) -> NSEvent? {
      NSEvent.mouseEvent(
        with: type, location: locationInWindow, modifierFlags: modifierFlags.union(flags), timestamp: timestamp,
        windowNumber: windowNumber, context: nil, eventNumber: eventNumber, clickCount: clickCount, pressure: pressure)
    }
  }

  /// Writes a dragged item's file where it is dropped.
  private final class Promise: NSObject, NSFilePromiseProviderDelegate {
    private let file: MediaFile

    init(_ file: MediaFile) { self.file = file }

    func filePromiseProvider(_ provider: NSFilePromiseProvider, fileNameForType type: String) -> String { file.name }

    nonisolated func filePromiseProvider(
      _ provider: NSFilePromiseProvider, writePromiseTo url: URL, completionHandler done: @escaping ((any Error)?) -> Void
    ) {
      nonisolated(unsafe) let done = done
      Task { @MainActor in
        do {
          try FileManager.default.moveItem(at: try await file.fetch(), to: url)
          done(nil)
        } catch { done(error) }
      }
    }
  }

  /// An item leaving the grid: its file for other apps, and itself for Studio's own screens.
  nonisolated final class DraggedItem: NSFilePromiseProvider, @unchecked Sendable {
    private static let own = NSPasteboard.PasteboardType(UTType.studioItem.identifier)
    private var id = 0
    /// The provider holds its delegate weakly.
    private var promise: Promise?

    @MainActor convenience init(_ file: MediaFile) {
      let promise = Promise(file)
      self.init(fileType: file.type.identifier, delegate: promise)
      (id, self.promise) = (file.id, promise)
    }

    override func writableTypes(for pasteboard: NSPasteboard) -> [NSPasteboard.PasteboardType] {
      [Self.own] + super.writableTypes(for: pasteboard)
    }

    override func pasteboardPropertyList(forType type: NSPasteboard.PasteboardType) -> Any? {
      type == Self.own ? Data(String(id).utf8) : super.pasteboardPropertyList(forType: type)
    }
  }

  private final class Heading: NSView, NSCollectionViewElement {
    static let id = NSUserInterfaceItemIdentifier("heading")
    let title = NSTextField(labelWithString: "")
    /// How far in the pictures under it begin.
    var margin = 0.0 { didSet { if margin != oldValue { needsLayout = true } } }

    override init(frame: NSRect) {
      super.init(frame: frame)
      title.font = .preferredFont(forTextStyle: .headline)
      title.setAccessibilityRole(.staticText)
      addSubview(title)
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    override func layout() {
      super.layout()
      title.sizeToFit()
      title.frame.origin = CGPoint(x: 12 + margin, y: 8)
    }
  }

  /// One item's tile, reused as the grid scrolls.
  /// The tile of a run under way.
  private final class PendingItem: NSCollectionViewItem {
    static let id = NSUserInterfaceItemIdentifier("pending")

    override func loadView() { view = NSView() }

    func show(_ id: Int, corner: Double, session: Session) {
      view.subviews.forEach { $0.removeFromSuperview() }
      let host = PassingHost(rootView: AnyView(RunTile(id: id, corner: corner).environment(session)))
      host.sizingOptions = []
      host.frame = view.bounds
      host.autoresizingMask = [.width, .height]
      view.addSubview(host)
    }
  }

  /// Leaves clicks to the grid.
  private final class PassingHost: NSHostingView<AnyView> {
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
  }

  class TileItem: NSCollectionViewItem {
    static let id = NSUserInterfaceItemIdentifier("tile")
    private let loader = TilePicture()
    fileprivate var tile: TileView { view as! TileView }

    override func loadView() { view = TileView() }

    override func prepareForReuse() {
      super.prepareForReuse()
      loader.clear()
      tile.rates = nil
      shown = nil
    }

    private var shown: TileShown?

    override var isSelected: Bool { didSet {
        guard isSelected != oldValue else { return }
        tile.select(tile.selecting ? isSelected : nil)
        tile.marked = isSelected
      } }

    func show(_ item: StoreMedia, pixels: Double, session: Session, selecting: Bool, look: TileLook, feed: Feed? = nil, size: CGSize) {
      let next = TileShown(item, pixels: pixels, look: look, large: feed != nil, foot: feed?.foot ?? 0, selecting: selecting)
      guard next != shown else { return }
      shown = next
      let note = look.notes[item.id]
      tile.picture.contentsGravity = look.whole ? .resizeAspect : .resizeAspectFill
      tile.picture.isOpaque = !look.whole && look.corner == 0
      tile.corner = look.corner
      tile.selecting = selecting
      if item.kind == "audio" {
        loader.clear()
        tile.picture.contents = nil
        tile.host(MediaTile(item: item, size: size, note: note, badges: look.badges, unviewed: look.unviewed), session)
        tile.mark(nil, nil, nil, nil, nil, unviewed: false)
      } else {
        tile.host(nil, session)
        loader.load(item, pixels: pixels, large: feed != nil, from: session.account.images) { [tile] image, fades in tile.set(image, fades: fades) }
        tile.mark(
          !look.badges ? nil : item.liked ? "hand.thumbsup.fill" : item.disliked ? "hand.thumbsdown.fill" : nil,
          look.badges ? item.length : nil, look.badges ? item.stack.flatMap { $0 > 1 ? "▣ \($0)" : nil } : nil, note?.foot, note?.day, unviewed: look.unviewed && item.viewedAt == nil)
      }
      tile.show(row: feed?.row?(item), height: feed?.foot ?? 0)
      tile.rates = look.thumbs && !selecting ? (item.liked, item.disliked, { session.rate(item, $0) }) : nil
      tile.select(selecting ? isSelected : nil)
      tile.marked = isSelected
      tile.setAccessibilityLabel(item.label)
      tile.setAccessibilityValue([item.tileValue, note?.differs, note?.day].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", "))
    }
  }

  private final class TileView: NSView {
    let picture = CALayer()
    /// How round its corners are.
    var corner = 0.0 {
      didSet {
        guard corner != oldValue else { return }
        round()
      }
    }

    private func round() {
      for layer in [picture, shade, ring, hosted?.layer] { layer?.cornerRadius = corner }
      hosted?.layer?.masksToBounds = true
    }

    var selecting = false
    /// Whether the arrow keys are on it.
    var marked = false {
      didSet {
        let on = marked && !selecting
        guard on != (ring != nil) else { return }
        ring?.removeFromSuperlayer()
        ring = nil
        guard on else { return }
        let layer = CALayer()
        layer.borderWidth = 4
        layer.borderColor = NSColor.controlAccentColor.cgColor
        layer.actions = ["bounds": NSNull(), "position": NSNull()]
        layer.frame = bounds
        layer.zPosition = 1
        self.layer?.addSublayer(layer)
        ring = layer
        round()
      }
    }
    private var ring: CALayer?
    var scale: Double { Double(window?.backingScaleFactor ?? 2) }
    private var hosted: NSHostingView<AnyView>?
    private var badges: [String: NSView] = [:]
    private var shade: CALayer?
    private var tick: NSImageView?
    /// Feed's actions, under the picture.
    private var row: NSHostingView<AnyView>?
    private var foot = 0.0
    /// Whether it is liked and disliked, and what rates it from under the pointer.
    var rates: (liked: Bool, disliked: Bool, rate: (GalleryQuery.Rating) -> Void)? {
      didSet {
        if rates == nil { Thumbs.shared.leave(self) } else if Thumbs.shared.superview == self { Thumbs.shared.show(rates) }
      }
    }
    private var tracking: NSTrackingArea?

    override func updateTrackingAreas() {
      super.updateTrackingAreas()
      guard tracking == nil else { return }
      let area = NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect], owner: self)
      addTrackingArea(area)
      tracking = area
    }

    override func mouseEntered(with event: NSEvent) {
      guard rates != nil else { return }
      addSubview(Thumbs.shared)
      Thumbs.shared.show(rates)
      needsLayout = true
    }

    override func mouseExited(with event: NSEvent) { Thumbs.shared.leave(self) }

    func show(row next: AnyView?, height: Double) {
      foot = height
      if let next {
        if let row {
          row.rootView = next
        } else {
          let made = NSHostingView(rootView: next)
          made.sizingOptions = []
          addSubview(made)
          row = made
        }
      }
      row?.isHidden = next == nil || selecting
      needsLayout = true
    }

    init() {
      super.init(frame: .zero)
      wantsLayer = true
      layerContentsRedrawPolicy = .never
      layer?.masksToBounds = true
      layer?.addSublayer(picture)
      picture.contentsGravity = .resizeAspectFill
      picture.masksToBounds = true
      picture.isOpaque = true
      picture.actions = ["contents": NSNull(), "bounds": NSNull(), "position": NSNull()]
      setAccessibilityElement(true)
      setAccessibilityRole(.button)
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    override var isFlipped: Bool { true }

    func set(_ image: CGImage?, fades: Bool = false) {
      if fades {
        let fade = CATransition()
        fade.type = .fade
        fade.duration = 0.2
        picture.add(fade, forKey: "contents")
      }
      picture.contents = image
    }

    func host(_ view: MediaTile?, _ session: Session) {
      guard let view else {
        hosted?.removeFromSuperview()
        hosted = nil
        return
      }
      let root = AnyView(view.environment(session))
      if let hosted {
        hosted.rootView = root
      } else {
        let made = NSHostingView(rootView: root)
        addSubview(made, positioned: .below, relativeTo: nil)
        made.wantsLayer = true
        hosted = made
        round()
      }
    }

    func mark(_ rating: String?, _ length: String?, _ pile: String?, _ note: String?, _ day: String?, unviewed: Bool) {
      badge("rating", rating) { name in
        let view = NSImageView(image: NSImage(systemSymbolName: name, accessibilityDescription: nil) ?? NSImage())
        view.symbolConfiguration = NSImage.SymbolConfiguration(textStyle: .caption1)
        view.contentTintColor = .white
        return view
      }
      badge("length", length, Self.text)
      badge("pile", pile, Self.text)
      badge("note", note, Self.text)
      badge("day", day, Self.text)
      badge("fresh", unviewed ? "circle.fill" : nil) { name in
        let view = NSImageView(image: NSImage(systemSymbolName: name, accessibilityDescription: nil) ?? NSImage())
        view.symbolConfiguration = NSImage.SymbolConfiguration(pointSize: 9, weight: .regular)
        view.contentTintColor = .systemBlue
        return view
      }
      needsLayout = true
    }

    private static func text(_ value: String) -> NSView {
      let view = NSTextField(labelWithString: value)
      view.font = .monospacedDigitSystemFont(ofSize: 11, weight: .semibold)
      view.textColor = .white
      view.lineBreakMode = .byTruncatingTail
      return view
    }

    private func badge(_ name: String, _ value: String?, _ make: (String) -> NSView) {
      if let old = badges[name] {
        if old.identifier?.rawValue == value { return }
        old.removeFromSuperview()
        badges[name] = nil
      }
      guard let value else { return }
      let view = make(value)
      view.identifier = NSUserInterfaceItemIdentifier(value)
      view.wantsLayer = true
      let shadow = NSShadow()
      shadow.shadowColor = .black.withAlphaComponent(0.7)
      shadow.shadowBlurRadius = 2
      view.shadow = shadow
      view.setFrameSize(view.fittingSize)
      addSubview(view)
      badges[name] = view
    }

    /// Whether it is chosen, or nil while nothing is being selected.
    func select(_ on: Bool?) {
      setAccessibilitySelected(on == true)
      guard on != nil || tick != nil else { return }
      if tick == nil {
        let layer = CALayer()
        layer.backgroundColor = .black.copy(alpha: 0.3)
        layer.actions = ["hidden": NSNull(), "bounds": NSNull(), "position": NSNull()]
        self.layer?.insertSublayer(layer, above: picture)
        shade = layer
        round()
        let view = NSImageView()
        view.symbolConfiguration = NSImage.SymbolConfiguration(textStyle: .title2)
        addSubview(view)
        tick = view
      }
      shade?.isHidden = on != true
      tick?.isHidden = on == nil
      tick?.image = NSImage(systemSymbolName: on == true ? "checkmark.circle.fill" : "circle", accessibilityDescription: nil)
      tick?.contentTintColor = on == true ? .controlAccentColor : .white
      needsLayout = true
    }

    override func layout() {
      super.layout()
      var bounds = bounds
      row?.frame = CGRect(x: 0, y: bounds.maxY - foot, width: bounds.width, height: foot)
      bounds.size.height -= foot
      if Thumbs.shared.superview == self {
        Thumbs.shared.setFrameOrigin(CGPoint(x: (bounds.width - Thumbs.shared.frame.width) / 2, y: bounds.maxY - Thumbs.shared.frame.height - 6))
      }
      picture.frame = bounds
      shade?.frame = bounds
      ring?.frame = bounds
      hosted?.frame = bounds
      let edge = 6.0
      func size(_ name: String) -> CGSize { badges[name]?.frame.size ?? .zero }
      badges["rating"]?.setFrameOrigin(CGPoint(x: edge, y: bounds.maxY - size("rating").height - edge))
      let high = tick?.isHidden == false ? edge : bounds.maxY - size("length").height - edge
      badges["length"]?.setFrameOrigin(CGPoint(x: bounds.maxX - size("length").width - edge, y: high))
      badges["pile"]?.setFrameOrigin(CGPoint(x: bounds.maxX - size("pile").width - edge, y: edge))
      if let tick {
        tick.setFrameSize(tick.fittingSize)
        tick.setFrameOrigin(CGPoint(x: bounds.maxX - tick.frame.width - edge, y: bounds.maxY - tick.frame.height - edge))
      }
      func fit(_ name: String, before others: [NSView?]) -> NSView? {
        guard let view = badges[name] else { return nil }
        let end = others.compactMap { $0 }.filter { !$0.isHidden }.map(\.frame.minX).min() ?? bounds.maxX
        view.setFrameSize(CGSize(width: min(view.intrinsicContentSize.width, max(0, end - edge * 2)), height: view.frame.height))
        return view
      }
      if let fresh = badges["fresh"] {
        let beside = [badges["pile"], high == edge ? badges["length"] : nil].compactMap { $0?.frame.minX }.min() ?? bounds.maxX
        fresh.setFrameOrigin(CGPoint(x: beside - fresh.frame.width - edge, y: edge + 2))
      }
      if let day = fit("day", before: [badges["fresh"], badges["pile"], high == edge ? badges["length"] : nil]) { day.setFrameOrigin(CGPoint(x: edge, y: edge)) }
      if let note = fit("note", before: [tick, high == edge ? nil : badges["length"]]) {
        note.setFrameOrigin(CGPoint(x: edge, y: bounds.maxY - note.frame.height - edge))
        badges["rating"]?.setFrameOrigin(CGPoint(x: edge, y: note.frame.minY - size("rating").height - 3))
      }
    }
  }

  /// Like and Dislike over the tile under the pointer. One pair moves from tile to tile, as making buttons for each takes too long.
  private final class Thumbs: NSView {
    static let shared = Thumbs()
    private let like = NSButton()
    private let dislike = NSButton()
    private var rate: (GalleryQuery.Rating) -> Void = { _ in }

    init() {
      super.init(frame: CGRect(x: 0, y: 0, width: 72, height: 30))
      wantsLayer = true
      layer?.backgroundColor = NSColor.black.withAlphaComponent(0.5).cgColor
      layer?.cornerRadius = 15
      for (index, button) in [like, dislike].enumerated() {
        button.isBordered = false
        button.imagePosition = .imageOnly
        button.symbolConfiguration = NSImage.SymbolConfiguration(textStyle: .body)
        button.frame = CGRect(x: 4 + Double(index) * 32, y: 0, width: 32, height: 30)
        button.target = self
        addSubview(button)
      }
      like.action = #selector(liked)
      dislike.action = #selector(disliked)
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    func show(_ rates: (liked: Bool, disliked: Bool, rate: (GalleryQuery.Rating) -> Void)?) {
      guard let rates else { return }
      rate = rates.rate
      draw(like, "hand.thumbsup", rates.liked ? "Undo Like" : "Like", on: rates.liked, .systemGreen)
      draw(dislike, "hand.thumbsdown", rates.disliked ? "Undo Dislike" : "Dislike", on: rates.disliked, .systemRed)
    }

    func leave(_ tile: NSView) { if superview == tile { removeFromSuperview() } }

    private func draw(_ button: NSButton, _ symbol: String, _ title: String, on: Bool, _ colour: NSColor) {
      button.image = NSImage(systemSymbolName: on ? symbol + ".fill" : symbol, accessibilityDescription: title)
      button.contentTintColor = on ? colour : .white
      button.toolTip = title
    }

    @objc private func liked() { rate(.star) }
    @objc private func disliked() { rate(.hide) }
  }
#endif
