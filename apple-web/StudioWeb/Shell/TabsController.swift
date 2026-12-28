#if os(iOS)
  import StudioKit
  import SwiftUI
  import WebKit

  struct Tabs: UIViewControllerRepresentable {
    let page: StudioPage
    func makeUIViewController(context: Context) -> TabsController { TabsController(page: page) }
    func updateUIViewController(_ controller: TabsController, context: Context) {}
  }

  /// The system's tabs around Studio's one page, which moves into whichever tab and level shows. The
  /// page says where it is; a tab, a push and a swipe back each slide a picture of it as it was while
  /// it draws where it is going.
  final class TabsController: UITabBarController, UITabBarControllerDelegate, UINavigationControllerDelegate, UIContextMenuInteractionDelegate, PageShell {
    private static let create = "create"
    let page: StudioPage
    private(set) var state: Host.State
    /// Runs once the page has drawn where it last said it was.
    private var drawn: (() -> Void)?
    private var overdue: DispatchWorkItem?
    /// Set while the app itself opens a level or tab, which the page follows rather than leads.
    private var levels: [String: [String]] = [:]
    private var notice: NoticeView?
    private var tabsHeight: CGFloat = 83
    private lazy var tick = UISelectionFeedbackGenerator(view: view)
    private lazy var outcome = UINotificationFeedbackGenerator(view: view)

    init(page: StudioPage) {
      self.page = page
      state = page.state
      super.init(nibName: nil, bundle: nil)
      page.shell = self
      delegate = self
      mode = .tabBar
      build(state.places)
    }

    required init?(coder: NSCoder) { fatalError() }

    /// Its view loads before its tabs are made, so what shows first takes the page as it arrives.
    override func viewIsAppearing(_ animated: Bool) {
      super.viewIsAppearing(animated)
      guard page.view.superview == nil else { return }
      view.backgroundColor = page.look.background
      build(state.places)
      registerForTraitChanges([UITraitHorizontalSizeClass.self]) { (self: Self, _) in self.build(self.state.places) }
      selectedTab = tab(state.place) ?? tabs.first
      top?.take(page.view)
      settle(state)
      top?.show(state)
      place()
      watch()
      page.view.addInteraction(UIContextMenuInteraction(delegate: self))
      #if DEBUG && targetEnvironment(simulator)
        Probe.listen(self)
      #endif
    }

    #if DEBUG && targetEnvironment(simulator)
      /// As a press on a tab does.
      func select(_ id: String) {
        guard let tab = tab(id) ?? tabs.first(where: { $0.identifier == id }) else { return }
        let last = selectedTab
        guard tabBarController(self, shouldSelectTab: tab) else { return }
        selectedTab = tab
        tabBarController(self, didSelectTab: tab, previousTab: last)
      }
    #endif

    override func viewDidLayoutSubviews() {
      super.viewDidLayoutSubviews()
      measure()
    }

    override var preferredStatusBarStyle: UIStatusBarStyle { state.cover == .viewer ? .lightContent : page.plain ? page.look.bar : .default }
    override var childForStatusBarStyle: UIViewController? { nil }

    // MARK: Tabs

    private func build(_ places: [String]) {
      // A narrow bar folds a sixth tab, Create, under More: Browse, which the account menu also opens, makes way.
      let narrow = traitCollection.horizontalSizeClass == .compact && places.count > 4
      let places = narrow ? places.filter { $0 != "browse" } : places
      let had = Dictionary(uniqueKeysWithValues: tabs.map { ($0.identifier, $0) })
      var list = places.map { id in
        had[id]
          ?? UITab(title: Host.Place.label(id), image: UIImage(systemName: Host.Place.symbol(id)), identifier: id) { [unowned self] _ in
            let stack = UINavigationController(rootViewController: PlaceController(shell: self, level: ""))
            stack.delegate = self
            return stack
          }
      }
      list.append(
        had[Self.create]
          ?? UITab(title: "Create", image: UIImage(systemName: "plus"), identifier: Self.create) { _ in UIViewController() })
      setTabs(list, animated: false)
      prominentTabIdentifier = Self.create
    }

    private func tab(_ place: String) -> UITab? { tabs.first { $0.identifier == place } }
    private var stack: UINavigationController? { selectedTab?.viewController as? UINavigationController }
    private var top: PlaceController? { stack?.topViewController as? PlaceController }

    func tabBarController(_ controller: UITabBarController, shouldSelectTab tab: UITab) -> Bool {
      if tab.identifier == Self.create {
        tick.selectionChanged()
        page.open("/create")
        return false
      }
      if tab == selectedTab {
        page.go(to: tab.identifier)
        return true
      }
      // The tab shows as it was left while the page draws what it holds now.
      top?.hold()
      return true
    }

    func tabBarController(_ controller: UITabBarController, didSelectTab tab: UITab, previousTab: UITab?) {
      guard tab.identifier != state.place else { return }
      tick.selectionChanged()
      top?.take(page.view, covered: true)
      wait { [weak self] in self?.top?.uncover() }
      page.go(to: tab.identifier)
      measure()
    }

    // MARK: What the page says

    func show(_ next: Host.State) {
      let last = state
      state = next
      if next.places != last.places { build(next.places) }
      for tab in tabs { tab.badgeValue = next.badges[tab.identifier].map { $0 > 0 ? "\($0)" : nil } ?? nil }
      if next.place != selectedTab?.identifier, let tab = tab(next.place) {
        // The page moved on by itself, as a swipe or a link does.
        top?.hold()
        selectedTab = tab
        top?.take(page.view)
        settle(next)
        place()
        wait { [weak self] in self?.top?.uncover() }
      } else {
        move(to: next)
      }
      top?.show(next)
      if next.cover != last.cover { cover(next.cover) }
      measure()
    }

    /// Lays the tab's levels out as the page has them, without moving anything.
    private func settle(_ next: Host.State) {
      guard let stack else { return }
      let have = stack.viewControllers.count - 1
      guard have != next.stack.count else { return }
      let root = stack.viewControllers[0]
      stack.setViewControllers([root] + next.stack.map { PlaceController(shell: self, level: $0) }, animated: false)
      top?.take(page.view)
    }

    private func move(to next: Host.State) {
      guard let stack else { return }
      let have = stack.viewControllers.compactMap { ($0 as? PlaceController)?.level }.filter { !$0.isEmpty }
      if have == next.stack { return place() }
      if have.count == next.stack.count {
        // The same depth, on something else.
        for (controller, level) in zip(stack.viewControllers.dropFirst(), next.stack) { (controller as? PlaceController)?.level = level }
        return place()
      }
      let from = top
      from?.hold()
      if next.stack.count > have.count {
        wait { [weak self] in
          guard let self else { return }
          let opened = next.stack.dropFirst(have.count).map { PlaceController(shell: self, level: $0) }
          opened.last?.show(state)
          opened.last?.take(page.view)
          stack.setViewControllers(stack.viewControllers + opened, animated: true)
          place()
        }
      } else {
        wait { [weak self] in
          guard let self, let to = stack.viewControllers[next.stack.count] as? PlaceController else { return }
          to.show(state)
          to.take(page.view)
          to.uncover()
          stack.popToViewController(to, animated: true)
          place()
        }
      }
    }

    /// Runs `then` once the page has drawn, or shortly after if it doesn't say so.
    private func wait(_ then: @escaping () -> Void) {
      overdue?.cancel()
      drawn = then
      let late = DispatchWorkItem { [weak self] in self?.painted() }
      overdue = late
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.25, execute: late)
    }

    func painted() {
      overdue?.cancel()
      let then = drawn
      drawn = nil
      then?()
    }

    /// Going back in the app's own bar or by a swipe: the page steps back beneath the picture of where it was.
    func navigationController(_ stack: UINavigationController, didShow controller: UIViewController, animated: Bool) {
      guard stack === self.stack, let shown = controller as? PlaceController else { return }
      guard stack.viewControllers.count - 1 < state.stack.count, drawn == nil, page.view.superview !== shown.view else { return }
      shown.take(page.view, covered: true)
      wait { [weak shown] in shown?.uncover() }
      page.back()
      place()
    }

    // MARK: Bars

    /// Without bars of the app's own: an older server's page has its own, and no page needs none.
    private var bare: Bool {
      if case .failed = page.phase { return true }
      return page.plain
    }

    private func place() {
      for tab in tabs { (tab.viewController as? UINavigationController)?.isNavigationBarHidden = bare }
      let hidden = bare || !(state.tabs && state.cover == .none && (stack?.viewControllers.count ?? 1) == 1)
      if isTabBarHidden != hidden { setTabBarHidden(hidden, animated: true) }
    }

    private func cover(_ cover: Host.Cover) {
      let bars = tabs.compactMap { ($0.viewController as? UINavigationController)?.navigationBar }
      let shows = cover == .none
      if shows { for bar in bars { bar.isHidden = false } }
      UIView.animate(withDuration: 0.18, delay: 0, options: [.beginFromCurrentState, .curveEaseOut]) {
        for bar in bars { bar.alpha = shows ? 1 : 0 }
      } completion: { [weak self] _ in
        // An iPad's glass buttons outlast their bar's fading.
        if self?.state.cover != Host.Cover.none { for bar in bars { bar.isHidden = true } }
      }
      setNeedsStatusBarAppearanceUpdate()
      place()
    }

    private func measure() {
      guard let stack, let window = view.window else { return }
      let bar = stack.navigationBar
      let top = bar.convert(bar.bounds, to: view).maxY
      // The bar's own place while it shows, whether or not it does now, so nothing in the page moves as it goes.
      if !isTabBarHidden, traitCollection.horizontalSizeClass == .compact { tabsHeight = tabBar.bounds.height }
      let foot = traitCollection.horizontalSizeClass == .compact ? max(tabsHeight, window.safeAreaInsets.bottom) : window.safeAreaInsets.bottom
      page.inset(top: top.rounded(), tabs: foot.rounded())
    }

    /// Keeps up with the page's colours and with whether it could be opened.
    private func watch() {
      withObservationTracking {
        _ = page.look
        _ = page.phase
        _ = page.plain
      } onChange: { [weak self] in
        Task { @MainActor in
          guard let self else { return }
          self.view.backgroundColor = self.page.look.background
          self.top?.stand(for: self.page)
          self.place()
          self.watch()
        }
      }
      top?.stand(for: page)
    }

    // MARK: Menus, questions and notices

    /// A menu can only be opened by a press, so an unseen button where the page's own is takes one.
    func menu(_ menu: Host.Menu) {
      guard view.window != nil else { return }
      let button = UIButton(frame: view.convert(menu.rect.cg, from: page.view))
      button.showsMenuAsPrimaryAction = true
      button.menu = Menus.menu(menu.rows, of: menu.id, page: page)
      button.preferredMenuElementOrder = .fixed
      button.isAccessibilityElement = false
      view.addSubview(button)
      anchor?.removeFromSuperview()
      anchor = button
      button.performPrimaryAction()
    }
    private weak var anchor: UIButton?

    // A hold lifts what it is on, as the page last said, and asks it for the menu as it opens.
    func contextMenuInteraction(
      _ interaction: UIContextMenuInteraction, configurationForMenuAtLocation location: CGPoint
    ) -> UIContextMenuConfiguration? {
      guard !page.plain, page.touch?.rect.cg.contains(location) == true else { return nil }
      return UIContextMenuConfiguration(actionProvider: { [weak page] _ in
        UIMenu(children: [Menus.held(page)])
      })
    }

    func contextMenuInteraction(
      _ interaction: UIContextMenuInteraction, configuration: UIContextMenuConfiguration, highlightPreviewForItemWithIdentifier id: any NSCopying
    ) -> UITargetedPreview? { lifted() }

    func contextMenuInteraction(
      _ interaction: UIContextMenuInteraction, configuration: UIContextMenuConfiguration, dismissalPreviewForItemWithIdentifier id: any NSCopying
    ) -> UITargetedPreview? { lifted() }

    private func lifted() -> UITargetedPreview? {
      guard let touch = page.touch else { return nil }
      let rect = touch.rect.cg.intersection(page.view.bounds)
      guard !rect.isEmpty, page.view.window != nil,
        let shot = page.view.resizableSnapshotView(from: rect, afterScreenUpdates: false, withCapInsets: .zero)
      else { return nil }
      let look = UIPreviewParameters()
      look.visiblePath = UIBezierPath(roundedRect: shot.bounds, cornerRadius: touch.radius)
      return UITargetedPreview(
        view: shot, parameters: look, target: UIPreviewTarget(container: page.view, center: CGPoint(x: rect.midX, y: rect.midY)))
    }

    func ask(_ question: Host.Question) async -> Bool {
      await withCheckedContinuation { reply in
        let alert = UIAlertController(
          title: question.title, message: question.message.isEmpty ? nil : question.message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in reply.resume(returning: false) })
        let action = UIAlertAction(title: question.action, style: question.danger ? .destructive : .default) { _ in
          reply.resume(returning: true)
        }
        alert.addAction(action)
        if !question.danger { alert.preferredAction = action }
        front.present(alert, animated: true)
      }
    }

    func answer(_ kind: StudioPage.Dialog, _ message: String, text: String) async -> String? {
      await withCheckedContinuation { reply in
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        if kind == .prompt { alert.addTextField { $0.text = text } }
        if kind != .alert { alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in reply.resume(returning: nil) }) }
        alert.addAction(
          UIAlertAction(title: "OK", style: .default) { [weak alert] _ in reply.resume(returning: alert?.textFields?.first?.text ?? "") })
        front.present(alert, animated: true)
      }
    }

    func save(_ file: URL) {
      let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
      sheet.popoverPresentationController?.sourceView = view
      sheet.popoverPresentationController?.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.maxY - 80, width: 1, height: 1)
      front.present(sheet, animated: true)
    }

    func note(_ note: Host.Notice) {
      if note.message.isEmpty {
        if notice?.id == note.id { notice?.leave() }
        return
      }
      if note.kind == "success" { outcome.notificationOccurred(.success) }
      if note.kind == "error" { outcome.notificationOccurred(.error) }
      if let notice, notice.id == note.id { return notice.show(note) }
      notice?.leave()
      let made = NoticeView(note) { [weak self] in self?.page.act() }
      notice = made
      made.arrive(in: view, below: stack?.navigationBar)
    }

    private var front: UIViewController {
      var front: UIViewController = self
      while let next = front.presentedViewController { front = next }
      return front
    }
  }
#endif
