#if os(macOS)
  import StudioKit
  import SwiftUI

  extension StepList: NSViewRepresentable {
    func makeNSView(context: Context) -> NSScrollView { context.coordinator.make() }
    func updateNSView(_ view: NSScrollView, context: Context) { context.coordinator.update(to: self) }
  }

  extension StepListCoordinator: NSCollectionViewDelegate, NSCollectionViewPrefetching {
    func make() -> NSScrollView {
      view.collectionViewLayout = layout
      view.backgroundColors = [.clear]
      view.isSelectable = true
      view.delegate = self
      view.prefetchDataSource = self
      view.setDraggingSourceOperationMask(.copy, forLocal: false)
      view.register(PartItem<StepHeading>.self, forItemWithIdentifier: .heading)
      view.register(PartItem<StepActions>.self, forItemWithIdentifier: .actions)
      view.register(PartItem<StepNexts>.self, forItemWithIdentifier: .nexts)
      view.register(StepTile.self, forItemWithIdentifier: .picture)
      view.register(WaitingItem.self, forItemWithIdentifier: .waiting)
      view.setAccessibilityIdentifier("steps")
      view.clicked = { [weak self] path, _ in self?.click(path) }
      view.asked = { [weak self] path in
        guard let self, case .picture = source.itemIdentifier(for: path), let item = item(source.itemIdentifier(for: path)) else { return nil }
        return MenuGroup.menu(menu(item)) { [weak self] in self?.share($0, from: path) }
      }
      source = NSCollectionViewDiffableDataSource(collectionView: view) { [weak self] view, path, part in
        let name: NSUserInterfaceItemIdentifier =
          switch part {
          case .heading: .heading
          case .actions: .actions
          case .nexts: .nexts
          case .picture: .picture
          case .waiting: .waiting
          }
        let item = view.makeItem(withIdentifier: name, for: path)
        self?.fill(item, with: part, at: path)
        return item
      }
      scroll.documentView = view
      scroll.hasVerticalScroller = true
      scroll.drawsBackground = false
      scroll.automaticallyAdjustsContentInsets = false
      scroll.contentView.postsBoundsChangedNotifications = true
      scroll.postsFrameChangedNotifications = true
      let centre = NotificationCenter.default
      centre.addObserver(self, selector: #selector(moved), name: NSView.boundsDidChangeNotification, object: scroll.contentView)
      centre.addObserver(self, selector: #selector(resized), name: NSView.frameDidChangeNotification, object: scroll)
      centre.addObserver(self, selector: #selector(began), name: NSScrollView.willStartLiveScrollNotification, object: scroll)
      centre.addObserver(self, selector: #selector(ended), name: NSScrollView.didEndLiveScrollNotification, object: scroll)
      return scroll
    }

    @objc private func moved() { scrolled() }
    @objc private func began() { moving = true }
    @objc private func ended() { moving = false }
    @objc private func resized() { arrange() }

    private func fill(_ cell: NSCollectionViewItem, with part: StepPart, at path: IndexPath) {
      if let cell = cell as? PartItem<StepHeading> {
        show(part, in: cell.part)
      } else if let cell = cell as? PartItem<StepActions> {
        show(part, in: cell.part)
      } else if let cell = cell as? PartItem<StepNexts> {
        show(part, in: cell.part)
      } else if let cell = cell as? StepTile, let item = item(part) {
        cell.show(item, pixels: pixels(size(at: path)), session: list.session, selecting: false, look: look, size: size(at: path))
        cell.offer(item, animate: list.animates && item.kind == "image" ? list.does.animate : nil)
      } else if let cell = cell as? WaitingItem {
        cell.show(waiting(part, size: size(at: path)), list.session)
      }
    }

    // MARK: The view, as the arranging sees it

    var room: Double { scroll.bounds.width - scroll.contentInsets.left - scroll.contentInsets.right }
    var scale: Double { Double(view.window?.backingScaleFactor ?? 2) }
    var still: Bool { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }
    var start: Double { scroll.contentInsets.top }
    var edge: Double { scroll.contentInsets.left }
    var held: Bool { false }
    var window: Double { scroll.bounds.height - scroll.contentInsets.top - scroll.contentInsets.bottom }
    var top: Double {
      get { scroll.contentView.bounds.minY + scroll.contentInsets.top }
      set {
        let next = min(newValue, max(0, layout.now.height - window))
        guard abs(top - next) > 0.1 else { return }
        move(to: next)
        scroll.reflectScrolledClipView(scroll.contentView)
      }
    }

    func move(to top: Double) { scroll.contentView.setBoundsOrigin(CGPoint(x: -edge, y: top - start)) }

    func inset(_ edges: EdgeInsets) -> Bool {
      let insets = NSEdgeInsets(top: edges.top, left: edges.leading, bottom: edges.bottom, right: edges.trailing)
      guard !NSEdgeInsetsEqual(scroll.contentInsets, insets) else { return false }
      scroll.contentInsets = insets
      return true
    }

    func relay(animated: Bool) {
      layout.invalidateLayout()
      NSAnimationContext.runAnimationGroup {
        $0.duration = animated ? 0.2 : 0
        $0.allowsImplicitAnimation = animated
        view.layoutSubtreeIfNeeded()
      }
    }

    func settleLayout() { view.layoutSubtreeIfNeeded() }

    func refill() {
      for path in view.indexPathsForVisibleItems() {
        if let part = source.itemIdentifier(for: path), let cell = view.item(at: path) { fill(cell, with: part, at: path) }
      }
    }

    func seek() {
      guard !still, abs(top - newest) > 1 else {
        top = newest
        return scrolled()
      }
      seeking = true
      NSAnimationContext.runAnimationGroup {
        $0.duration = 0.3
        scroll.contentView.animator().setBoundsOrigin(CGPoint(x: -edge, y: newest - start))
      } completionHandler: { [weak self] in
        MainActor.assumeIsolated {
          guard let self else { return }
          self.top = self.newest
          self.seeking = false
          self.scrolled()
        }
      }
    }

    // MARK: Pointer

    private func click(_ path: IndexPath) {
      view.deselectAll(nil)
      guard let part = source.itemIdentifier(for: path) else { return }
      if case .heading = part {
        toggle(part)
      } else if case .picture = part, let item = item(part) {
        list.does.open(item)
      }
    }

    private func share(_ file: MediaFile, from path: IndexPath) {
      guard let tile = view.item(at: path)?.view else { return }
      Task {
        await list.session.perform {
          let url = try await file.fetch()
          NSSharingServicePicker(items: [url]).show(relativeTo: tile.bounds, of: tile, preferredEdge: .minY)
        }
      }
    }

    func collectionView(_ view: NSCollectionView, pasteboardWriterForItemAt path: IndexPath) -> (any NSPasteboardWriting)? {
      guard case .picture = source.itemIdentifier(for: path), let item = item(source.itemIdentifier(for: path)) else { return nil }
      return DraggedItem(MediaFile(item: item, client: list.session.account.client))
    }

    func collectionView(_ view: NSCollectionView, prefetchItemsAt paths: [IndexPath]) { prefetch(paths) }
  }

  extension NSUserInterfaceItemIdentifier {
    fileprivate static let heading = Self("heading"), actions = Self("actions"), nexts = Self("nexts"), picture = Self("picture"),
      waiting = Self("waiting")
  }

  /// A cell already given its size, which AppKit otherwise works out again as each one scrolls in.
  private class SizedItem: NSCollectionViewItem {
    override func preferredLayoutAttributesFitting(_ given: NSCollectionViewLayoutAttributes) -> NSCollectionViewLayoutAttributes { given }
  }

  private final class PartItem<Part: NSView>: SizedItem {
    var part: Part { view as! Part }
    override func loadView() { view = Part(frame: .zero) }
  }

  private final class WaitingItem: SizedItem {
    override func loadView() { view = NSHostingView(rootView: AnyView(EmptyView())) }

    func show(_ tile: WaitingTile?, _ session: Session) {
      (view as! NSHostingView<AnyView>).rootView = AnyView(tile.environment(session))
    }
  }

  /// A picture's tile with Animate on it.
  private final class StepTile: TileItem {
    private var animate: AnimateButton?

    override func preferredLayoutAttributesFitting(_ given: NSCollectionViewLayoutAttributes) -> NSCollectionViewLayoutAttributes { given }

    func offer(_ item: StoreMedia, animate run: ((StoreMedia) -> Void)?) {
      if run != nil, animate == nil {
        let button = AnimateButton()
        view.addSubview(button)
        animate = button
      }
      animate?.isHidden = run == nil
      animate?.run = { run?(item) }
      if view.alphaValue != (item.disliked ? 0.4 : 1) { view.alphaValue = item.disliked ? 0.4 : 1 }
    }
  }

  /// Animate over a picture's corner: one drawn symbol, as a system button for each tile takes several
  /// milliseconds to make.
  private final class AnimateButton: NSView {
    var run: () -> Void = {}

    private static let symbol: NSImage = {
      let size = NSSize(width: 34, height: 34)
      return NSImage(size: size, flipped: false) { _ in
        let look = NSImage.SymbolConfiguration(textStyle: .title3).applying(NSImage.SymbolConfiguration(paletteColors: [.white]))
        guard let film = NSImage(systemSymbolName: "film", accessibilityDescription: nil)?.withSymbolConfiguration(look) else { return false }
        let shadow = NSShadow()
        shadow.shadowColor = .black.withAlphaComponent(0.7)
        shadow.shadowBlurRadius = 2
        shadow.set()
        film.draw(at: CGPoint(x: (size.width - film.size.width) / 2, y: (size.height - film.size.height) / 2), from: .zero, operation: .sourceOver, fraction: 1)
        return true
      }
    }()

    init() {
      super.init(frame: CGRect(x: 0, y: 0, width: 34, height: 34))
      wantsLayer = true
      layerContentsRedrawPolicy = .never
      layer?.contents = Self.symbol
      toolTip = "Animate"
      setAccessibilityElement(true)
      setAccessibilityRole(.button)
      setAccessibilityLabel("Animate")
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    override func mouseDown(with event: NSEvent) { alphaValue = 0.5 }

    override func mouseUp(with event: NSEvent) {
      alphaValue = 1
      if bounds.contains(convert(event.locationInWindow, from: nil)) { run() }
    }

    override func accessibilityPerformPress() -> Bool {
      run()
      return true
    }
  }
#endif
