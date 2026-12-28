#if os(iOS)
  import UIKit

  /// Draws the web app's bar as a navigation bar's own title, buttons, segments and search.
  final class Bars {
    private var items: [String: (Host.Item, UIBarButtonItem)] = [:]
    private var segments: UISegmentedControl?
    private var shown: Host.Segments?
    private var searching: UISearchController?
    private var create: UIBarButtonItem?

    func draw(_ state: Host.State, on bar: UINavigationItem, page: StudioPage, creates: Bool, search delegate: any UISearchBarDelegate) {
      let root = state.stack.isEmpty
      var leading: [UIBarButtonItem] = []
      var trailing: [UIBarButtonItem] = []
      var kept: [String: (Host.Item, UIBarButtonItem)] = [:]
      for item in state.items {
        // A level's own bar has room for what it does alone.
        if !root, item.role == .account || item.role == .activity { continue }
        // Nothing to filter or sort yet.
        if item.disabled == true, item.role == nil { continue }
        let made = button(item, page: page)
        kept[item.id] = (item, made)
        if item.role == .account { leading.append(made) } else { trailing.append(made) }
      }
      items = kept
      if bar.leftBarButtonItems ?? [] != leading { bar.leftBarButtonItems = leading }
      bar.leftItemsSupplementBackButton = true
      var right = Array(trailing.reversed())
      if creates {
        let made = create ?? UIBarButtonItem(primaryAction: UIAction(title: "Create", image: UIImage(systemName: "plus")) { _ in page.open("/create") })
        made.style = .prominent
        create = made
        right.insert(made, at: 0)
      }
      if bar.rightBarButtonItems ?? [] != right { bar.rightBarButtonItems = right }

      // The tab already names its first level, whose buttons need the room.
      let title = root ? "" : state.title
      if bar.title != title { bar.title = title }
      let subtitle = root ? nil : state.subtitle
      if bar.subtitle != subtitle { bar.subtitle = subtitle }
      if let menu = state.titleMenu {
        bar.titleMenuProvider = { _ in UIMenu(children: [Menus.deferred(menu, page: page)]) }
      } else {
        bar.titleMenuProvider = nil
      }
      draw(state.segments, on: bar, page: page)
      draw(state.search, on: bar, delegate: delegate)
    }

    private func draw(_ next: Host.Segments?, on bar: UINavigationItem, page: StudioPage) {
      guard let next else {
        (bar.titleView, segments, shown) = (nil, nil, nil)
        return
      }
      if shown?.options != next.options {
        let control = UISegmentedControl(
          items: next.options.map { option in
            UIAction(title: option.label) { _ in page.press(option.id) }
          }.map(\.self))
        segments = control
        bar.titleView = control
      }
      shown = next
      segments?.selectedSegmentIndex = next.options.firstIndex { $0.id == next.value } ?? UISegmentedControl.noSegment
    }

    private func draw(_ next: Host.Search?, on bar: UINavigationItem, delegate: any UISearchBarDelegate) {
      guard let next else {
        if searching?.isActive == true { searching?.isActive = false }
        (bar.searchController, searching) = (nil, nil)
        return
      }
      if searching == nil {
        let made = UISearchController(searchResultsController: nil)
        made.obscuresBackgroundDuringPresentation = false
        made.hidesNavigationBarDuringPresentation = false
        made.searchBar.delegate = delegate
        made.searchBar.autocapitalizationType = .none
        searching = made
        bar.preferredSearchBarPlacement = .integratedButton
        bar.searchController = made
      }
      searching?.searchBar.placeholder = next.label
      if searching?.searchBar.searchTextField.isFirstResponder != true { searching?.searchBar.text = next.text }
    }

    private func button(_ item: Host.Item, page: StudioPage) -> UIBarButtonItem {
      let kept = items[item.id]
      if let kept, kept.0 == item { return kept.1 }
      let button = kept?.1 ?? UIBarButtonItem()
      let symbol = item.role == .account ? "person.crop.circle" : Standard.symbol(item.label) ?? item.symbol
      let image = item.role == .activity ? Self.activity(item) : symbol.flatMap { UIImage(systemName: $0) }
      button.image = image
      button.title = image == nil ? item.text ?? item.label : nil
      button.accessibilityLabel = item.label
      button.isEnabled = item.disabled != true
      button.isSelected = item.on == true
      button.tintColor = item.danger == true ? .systemRed : nil
      button.style = item.role == .primary ? .prominent : .plain
      button.badge = item.badge.map { UIBarButtonItem.Badge.string($0) }
      if let menu = item.menu {
        button.primaryAction = nil
        button.menu = UIMenu(children: [Menus.deferred(menu, page: page)])
        button.preferredMenuElementOrder = .fixed
      } else {
        button.menu = nil
        button.target = nil
        button.primaryAction = UIAction(title: button.title ?? "", image: image) { _ in page.press(item) }
      }
      return button
    }

    /// Activity's symbol, within how much of the work at hand is done.
    private static func activity(_ item: Host.Item) -> UIImage? {
      let symbol = UIImage(systemName: item.symbol ?? "list.bullet.rectangle")
      guard let progress = item.progress, let symbol else { return symbol }
      let size = CGSize(width: 28, height: 28)
      return UIGraphicsImageRenderer(size: size).image { context in
        let ring = CGRect(origin: .zero, size: size).insetBy(dx: 1.5, dy: 1.5)
        let line = context.cgContext
        line.setLineWidth(2.5)
        line.setLineCap(.round)
        line.setStrokeColor(UIColor.black.withAlphaComponent(0.2).cgColor)
        line.strokeEllipse(in: ring)
        line.setStrokeColor(UIColor.black.cgColor)
        line.addArc(
          center: CGPoint(x: ring.midX, y: ring.midY), radius: ring.width / 2, startAngle: -.pi / 2,
          endAngle: -.pi / 2 + .pi * 2 * progress, clockwise: false)
        line.strokePath()
        let mark = symbol.withConfiguration(UIImage.SymbolConfiguration(pointSize: 11, weight: .semibold))
        mark.draw(at: CGPoint(x: ring.midX - mark.size.width / 2, y: ring.midY - mark.size.height / 2))
      }.withRenderingMode(.alwaysTemplate)
    }
  }
#endif
