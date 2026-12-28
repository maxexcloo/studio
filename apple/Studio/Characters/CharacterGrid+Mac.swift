#if os(macOS)
  import StudioKit
  import SwiftUI

  /// The characters in the system's own collection view, which reuses a few cards however many there are.
  struct CharacterGrid<Actions: View>: NSViewRepresentable {
    @Environment(Session.self) private var session
    let characters: [StoreCharacter]
    let chosen: Int?
    let tint: Color
    let tap: (StoreCharacter) -> Void
    let delete: (StoreCharacter) -> Void
    @ViewBuilder let menu: (StoreCharacter) -> Actions

    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeNSView(context: Context) -> NSScrollView { context.coordinator.make() }
    func updateNSView(_ view: NSScrollView, context: Context) { context.coordinator.update(to: self) }
    /// Otherwise it is measured afresh as each row scrolls in.
    func sizeThatFits(_ proposal: ProposedViewSize, nsView: NSScrollView, context: Context) -> CGSize? {
      proposal.replacingUnspecifiedDimensions()
    }

    final class Coordinator: NSObject, NSCollectionViewDataSource, NSCollectionViewDelegate, NSCollectionViewPrefetching {
      private var grid: CharacterGrid
      private let view = CardsView()
      private var shown: [StoreCharacter] = []
      private var tint: NSColor
      private var ahead: [IndexPath: Task<Void, Never>] = [:]

      init(_ grid: CharacterGrid) {
        self.grid = grid
        tint = NSColor(grid.tint)
      }

      func make() -> NSScrollView {
        view.collectionViewLayout = CardsLayout()
        view.backgroundColors = [.clear]
        (view.dataSource, view.delegate, view.prefetchDataSource) = (self, self, self)
        view.register(CardItem.self, forItemWithIdentifier: CardItem.id)
        view.tapped = { [weak self] in self?.character($0).map { self?.grid.tap($0) } }
        view.moved = { [weak self] in self?.move($0) }
        view.removed = { [weak self] in
          guard let self, let chosen = shown.first(where: { $0.id == self.grid.chosen }) else { return }
          grid.delete(chosen)
        }
        view.asked = { [weak self] path in
          guard let self, let character = character(path) else { return nil }
          return NSHostingMenu(rootView: grid.menu(character).environment(grid.session))
        }
        let scroll = NSScrollView()
        scroll.documentView = view
        scroll.hasVerticalScroller = true
        scroll.drawsBackground = false
        return scroll
      }

      func update(to grid: CharacterGrid) {
        if grid.tint != self.grid.tint { tint = NSColor(grid.tint) }
        self.grid = grid
        if shown != grid.characters {
          shown = grid.characters
          view.reloadData()
        } else {
          for path in view.indexPathsForVisibleItems() {
            if let item = view.item(at: path) as? CardItem { fill(item, path) }
          }
        }
      }

      /// Chooses the character so many places on, or opens the one chosen where that is none.
      private func move(_ by: Int) {
        guard let now = shown.firstIndex(where: { $0.id == grid.chosen }) else { return }
        let next = now + by
        guard shown.indices.contains(next) else { return }
        grid.tap(shown[next])
        guard let card = view.layoutAttributesForItem(at: IndexPath(item: next, section: 0)) else { return }
        // Clear of the bar under it.
        view.scrollToVisible(CGRect(x: 0, y: card.frame.minY - 16, width: 1, height: card.frame.height + 104))
      }

      private func character(_ path: IndexPath) -> StoreCharacter? {
        shown.indices.contains(path.item) ? shown[path.item] : nil
      }

      private func fill(_ item: CardItem, _ path: IndexPath) {
        guard let character = character(path) else { return }
        item.show(character, chosen: character.id == grid.chosen, tint: tint, images: grid.session.account.images) {
          [weak self] in self?.grid.tap(character)
        }
      }

      func collectionView(_ view: NSCollectionView, numberOfItemsInSection section: Int) -> Int { shown.count }

      func collectionView(_ view: NSCollectionView, itemForRepresentedObjectAt path: IndexPath) -> NSCollectionViewItem {
        let item = view.makeItem(withIdentifier: CardItem.id, for: path)
        if let item = item as? CardItem { fill(item, path) }
        return item
      }

      func collectionView(_ view: NSCollectionView, prefetchItemsAt paths: [IndexPath]) {
        guard let first = paths.first else { return }
        let scale = view.window?.backingScaleFactor ?? 2
        let requests = paths.compactMap(character).compactMap { CardView.request($0, scale) }
        let images = grid.session.account.images
        ahead[first] = Task { [weak self] in
          await images.prefetch(requests)
          self?.ahead[first] = nil
        }
      }

      func collectionView(_ view: NSCollectionView, cancelPrefetchingForItemsAt paths: [IndexPath]) {
        for path in paths { ahead.removeValue(forKey: path)?.cancel() }
      }
    }
  }

  private final class CardsView: NSCollectionView {
    var tapped: (IndexPath) -> Void = { _ in }
    var moved: (Int) -> Void = { _ in }
    var removed: () -> Void = {}
    var asked: (IndexPath) -> NSMenu? = { _ in nil }

    override var acceptsFirstResponder: Bool { true }

    override func viewDidMoveToWindow() {
      super.viewDidMoveToWindow()
      if let window, window.firstResponder === window { window.makeFirstResponder(self) }
    }

    /// Arrows choose another card, and Return opens the one chosen or Delete asks to delete it.
    override func keyDown(with event: NSEvent) {
      let row = (collectionViewLayout as? CardsLayout)?.columns ?? 1
      guard event.modifierFlags.isDisjoint(with: [.command, .control, .option]) else { return super.keyDown(with: event) }
      switch event.specialKey {
      case .leftArrow: moved(-1)
      case .rightArrow: moved(1)
      case .upArrow: moved(-row)
      case .downArrow: moved(row)
      case .carriageReturn, .enter: moved(0)
      case .delete, .backspace, .deleteForward: removed()
      default: super.keyDown(with: event)
      }
    }

    override func mouseUp(with event: NSEvent) {
      super.mouseUp(with: event)
      window?.makeFirstResponder(self)
      if let path = indexPathForItem(at: convert(event.locationInWindow, from: nil)) { tapped(path) }
    }

    override func viewDidChangeBackingProperties() {
      super.viewDidChangeBackingProperties()
      ImagePipeline.screen = window?.screen?.colorSpace?.cgColorSpace ?? ImagePipeline.screen
    }

    override func menu(for event: NSEvent) -> NSMenu? {
      indexPathForItem(at: convert(event.locationInWindow, from: nil)).flatMap(asked)
    }
  }

  /// As many columns as fit, from the leading edge.
  private final class CardsLayout: NSCollectionViewFlowLayout {
    static let words = 58.0
    private(set) var columns = 1

    override func prepare() {
      let gap = 16.0
      let width = (collectionView?.enclosingScrollView?.contentView.bounds.width ?? 0) - gap * 2
      let columns = max(2, ((width + gap) / (164 + gap)).rounded(.down))
      let side = max(80, ((width - gap * (columns - 1)) / columns).rounded(.down))
      self.columns = Int(columns)
      (minimumInteritemSpacing, minimumLineSpacing) = (gap, 20)
      sectionInset = NSEdgeInsets(top: gap, left: gap, bottom: 88, right: gap)
      itemSize = CGSize(width: side, height: (side * 4 / 3).rounded() + Self.words)
      super.prepare()
    }

    override func shouldInvalidateLayout(forBoundsChange bounds: NSRect) -> Bool { bounds.width != collectionView?.bounds.width }
  }

  private final class CardItem: NSCollectionViewItem {
    static let id = NSUserInterfaceItemIdentifier("character")
    private var card: CardView { view as! CardView }

    override func loadView() { view = CardView() }

    func show(_ character: StoreCharacter, chosen: Bool, tint: NSColor, images: ImagePipeline, press: @escaping () -> Void) {
      card.show(character, chosen: chosen, tint: tint, images: images)
      card.press = press
    }
  }

  private final class CardView: NSView {
    var press: () -> Void = {}
    private let picture = NSView()
    private let symbol = NSImageView()
    private let name = NSTextField(labelWithString: "")
    private let about = NSTextField(wrappingLabelWithString: "")
    private var shown: ImageRequest?
    private var loading: Task<Void, Never>?

    init() {
      super.init(frame: .zero)
      picture.wantsLayer = true
      picture.layerContentsRedrawPolicy = .never
      picture.layer?.cornerRadius = 16
      picture.layer?.masksToBounds = true
      picture.layer?.contentsGravity = .resizeAspectFill
      symbol.image = NSImage(systemSymbolName: "person.fill", accessibilityDescription: nil)
      symbol.symbolConfiguration = NSImage.SymbolConfiguration(textStyle: .title1)
      symbol.contentTintColor = .secondaryLabelColor
      name.font = .preferredFont(forTextStyle: .headline)
      name.lineBreakMode = .byTruncatingTail
      about.font = .preferredFont(forTextStyle: .caption1)
      about.textColor = .secondaryLabelColor
      about.maximumNumberOfLines = 2
      about.isSelectable = false
      about.cell?.truncatesLastVisibleLine = true
      for view in [picture, symbol, name, about] {
        view.setAccessibilityElement(false)
        addSubview(view)
      }
      setAccessibilityElement(true)
      setAccessibilityRole(.button)
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    override var isFlipped: Bool { true }
    override func accessibilityPerformPress() -> Bool { press(); return true }

    static func request(_ character: StoreCharacter, _ scale: CGFloat) -> ImageRequest? {
      let width = 240 * scale
      return character.portrait.map { ImageRequest(media: $0, .thumb, pixels: CGSize(width: width, height: width * 4 / 3)) }
    }

    func show(_ character: StoreCharacter, chosen: Bool, tint: NSColor, images: ImagePipeline) {
      name.stringValue = character.name
      about.stringValue = character.appearance
      picture.layer?.borderWidth = chosen ? 3 : 0
      picture.layer?.borderColor = tint.cgColor
      setAccessibilityLabel("\(character.name), \(character.appearance)")
      setAccessibilitySelected(chosen)
      setAccessibilityHelp(chosen ? "Opens the character." : "Chooses the character.")
      let request = Self.request(character, window?.backingScaleFactor ?? 2)
      symbol.isHidden = request != nil
      guard request != shown || request == nil else { return }
      loading?.cancel()
      shown = request
      let ready = request.flatMap(images.cached)
      picture.layer?.contents = ready
      picture.layer?.backgroundColor = ready == nil ? NSColor.quaternaryLabelColor.cgColor : nil
      guard let request, ready == nil else { return }
      loading = Task { [picture] in
        if let image = try? await images.image(request), !Task.isCancelled { picture.layer?.contents = image }
      }
    }

    override func layout() {
      super.layout()
      let tall = bounds.height - CardsLayout.words
      picture.frame = CGRect(x: 0, y: 0, width: bounds.width, height: tall)
      symbol.frame = picture.frame
      name.frame = CGRect(x: 0, y: tall + 6, width: bounds.width, height: 18)
      about.frame = CGRect(x: 0, y: tall + 26, width: bounds.width, height: 30)
    }
  }
#endif
