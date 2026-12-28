#if os(iOS)
  import StudioKit
  import SwiftUI

  struct CollectionGrid: UIViewRepresentable {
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
    func makeUIView(context: Context) -> UICollectionView { context.coordinator.make() }

    func updateUIView(_ view: UICollectionView, context: Context) {
      context.coordinator.refresh = context.environment.refresh
      context.coordinator.update(to: self)
    }

    final class Coordinator: NSObject, UICollectionViewDelegate, UICollectionViewDragDelegate, UICollectionViewDataSourcePrefetching {
      var grid: CollectionGrid
      var refresh: RefreshAction?
      private var view: KeyedCollection!
      private let layout = SectionedLayout()
      private var source: UICollectionViewDiffableDataSource<GridSection.Heading?, Int>!
      /// What the grid holds, as it was last laid out.
      private var sections: [GridSection] = []
      private var ids: [[Int]] = []
      private var version = 0
      private var tiles = TileShape()
      private var shape: GridShape?
      private weak var list: MediaList?
      private var headings: [GridSection.Heading?] = []
      private var focus: Int?
      private var ahead: [Int: Task<Void, Never>] = [:]
      private var pinched = 0
      /// Where the fingers were as a pinch changed the columns, until those are laid out.
      private var pinching: CGPoint?

      init(_ grid: CollectionGrid) { self.grid = grid }

      func make() -> UICollectionView {
        view = KeyedCollection(frame: .zero, collectionViewLayout: layout)
        // A keyboard's arrows move between the tiles, and Return opens one.
        view.allowsFocus = true
        view.remembersLastFocusedIndexPath = true
        view.marked = { [weak self] in self?.marked.isEmpty == false }
        view.pressed = { [weak self] in self?.press($0) }
        view.backgroundColor = .clear
        view.contentInsetAdjustmentBehavior = .never
        view.alwaysBounceVertical = true
        view.keyboardDismissMode = .onDrag
        view.allowsMultipleSelectionDuringEditing = true
        view.delegate = self
        view.dragDelegate = self
        view.prefetchDataSource = self
        view.accessibilityIdentifier = "gallery"
        let pull = UIRefreshControl()
        pull.addAction(UIAction { [weak self] _ in self?.reload() }, for: .valueChanged)
        view.refreshControl = pull
        DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [self] in
          for one in view.gestureRecognizers ?? [] { NSLog("DRAGLOG has %@ enabled %d", String(describing: type(of: one)) + " " + (one.name ?? ""), one.isEnabled ? 1 : 0); one.addTarget(self, action: #selector(logged)) }
          NSLog("DRAGLOG interactions %@", view.interactions.map { String(describing: type(of: $0)) }.joined(separator: ","))
        }
        view.addGestureRecognizer(UIPinchGestureRecognizer(target: self, action: #selector(pinch)))

        let picture = UICollectionView.CellRegistration<TileCell, Int> { [weak self] cell, _, id in self?.fill(cell, with: id) }
        let sound = UICollectionView.CellRegistration<UICollectionViewCell, Int> { [weak self] cell, _, id in self?.fill(cell, with: id) }
        let pending = UICollectionView.CellRegistration<UICollectionViewCell, Int> { [weak self] cell, _, id in
          guard let self else { return }
          let (session, corner) = (grid.session, grid.look.corner)
          cell.contentConfiguration = UIHostingConfiguration { RunTile(id: id, corner: corner).environment(session) }.margins(.all, 0)
        }
        source = UICollectionViewDiffableDataSource(collectionView: view) { [weak self] view, path, id in
          id < 0
            ? view.dequeueConfiguredReusableCell(using: pending, for: path, item: id)
            : self?.grid.list.item(id)?.kind == "audio"
            ? view.dequeueConfiguredReusableCell(using: sound, for: path, item: id)
            : view.dequeueConfiguredReusableCell(using: picture, for: path, item: id)
        }
        let heading = UICollectionView.SupplementaryRegistration<Heading>(elementKind: UICollectionView.elementKindSectionHeader) {
          [weak self] heading, _, path in
          heading.title.text = self?.headings[path.section]?.title
          heading.margin = self.map { $0.layout.margin } ?? 0
        }
        source.supplementaryViewProvider = { view, _, path in view.dequeueConfiguredReusableSupplementary(using: heading, for: path) }
        return view
      }

      private var side: Double { tiles.side }
      private var pixels: Double { side * view.traitCollection.displayScale }

      private func fill(_ cell: UICollectionViewCell, with id: Int) {
        guard let item = grid.list.item(id) else { return }
        if let cell = cell as? TileCell {
          let shows = cell.show(
            item, pixels: pixels, images: grid.session.account.images, look: grid.look, large: grid.feed != nil, foot: grid.feed?.foot ?? 0)
          if shows, grid.feed != nil || cell.rowed { cell.show(row: grid.feed?.row?(item), height: grid.feed?.foot ?? 0) }
        } else {
          let foot = grid.feed?.foot ?? 0
          let size = CGSize(width: side, height: tiles.height(of: item) - foot)
          let row = grid.feed?.row?(item)
          let session = grid.session
          let look = grid.look
          cell.configurationUpdateHandler = { cell, state in
            cell.contentConfiguration = UIHostingConfiguration {
              VStack(spacing: 0) {
                MediaTile(item: item, size: size, selected: state.isEditing ? state.isSelected : nil, note: look.notes[id], badges: look.badges, unviewed: look.unviewed).environment(session)
                  .clipShape(.rect(cornerRadius: look.corner))
                if let row { row.frame(height: foot).disabled(state.isEditing) }
              }
            }
            .margins(.all, 0)
          }
          cell.accessibilityLabel = item.label
        }
      }

      func update(to grid: CollectionGrid) {
        self.grid = grid
        let insets = UIEdgeInsets(
          top: grid.insets.top, left: grid.insets.leading, bottom: grid.insets.bottom, right: grid.insets.trailing)
        if insets != self.insets {
          let top = view.contentOffset.y <= -view.contentInset.top + 1
          view.move(from: self.insets, to: insets)
          self.insets = insets
          if top { view.contentOffset.y = -view.contentInset.top }
        }
        resize()
        show()
        select()
        if grid.list.focus != focus {
          focus = grid.list.focus
          if let focus { reveal(focus) }
        }
      }

      private var insets = UIEdgeInsets.zero
      private var width = 0.0

      /// The height a feed's picture has to fit in.
      private var room: Double { view.bounds.height - insets.top - insets.bottom }

      private func resize() {
        let width = view.bounds.width - view.contentInset.left - view.contentInset.right
        guard width > 0 else {
          // The first update comes before the view has a size.
          DispatchQueue.main.async { [weak self] in
            guard let self, view.bounds.width > 0 else { return }
            resize()
          }
          return
        }
        let next = TileShape.gallery(
          grid.arrangement, columns: grid.columns, width: width, room: room, foot: grid.feed?.foot ?? 0, scale: view.traitCollection.displayScale)
        guard next != tiles || width != self.width || heading != headed else { return }
        let animated = self.width == width && !UIAccessibility.isReduceMotionEnabled
        hold()
        (self.width, tiles, headed) = (width, next, heading)
        plan(keeping: false)
        let apply = { [self] in
          layout.invalidateLayout()
          view.layoutIfNeeded()
          settle()
          view.layoutIfNeeded()
          for case let heading as Heading in view.visibleSupplementaryViews(ofKind: SectionedLayout.header) { heading.margin = layout.margin }
        }
        if animated { UIView.animate(springDuration: 0.35, bounce: 0) { apply() } } else { apply() }
        for path in view.indexPathsForVisibleItems { refill(path) }
      }

      private var headed = 0.0
      private var heading: Double { UIFontMetrics(forTextStyle: .headline).scaledValue(for: GridSection.height) }

      /// Gives the layout what the grid now holds, once there is a width to lay it out in.
      private func plan(keeping: Bool) {
        guard width > 0 else { return }
        layout.plan = SectionedPlan(sections: sections, version: version, shape: tiles, width: width, heading: headed, keeping: keeping)
      }

      private var top: Double { view.contentOffset.y + view.contentInset.top }

      /// Keeps the tile under a pinch, or the first one showing, where it is through the next change.
      private func hold() {
        (layout.inset, layout.room) = (view.contentInset.top, view.bounds.height - view.contentInset.top - view.contentInset.bottom)
        layout.hold = layout.holding({ source.itemIdentifier(for: $0) }, top: top, under: pinching)
        pinching = nil
      }

      private func settle() {
        if let held = layout.held, abs(held - top) > 0.5 { view.contentOffset.y = held - layout.inset }
        layout.hold = nil
      }

      private func refill(_ path: IndexPath) {
        if let id = source.itemIdentifier(for: path), let cell = view.cellForItem(at: path) { fill(cell, with: id) }
      }

      private func show() {
        guard grid.shape != shape else { return view.indexPathsForVisibleItems.forEach(refill) }
        shape = grid.shape
        let next = grid.sections.map { $0.items.map(\.id) }
        let nextHeadings = grid.sections.map(\.heading)
        guard next != ids || nextHeadings != headings else {
          return view.indexPathsForVisibleItems.forEach(refill)
        }
        let before = ids.reduce(0) { $0 + $1.count }
        let after = next.reduce(0) { $0 + $1.count }
        // A few coming or going move; a page added at the end joins what shows; another list just shows.
        let grows =
          grid.list === list && before > 0 && nextHeadings.starts(with: headings) && ids.dropLast().elementsEqual(next.prefix(ids.count - 1))
          && next[ids.count - 1].starts(with: ids[ids.count - 1])
        let moves = before > 0 && after > 0 && abs(after - before) < 30 && !UIAccessibility.isReduceMotionEnabled
        if grid.list !== list { layout.clear() } else if !grows { hold() }
        (list, sections, ids, headings) = (grid.list, grid.sections, next, nextHeadings)
        version += 1
        plan(keeping: layout.hold != nil && tiles.arrangement == .masonry)
        var snapshot = NSDiffableDataSourceSnapshot<GridSection.Heading?, Int>()
        for (index, items) in next.enumerated() {
          snapshot.appendSections([nextHeadings[index]])
          snapshot.appendItems(items, toSection: nextHeadings[index])
        }
        if grows {
          // Reading the tiles in again would drop frames in the middle of a flick.
          source.apply(snapshot, animatingDifferences: false)
        } else if moves {
          source.apply(snapshot)
        } else {
          source.applySnapshotUsingReloadData(snapshot)
        }
        guard layout.hold != nil else { return }
        view.layoutIfNeeded()
        settle()
      }

      private func select() {
        let editing = grid.selection != nil
        if view.isEditing != editing { view.isEditing = editing }
        let chosen = grid.selection ?? []
        let now = Set((view.indexPathsForSelectedItems ?? []).compactMap(source.itemIdentifier))
        guard chosen != now else { return }
        for id in now.subtracting(chosen) { source.indexPath(for: id).map { view.deselectItem(at: $0, animated: false) } }
        for id in chosen.subtracting(now) { source.indexPath(for: id).map { view.selectItem(at: $0, animated: false, scrollPosition: []) } }
      }

      /// Keeps the item the viewer shows in view, so closing returns to its tile.
      private func reveal(_ id: Int) {
        guard let path = source.indexPath(for: id), let frame = layout.layoutAttributesForItem(at: path)?.frame else { return }
        let seen = view.bounds.inset(by: view.contentInset)
        if !seen.contains(frame) {
          view.scrollToItem(at: path, at: .centeredVertically, animated: false)
          view.layoutIfNeeded()
        }
        mark(path)
      }

      private func mark(_ path: IndexPath) {
        guard let id = source.itemIdentifier(for: path), let frame = layout.layoutAttributesForItem(at: path)?.frame else { return }
        let place = grid.place
        var picture = frame
        picture.size.height -= grid.feed?.foot ?? 0
        let at = view.convert(picture, to: view.superview)
        DispatchQueue.main.async { place((id, at)) }
      }

      @objc private func logged(_ one: UIGestureRecognizer) { NSLog("DRAGLOG %@ state %d", String(describing: type(of: one)) + " " + (one.name ?? ""), one.state.rawValue) }

      private func reload() {
        Task {
          await refresh?()
          view.refreshControl?.endRefreshing()
        }
      }

      // MARK: Touch

      func collectionView(_ view: UICollectionView, didHighlightItemAt path: IndexPath) {
        // Before the tap lands, so the viewer has a tile to open out of.
        if !view.isEditing { mark(path) }
      }

      func collectionView(_ view: UICollectionView, shouldSelectItemAt path: IndexPath) -> Bool {
        !view.isEditing || (source.itemIdentifier(for: path) ?? -1) > 0
      }

      func collectionView(_ view: UICollectionView, didSelectItemAt path: IndexPath) {
        guard let id = source.itemIdentifier(for: path) else { return }
        if id < 0 {
          view.deselectItem(at: path, animated: false)
          return grid.follow(id)
        }
        if view.isEditing {
          grid.selection?.insert(id)
        } else {
          view.deselectItem(at: path, animated: false)
          if let item = grid.list.item(id) { grid.open(item) }
        }
      }

      func collectionView(_ view: UICollectionView, didDeselectItemAt path: IndexPath) {
        if view.isEditing, let id = source.itemIdentifier(for: path) { grid.selection?.remove(id) }
      }

      func collectionView(_ view: UICollectionView, shouldBeginMultipleSelectionInteractionAt path: IndexPath) -> Bool { NSLog("DRAGLOG should begin %d", path.item); return true }

      func collectionView(_ view: UICollectionView, didBeginMultipleSelectionInteractionAt path: IndexPath) {
        if grid.selection == nil { grid.selection = [] }
      }

      func collectionView(
        _ view: UICollectionView, contextMenuConfigurationForItemsAt paths: [IndexPath], point: CGPoint
      ) -> UIContextMenuConfiguration? {
        guard let path = paths.first, let id = source.itemIdentifier(for: path), let item = grid.list.item(id) else { return nil }
        return UIContextMenuConfiguration(actionProvider: { [weak self] _ in
          guard let self else { return nil }
          return MenuGroup.menu(grid.menu(item)) { [weak self] in self?.share($0, from: path) }
        })
      }

      private func share(_ file: MediaFile, from path: IndexPath) {
        let sheet = UIActivityViewController(activityItemsConfiguration: UIActivityItemsConfiguration(itemProviders: [file.provider]))
        sheet.popoverPresentationController?.sourceView = view.cellForItem(at: path) ?? view
        var top = view.window?.rootViewController
        while let next = top?.presentedViewController { top = next }
        top?.present(sheet, animated: true)
      }

      // MARK: Keys

      private var focused: IndexPath?

      func collectionView(
        _ view: UICollectionView, didUpdateFocusIn context: UICollectionViewFocusUpdateContext, with coordinator: UIFocusAnimationCoordinator
      ) { focused = context.nextFocusedIndexPath }

      /// The items chosen, or the one the keyboard is on.
      private var marked: [Int] {
        grid.selection?.sorted(by: >) ?? focused.flatMap(source.itemIdentifier).map { [$0] } ?? []
      }

      private func press(_ key: KeyedCollection.Key) {
        let ids = marked
        let items = ids.compactMap(grid.list.item)
        switch key {
        case .all: grid.selection = Set(self.ids.joined().filter { $0 > 0 })
        case .copy: grid.session.copy(items)
        case .paste: grid.session.importClipboard()
        case .delete: if !ids.isEmpty { grid.delete(ids) }
        case .escape: grid.selection = nil
        case .like, .dislike:
          let rating: GalleryQuery.Rating = key == .like ? .star : .hide
          // Several wait until all are loaded, as Undo needs the ratings they had.
          guard let first = items.first, items.count == ids.count else { return }
          if grid.selection == nil { grid.session.rate(first, rating) } else { Task { await grid.session.rate(together: items, rating) } }
        }
      }

      func collectionView(_ view: UICollectionView, itemsForBeginning session: UIDragSession, at path: IndexPath) -> [UIDragItem] {
        // One of the chosen brings the rest.
        let chosen = view.isEditing ? view.indexPathsForSelectedItems ?? [] : []
        return chosen.contains(path) ? drag(path) + chosen.filter { $0 != path }.sorted().flatMap(drag) : drag(path)
      }

      func collectionView(
        _ view: UICollectionView, itemsForAddingTo session: UIDragSession, at path: IndexPath, point: CGPoint
      ) -> [UIDragItem] { drag(path) }

      private func drag(_ path: IndexPath) -> [UIDragItem] {
        guard let id = source.itemIdentifier(for: path), let item = grid.list.item(id) else { return [] }
        return [UIDragItem(itemProvider: MediaFile(item: item, client: grid.session.account.client).provider)]
      }

      @objc private func pinch(_ gesture: UIPinchGestureRecognizer) {
        guard tiles.arrangement != .feed else { return }
        switch gesture.state {
        case .began: pinched = tiles.columns
        case .changed:
          let next = GridSizing.clamp(Int((Double(pinched) / gesture.scale).rounded()))
          guard next != tiles.columns else { return }
          pinching = gesture.location(in: view)
          grid.resize(next)
        default: break
        }
      }

      // MARK: Scrolling

      func collectionView(_ view: UICollectionView, willDisplay cell: UICollectionViewCell, forItemAt path: IndexPath) {
        if let id = source.itemIdentifier(for: path) { grid.list.reached(id) }
      }

      func collectionView(_ view: UICollectionView, prefetchItemsAt paths: [IndexPath]) {
        let items = paths.compactMap(source.itemIdentifier).compactMap(grid.list.item)
        guard let first = items.first else { return }
        let requests = items.map { TilePicture.request($0, pixels: pixels, large: grid.feed != nil) }
        let images = grid.session.account.images
        ahead[first.id] = Task { [weak self] in
          await images.prefetch(requests)
          self?.ahead[first.id] = nil
        }
      }

      func collectionView(_ view: UICollectionView, cancelPrefetchingForItemsAt paths: [IndexPath]) {
        for id in paths.compactMap(source.itemIdentifier) { ahead.removeValue(forKey: id)?.cancel() }
      }
    }
  }

  extension UIScrollView {
    /// Changes its own insets, keeping the room the system adds for the spinner while it refreshes.
    func move(from old: UIEdgeInsets, to new: UIEdgeInsets) {
      contentInset.top += new.top - old.top
      contentInset.left = new.left
      contentInset.bottom = new.bottom
      contentInset.right = new.right
      verticalScrollIndicatorInsets = UIEdgeInsets(top: new.top, left: 0, bottom: new.bottom, right: 0)
    }
  }

  /// The gallery's collection view, which answers a keyboard while the keys are in it.
  final class KeyedCollection: UICollectionView {
    enum Key { case all, copy, paste, delete, escape, like, dislike }

    /// Whether there is an item for the keys to act on.
    var marked: () -> Bool = { false }
    var pressed: (Key) -> Void = { _ in }

    override var canBecomeFirstResponder: Bool { true }

    override var keyCommands: [UIKeyCommand]? {
      let escape = UIKeyCommand(input: UIKeyCommand.inputEscape, modifierFlags: [], action: #selector(left))
      let acting = [
        UIKeyCommand(input: UIKeyCommand.inputDelete, modifierFlags: [], action: #selector(removed)),
        UIKeyCommand(input: "f", modifierFlags: [], action: #selector(liked)),
        UIKeyCommand(input: "d", modifierFlags: [], action: #selector(disliked)),
      ]
      return (super.keyCommands ?? []) + (isEditing ? [escape] : []) + (marked() ? acting : [])
    }

    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
      switch action {
      case #selector(selectAll(_:)), #selector(paste(_:)): true
      case #selector(copy(_:)): marked()
      default: super.canPerformAction(action, withSender: sender)
      }
    }

    override func selectAll(_ sender: Any?) { pressed(.all) }
    override func copy(_ sender: Any?) { pressed(.copy) }
    override func paste(_ sender: Any?) { pressed(.paste) }
    @objc private func left() { pressed(.escape) }
    @objc private func removed() { pressed(.delete) }
    @objc private func liked() { pressed(.like) }
    @objc private func disliked() { pressed(.dislike) }
  }

  private final class Heading: UICollectionReusableView {
    let title = UILabel()
    /// How far in the pictures under it begin.
    var margin = 0.0 { didSet { if margin != oldValue { setNeedsLayout() } } }

    override init(frame: CGRect) {
      super.init(frame: frame)
      title.font = .preferredFont(forTextStyle: .headline)
      title.adjustsFontForContentSizeCategory = true
      title.accessibilityTraits = .header
      addSubview(title)
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    override func layoutSubviews() {
      super.layoutSubviews()
      title.frame = bounds.inset(by: UIEdgeInsets(top: 8, left: 12 + margin, bottom: 0, right: 12 + margin))
    }
  }

  /// One picture's tile, reused as the grid scrolls.
  class TileCell: UICollectionViewCell {
    private let picture = UIImageView()
    private let loader = TilePicture()
    private lazy var mark = badge(UIImageView())
    private lazy var length = badge(UILabel())
    private lazy var pile = badge(UILabel())
    private lazy var note = badge(UILabel())
    private lazy var fresh = badge(UIImageView(image: Self.dot))
    private lazy var day = badge(UILabel())
    private lazy var shade = UIView()
    private lazy var tick = badge(UIImageView())

    override init(frame: CGRect) {
      super.init(frame: frame)
      picture.contentMode = .scaleAspectFill
      picture.clipsToBounds = true
      picture.layer.cornerCurve = .continuous
      picture.backgroundColor = .quaternarySystemFill
      picture.isAccessibilityElement = false
      contentView.addSubview(picture)
      isAccessibilityElement = true
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    override func prepareForReuse() {
      super.prepareForReuse()
      loader.clear()
      shown = nil
    }

    private var shown: TileShown?

    /// Feed's actions, under the picture.
    private var row: (UIView & UIContentView)?
    var rowed: Bool { row != nil }
    private var foot = 0.0

    func show(row next: AnyView?, height: Double) {
      foot = height
      if let next {
        let content = UIHostingConfiguration { next.frame(height: height) }.margins(.all, 0)
        if let row {
          row.configuration = content
        } else {
          let made = content.makeContentView()
          contentView.addSubview(made)
          row = made
        }
      }
      row?.isHidden = next == nil
      // The picture and its buttons are each reached on their own.
      isAccessibilityElement = next == nil
      picture.isAccessibilityElement = next != nil
      picture.accessibilityLabel = accessibilityLabel
      picture.accessibilityValue = accessibilityValue
      picture.accessibilityTraits = accessibilityTraits
      accessibilityElements = next == nil ? nil : [picture, row].compactMap { $0 }
      setNeedsLayout()
    }

    /// Says whether there was anything new to show.
    @discardableResult
    func show(_ item: StoreMedia, pixels: Double, images: ImagePipeline, look: TileLook, large: Bool = false, foot: Double = 0) -> Bool {
      var next = TileShown(item, pixels: pixels, look: look, large: large, foot: foot)
      next.type = DynamicTypeSize(traitCollection.preferredContentSizeCategory) ?? .large
      guard next != shown else { return false }
      shown = next
      picture.layer.cornerRadius = look.corner
      picture.contentMode = look.whole ? .scaleAspectFit : .scaleAspectFill
      picture.backgroundColor = look.whole ? .clear : .quaternarySystemFill
      loader.load(item, pixels: pixels, large: large, from: images) { [picture] image, fades in
        let set = { picture.image = image.map { UIImage(cgImage: $0) } }
        // A tile flicked past is covered before it would have faded.
        if fades { UIView.transition(with: picture, duration: 0.2, options: [.transitionCrossDissolve, .allowUserInteraction], animations: set) } else { set() }
      }
      let rated = look.badges && (item.liked || item.disliked)
      if rated {
        mark.image = item.liked ? Self.liked : Self.disliked
        mark.sizeToFit()
      }
      set(mark, shown: rated)
      let lasting = look.badges ? item.length : nil
      if let lasting { write(lasting, on: length) }
      set(length, shown: lasting != nil)
      let stack = look.badges ? item.stack ?? 1 : 1
      if stack > 1 { write("\(stack)", on: pile, symbol: "square.stack") }
      set(pile, shown: stack > 1)
      let new = look.unviewed && item.viewedAt == nil
      if new || dotted {
        dotted = true
        fresh.isHidden = !new
      }
      let words = look.notes[item.id]
      if words != nil || noted {
        noted = true
        if let text = words?.foot { write(text, on: note) }
        note.isHidden = words?.foot == nil
        if let text = words?.day { write(text, on: day) }
        day.isHidden = words?.day == nil
      }
      accessibilityLabel = item.label
      accessibilityValue = [item.tileValue, words?.differs, words?.day].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", ")
      setNeedsLayout()
      return true
    }

    private static let small = UIImage.SymbolConfiguration(textStyle: .caption2).applying(UIImage.SymbolConfiguration(weight: .semibold))
    private static let liked = UIImage(systemName: "hand.thumbsup.fill", withConfiguration: small)
    private static let disliked = UIImage(systemName: "hand.thumbsdown.fill", withConfiguration: small)
    private static let ticked = UIImage(
      systemName: "checkmark.circle.fill",
      withConfiguration: UIImage.SymbolConfiguration(textStyle: .title3).applying(
        UIImage.SymbolConfiguration(paletteColors: [.white, .systemBlue])))?.withRenderingMode(.alwaysOriginal)
    private static let dot = UIImage(
      systemName: "circle.fill", withConfiguration: UIImage.SymbolConfiguration(pointSize: 9))?.withTintColor(.systemBlue, renderingMode: .alwaysOriginal)
    private static let empty = UIImage(systemName: "circle", withConfiguration: UIImage.SymbolConfiguration(textStyle: .title3))

    /// White over a picture's corner, its shadow drawn once.
    private func badge<View: UIView>(_ view: View) -> View {
      view.tintColor = .white
      view.layer.shadowOpacity = 0.7
      view.layer.shadowRadius = 2
      view.layer.shadowOffset = CGSize(width: 0, height: 0.5)
      view.layer.shouldRasterize = true
      view.layer.rasterizationScale = traitCollection.displayScale
      contentView.addSubview(view)
      return view
    }

    private func write(_ text: String, on label: UILabel, symbol: String? = nil) {
      let font = UIFontMetrics(forTextStyle: .caption2).scaledFont(
        for: .monospacedDigitSystemFont(ofSize: 11, weight: .semibold), maximumPointSize: 16)
      let whole = NSMutableAttributedString()
      if let image = symbol.flatMap({ UIImage(systemName: $0, withConfiguration: Self.small) }) {
        whole.append(NSAttributedString(attachment: NSTextAttachment(image: image.withTintColor(.white))))
        whole.append(NSAttributedString(string: " "))
      }
      whole.append(NSAttributedString(string: text))
      whole.addAttributes([.font: font, .foregroundColor: UIColor.white], range: NSRange(location: 0, length: whole.length))
      label.attributedText = whole
      label.sizeToFit()
    }

    /// Makes nothing for a tile that needs none.
    private func set(_ view: @autoclosure () -> UIView, shown: Bool) {
      if shown || made { view().isHidden = !shown }
      if shown { made = true }
    }
    private var made = false
    private var noted = false
    private var dotted = false

    override func updateConfiguration(using state: UICellConfigurationState) {
      if state.isEditing || selecting {
        selecting = true
        if shade.superview == nil {
          contentView.insertSubview(shade, aboveSubview: picture)
        }
        shade.layer.cornerRadius = picture.layer.cornerRadius
        shade.backgroundColor = .black.withAlphaComponent(0.3)
        shade.isHidden = !state.isEditing || !state.isSelected
        tick.image = state.isSelected ? Self.ticked : Self.empty
        tick.sizeToFit()
        tick.isHidden = !state.isEditing
        setNeedsLayout()
      }
      picture.alpha = state.isHighlighted && !state.isEditing ? 0.8 : 1
      accessibilityTraits = state.isEditing && state.isSelected ? [.image, .button, .selected] : [.image, .button]
      if let row {
        row.isUserInteractionEnabled = !state.isEditing
        row.alpha = state.isEditing ? 0.4 : 1
        picture.accessibilityTraits = accessibilityTraits
      }
    }
    private var selecting = false

    override func layoutSubviews() {
      super.layoutSubviews()
      var bounds = contentView.bounds
      row?.frame = CGRect(x: 0, y: bounds.maxY - foot, width: bounds.width, height: foot)
      bounds.size.height -= foot
      picture.frame = bounds
      let edge = 6.0
      if made {
        mark.frame.origin = CGPoint(x: edge, y: bounds.maxY - mark.bounds.height - edge)
        length.frame.origin = CGPoint(x: bounds.maxX - length.bounds.width - edge, y: bounds.maxY - length.bounds.height - edge)
        pile.frame.origin = CGPoint(x: bounds.maxX - pile.bounds.width - edge, y: edge)
      }
      if selecting {
        shade.frame = bounds
        tick.frame.origin = CGPoint(x: bounds.maxX - tick.bounds.width - edge, y: bounds.maxY - tick.bounds.height - edge)
        if made, !length.isHidden, !tick.isHidden { length.frame.origin.y = edge }
      }
      if dotted {
        let beside = [made && !pile.isHidden ? pile.frame.minX : nil, made && !length.isHidden && length.frame.minY <= edge ? length.frame.minX : nil]
        fresh.frame.origin = CGPoint(x: (beside.compactMap { $0 }.min() ?? bounds.maxX) - fresh.bounds.width - edge, y: edge + 2)
      }
      if noted {
        // Each stops short of what shares its edge.
        let foot = [made && !length.isHidden && length.frame.minY > edge ? length.frame.minX : nil, selecting && !tick.isHidden ? tick.frame.minX : nil]
        let head = [dotted && !fresh.isHidden ? fresh.frame.minX : nil, made && !pile.isHidden ? pile.frame.minX : nil, made && !length.isHidden && length.frame.minY <= edge ? length.frame.minX : nil]
        func fit(_ view: UILabel, before others: [CGFloat?]) {
          view.frame.size.width = min(view.bounds.width, max(0, (others.compactMap { $0 }.min() ?? bounds.maxX) - edge * 2))
        }
        fit(note, before: foot)
        fit(day, before: head)
        note.frame.origin = CGPoint(x: edge, y: bounds.maxY - note.bounds.height - edge)
        day.frame.origin = CGPoint(x: edge, y: edge)
        if made, !mark.isHidden, !note.isHidden { mark.frame.origin.y = note.frame.minY - mark.bounds.height - 3 }
      }
    }
  }
#endif
