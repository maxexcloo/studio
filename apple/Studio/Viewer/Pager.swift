import StudioKit
import SwiftUI

/// Turns between items a page at a time, making only the pages beside the one that shows, however long the list.
struct Pager<Item: Identifiable, Page: View> {
  @Binding var current: Item.ID?
  let item: (Item.ID) -> Item?
  let index: (Item.ID) -> Int?
  /// The item so many steps from another, reading on as the end nears.
  let beside: (Item.ID, _ step: Int) -> Item?
  let page: (Item, _ showing: Bool) -> Page
  /// What makes a page the same one: the Mac puts one picture after another in the page it has, as a new one takes several frames.
  let kept: (Item) -> AnyHashable
}

extension Pager where Item == StoreMedia {
  init(list: MediaList, current: Binding<Int?>, page: @escaping (StoreMedia, _ showing: Bool) -> Page) {
    self.init(
      current: current, item: list.item, index: list.index,
      beside: { id, step in
        list.reached(id)
        guard let index = list.index(of: id), list.items.indices.contains(index + step) else { return nil }
        return list.items[index + step]
      }, page: page, kept: { $0.kind == "image" ? "image" : $0.id })
  }
}

#if os(iOS)
  extension Pager: UIViewControllerRepresentable {
    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIViewController(context: Context) -> UIPageViewController {
      let pages = UIPageViewController(
        transitionStyle: .scroll, navigationOrientation: .horizontal, options: [.interPageSpacing: 16])
      pages.dataSource = context.coordinator
      pages.delegate = context.coordinator
      pages.view.backgroundColor = .clear
      return pages
    }

    func updateUIViewController(_ pages: UIPageViewController, context: Context) {
      context.coordinator.pager = self
      context.coordinator.show(in: pages)
    }

    final class PageController: UIHostingController<Page> {
      var id: Item.ID
      init(id: Item.ID, page: Page) {
        self.id = id
        super.init(rootView: page)
        view.backgroundColor = .clear
        // The pager's frame already says how far the page runs.
        safeAreaRegions = []
      }
      required init?(coder: NSCoder) { fatalError("made in code") }
    }

    final class Coordinator: NSObject, UIPageViewControllerDataSource, UIPageViewControllerDelegate {
      var pager: Pager
      private var turning = false

      init(_ pager: Pager) { self.pager = pager }

      func show(in pages: UIPageViewController) {
        guard !turning, let id = pager.current, let item = pager.item(id) else { return }
        if let shown = pages.viewControllers?.first as? PageController {
          if shown.id == id {
            shown.rootView = pager.page(item, true)
            return
          }
          let from = pager.index(shown.id) ?? 0
          let forward = (pager.index(id) ?? 0) >= from
          shown.rootView = pager.page(pager.item(shown.id) ?? item, false)
          pages.setViewControllers(
            [make(item, showing: true)], direction: forward ? .forward : .reverse,
            animated: !UIAccessibility.isReduceMotionEnabled)
        } else {
          pages.setViewControllers([make(item, showing: true)], direction: .forward, animated: false)
        }
      }

      private func make(_ item: Item, showing: Bool) -> PageController {
        PageController(id: item.id, page: pager.page(item, showing))
      }

      private func beside(_ controller: UIViewController, by step: Int) -> PageController? {
        guard let id = (controller as? PageController)?.id else { return nil }
        return pager.beside(id, step).map { make($0, showing: false) }
      }

      func pageViewController(_ pages: UIPageViewController, viewControllerBefore controller: UIViewController) -> UIViewController? {
        beside(controller, by: -1)
      }

      func pageViewController(_ pages: UIPageViewController, viewControllerAfter controller: UIViewController) -> UIViewController? {
        beside(controller, by: 1)
      }

      func pageViewController(_ pages: UIPageViewController, willTransitionTo next: [UIViewController]) { turning = true }

      func pageViewController(
        _ pages: UIPageViewController, didFinishAnimating finished: Bool, previousViewControllers: [UIViewController],
        transitionCompleted completed: Bool
      ) {
        turning = false
        guard completed, let shown = pages.viewControllers?.first as? PageController else { return }
        for case let old as PageController in previousViewControllers {
          if let item = pager.item(old.id) { old.rootView = pager.page(item, false) }
        }
        pager.current = shown.id
      }
    }
  }
#else
  extension Pager: View {
    var body: some View {
      if let current, let item = item(current) {
        page(item, true)
          .id(kept(item))
          .onChange(of: current, initial: true) { _ = beside(current, 1) }
          .background(SwipeReader { step in
            if let next = beside(current, step) { self.current = next.id }
          })
      }
    }
  }

  /// Turns the page with two fingers across the trackpad.
  private struct SwipeReader: NSViewRepresentable {
    let turn: (Int) -> Void

    func makeNSView(context: Context) -> SwipeView { SwipeView() }
    func updateNSView(_ view: SwipeView, context: Context) { view.turn = turn }

    final class SwipeView: NSView {
      var turn: (Int) -> Void = { _ in }
      private var monitor: Any?
      private var across = 0.0
      private var turned = false

      override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = window == nil ? nil : NSEvent.addLocalMonitorForEvents(matching: .scrollWheel) { [weak self] event in
          self?.scrolled(event)
          return event
        }
      }

      private func scrolled(_ event: NSEvent) {
        guard event.window === window, event.hasPreciseScrollingDeltas, event.momentumPhase.isEmpty,
          bounds.contains(convert(event.locationInWindow, from: nil))
        else { return }
        if event.phase == .began { (across, turned) = (0, false) }
        guard abs(event.scrollingDeltaX) > abs(event.scrollingDeltaY), !turned, !zoomed(event) else { return }
        across += event.scrollingDeltaX
        if abs(across) > 60 {
          turned = true
          turn(across < 0 ? 1 : -1)
        }
      }

      /// A zoomed picture pans instead.
      private func zoomed(_ event: NSEvent) -> Bool {
        var view = window?.contentView?.hitTest(event.locationInWindow)
        while let at = view {
          if let zoom = at as? ZoomScrollView { return zoom.magnification > 1 }
          view = at.superview
        }
        return false
      }
    }
  }
#endif
