#if os(iOS)
  import StudioKit
  import SwiftUI

  extension StepList: UIViewRepresentable {
    func makeUIView(context: Context) -> UICollectionView { context.coordinator.make() }

    func updateUIView(_ view: UICollectionView, context: Context) {
      let coordinator = context.coordinator
      // The keyboard and a growing field move the steps along with them.
      if context.transaction.animation != nil {
        context.animate { coordinator.update(to: self) }
      } else {
        coordinator.update(to: self)
      }
    }
  }

  extension StepListCoordinator: UICollectionViewDelegate, UICollectionViewDragDelegate, UICollectionViewDataSourcePrefetching {
    func make() -> UICollectionView {
      let steps = StepsView(frame: .zero, collectionViewLayout: layout)
      steps.resized = { [weak self] in self?.arrange() }
      view = steps
      view.backgroundColor = .clear
      view.contentInsetAdjustmentBehavior = .never
      view.alwaysBounceVertical = true
      view.keyboardDismissMode = .interactive
      view.delegate = self
      view.dragDelegate = self
      view.prefetchDataSource = self
      view.accessibilityIdentifier = "steps"
      let heading = UICollectionView.CellRegistration<PartCell<StepHeading>, StepPart> { [weak self] cell, _, part in self?.fill(cell, with: part) }
      let actions = UICollectionView.CellRegistration<PartCell<StepActions>, StepPart> { [weak self] cell, _, part in self?.fill(cell, with: part) }
      let nexts = UICollectionView.CellRegistration<PartCell<StepNexts>, StepPart> { [weak self] cell, _, part in self?.fill(cell, with: part) }
      let picture = UICollectionView.CellRegistration<StepTile, StepPart> { [weak self] cell, _, part in self?.fill(cell, with: part) }
      let waiting = UICollectionView.CellRegistration<UICollectionViewCell, StepPart> { [weak self] cell, _, part in self?.fill(cell, with: part) }
      source = UICollectionViewDiffableDataSource(collectionView: view) { view, path, part in
        switch part {
        case .heading: view.dequeueConfiguredReusableCell(using: heading, for: path, item: part)
        case .actions: view.dequeueConfiguredReusableCell(using: actions, for: path, item: part)
        case .nexts: view.dequeueConfiguredReusableCell(using: nexts, for: path, item: part)
        case .picture: view.dequeueConfiguredReusableCell(using: picture, for: path, item: part)
        case .waiting: view.dequeueConfiguredReusableCell(using: waiting, for: path, item: part)
        }
      }
      return view
    }

    private func fill(_ cell: UICollectionViewCell, with part: StepPart) {
      if let cell = cell as? PartCell<StepHeading> {
        show(part, in: cell.part)
      } else if let cell = cell as? PartCell<StepActions> {
        show(part, in: cell.part)
      } else if let cell = cell as? PartCell<StepNexts> {
        show(part, in: cell.part)
      } else if let cell = cell as? StepTile, let item = item(part) {
        let at = layout.now.parts.firstIndex(of: part).map { size(at: IndexPath(item: $0, section: 0)) } ?? cell.bounds.size
        cell.show(item, pixels: pixels(at), images: list.session.account.images, look: look)
        cell.offer(item, animate: list.animates && item.kind == "image" ? list.does.animate : nil, menu: list.varies, next: list.does.next)
      } else if case .waiting = part {
        let session = list.session
        let at = layout.now.parts.firstIndex(of: part).map { size(at: IndexPath(item: $0, section: 0)) } ?? cell.bounds.size
        if let tile = waiting(part, size: at) {
          cell.contentConfiguration = UIHostingConfiguration { tile.environment(session) }.margins(.all, 0)
        }
      }
    }

    // MARK: The view, as the arranging sees it

    var room: Double { view.bounds.width - view.contentInset.left - view.contentInset.right }
    var scale: Double { view.traitCollection.displayScale }
    var still: Bool { UIAccessibility.isReduceMotionEnabled }
    var start: Double { view.contentInset.top }
    var edge: Double { view.contentInset.left }
    /// Whether a finger holds the steps, which then stay under it.
    var held: Bool { view.isTracking }
    var moving: Bool { view.isTracking || view.isDecelerating }
    /// The height of the steps in view between the bars.
    var window: Double { view.bounds.height - view.contentInset.top - view.contentInset.bottom }
    /// How far down the steps the top of the window is.
    var top: Double {
      get { view.contentOffset.y + view.contentInset.top }
      set {
        let next = min(newValue, max(0, layout.now.height - window))
        if abs(top - next) > 0.1 { move(to: next) }
      }
    }

    func move(to top: Double) { view.contentOffset.y = top - start }

    func inset(_ edges: EdgeInsets) -> Bool {
      let insets = UIEdgeInsets(top: edges.top, left: edges.leading, bottom: edges.bottom, right: edges.trailing)
      guard view.contentInset != insets else { return false }
      view.contentInset = insets
      view.verticalScrollIndicatorInsets = UIEdgeInsets(top: insets.top, left: 0, bottom: insets.bottom, right: 0)
      return true
    }

    func relay(animated: Bool) {
      layout.invalidateLayout()
      if animated {
        UIView.animate(springDuration: 0.3, bounce: 0) { view.layoutIfNeeded() }
      } else {
        view.layoutIfNeeded()
      }
    }

    func settleLayout() { view.layoutIfNeeded() }

    func refill() {
      for path in view.indexPathsForVisibleItems {
        if let part = source.itemIdentifier(for: path), let cell = view.cellForItem(at: path) { fill(cell, with: part) }
      }
    }

    func seek() {
      seeking = !still
      view.setContentOffset(CGPoint(x: -edge, y: newest - start), animated: !still)
      if abs(view.contentOffset.y - (newest - start)) < 1 { seeking = false }
      scrolled()
    }

    func scrollViewDidScroll(_ view: UIScrollView) { scrolled() }

    func scrollViewWillBeginDragging(_ view: UIScrollView) { seeking = false }

    func scrollViewDidEndScrollingAnimation(_ scroll: UIScrollView) {
      guard seeking else { return }
      // A step added as it scrolled is further down than it set out for.
      if abs(top - newest) > 1 { return seek() }
      seeking = false
      scrolled()
    }

    // MARK: Touch

    func collectionView(_ view: UICollectionView, shouldHighlightItemAt path: IndexPath) -> Bool {
      switch source.itemIdentifier(for: path) {
      case .picture, .heading: true
      default: false
      }
    }

    // Before the tap lands, so the viewer has a tile to open out of.
    func collectionView(_ view: UICollectionView, didHighlightItemAt path: IndexPath) {
      if item(source.itemIdentifier(for: path)) != nil { mark() }
    }

    func collectionView(_ view: UICollectionView, didSelectItemAt path: IndexPath) {
      view.deselectItem(at: path, animated: false)
      guard let part = source.itemIdentifier(for: path) else { return }
      if case .heading = part { toggle(part) } else if case .picture = part, let item = item(part) { list.does.open(item) }
    }

    func collectionView(
      _ view: UICollectionView, contextMenuConfigurationForItemsAt paths: [IndexPath], point: CGPoint
    ) -> UIContextMenuConfiguration? {
      guard let path = paths.first, case .picture = source.itemIdentifier(for: path), let item = item(source.itemIdentifier(for: path))
      else { return nil }
      return UIContextMenuConfiguration(actionProvider: { [weak self] _ in
        guard let self else { return nil }
        return MenuGroup.menu(menu(item)) { [weak self] in self?.share($0, from: path) }
      })
    }

    private func share(_ file: MediaFile, from path: IndexPath) {
      let sheet = UIActivityViewController(activityItemsConfiguration: UIActivityItemsConfiguration(itemProviders: [file.provider]))
      sheet.popoverPresentationController?.sourceView = view.cellForItem(at: path) ?? view
      var top = view.window?.rootViewController
      while let next = top?.presentedViewController { top = next }
      top?.present(sheet, animated: true)
    }

    func collectionView(_ view: UICollectionView, itemsForBeginning session: UIDragSession, at path: IndexPath) -> [UIDragItem] {
      guard case .picture = source.itemIdentifier(for: path), let item = item(source.itemIdentifier(for: path)) else { return [] }
      return [UIDragItem(itemProvider: MediaFile(item: item, client: list.session.account.client).provider)]
    }

    func collectionView(_ view: UICollectionView, prefetchItemsAt paths: [IndexPath]) { prefetch(paths) }
  }

  /// Tells of its own size, as a turn or a sidebar changes it.
  private final class StepsView: UICollectionView {
    var resized: () -> Void = {}
    private var width = 0.0

    override func layoutSubviews() {
      super.layoutSubviews()
      guard bounds.width != width else { return }
      width = bounds.width
      resized()
    }
  }

  private final class PartCell<Part: UIView>: UICollectionViewCell {
    let part = Part(frame: .zero)

    override init(frame: CGRect) {
      super.init(frame: frame)
      part.frame = contentView.bounds
      part.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      contentView.addSubview(part)
    }

    required init?(coder: NSCoder) { fatalError("made in code") }
  }

  /// A picture's tile with Animate on it.
  private final class StepTile: TileCell {
    private lazy var animate: UIButton = {
      var look = UIButton.Configuration.plain()
      look.image = UIImage(systemName: "film", withConfiguration: UIImage.SymbolConfiguration(pointSize: 15, weight: .medium))
      look.baseForegroundColor = .white
      let button = UIButton(configuration: look, primaryAction: UIAction { [unowned self] _ in animated() })
      button.isPointerInteractionEnabled = true
      button.layer.shadowOpacity = 0.7
      button.layer.shadowRadius = 2
      button.layer.shadowOffset = CGSize(width: 0, height: 0.5)
      button.layer.shouldRasterize = true
      button.layer.rasterizationScale = traitCollection.displayScale
      contentView.addSubview(button)
      return button
    }()
    private var animated: () -> Void = {}
    private var made = false

    func offer(_ item: StoreMedia, animate run: ((StoreMedia) -> Void)?, menu varies: Bool, next: @escaping (StepNext, StoreMedia?, String) -> Void) {
      if run != nil || made {
        made = true
        animate.isHidden = run == nil
      }
      animated = { run?(item) }
      contentView.alpha = item.disliked ? 0.4 : 1
      var actions: [UIAccessibilityCustomAction] = []
      func add(_ name: String, _ run: @escaping () -> Void) {
        actions.append(UIAccessibilityCustomAction(name: name) { _ in run(); return true })
      }
      if let run { add("Animate") { run(item) } }
      if item.iterates {
        if varies { add("Vary") { next(.vary, item, item.prompt) } }
        add("Edit Prompt") { next(.edit, item, item.prompt) }
        add("Continue From Here") { next(.branch, item, item.prompt) }
      }
      accessibilityCustomActions = actions
    }

    override func layoutSubviews() {
      super.layoutSubviews()
      if made {
        contentView.bringSubviewToFront(animate)
        animate.frame = CGRect(x: 0, y: 0, width: 44, height: 44)
      }
    }
  }
#endif
