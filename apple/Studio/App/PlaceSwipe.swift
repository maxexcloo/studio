import SwiftUI

extension View {
  /// Keeps sideways drags that begin on this view its own, where its place would otherwise turn to the one beside it.
  func keepsSwipes(_ keeps: Bool = true) -> some View {
    #if os(iOS)
      background { if keeps { SwipeKeeper() } }
    #else
      self
    #endif
  }
}

#if os(iOS)
  /// Turns iPhone's places with a sideways swipe, the one beside following the finger.
  struct SwipesPlaces: ViewModifier {
    @Environment(Session.self) private var session
    @Environment(Router.self) private var router
    @Environment(\.horizontalSizeClass) private var sizeClass

    func body(content: Content) -> some View {
      content.background { if sizeClass == .compact, !UserDefaults.standard.bool(forKey: "noswipe") { PlaceSwipe(places: session.places.filter { !router.folded || $0 != .library }, place: router.place, router: router) } }
    }
  }

  private struct SwipeKeeper: UIViewRepresentable {
    /// Every keeper there is; those off screen have no window.
    static let all = NSHashTable<UIView>.weakObjects()

    static func keeps(_ touch: UITouch) -> Bool {
      all.allObjects.contains { $0.window != nil && $0.window === touch.window && $0.bounds.contains(touch.location(in: $0)) }
    }

    func makeUIView(context: Context) -> UIView {
      let view = UIView()
      view.isUserInteractionEnabled = false
      Self.all.add(view)
      return view
    }

    func updateUIView(_ view: UIView, context: Context) {}
  }

  private struct PlaceSwipe: UIViewRepresentable {
    let places: [Place]
    let place: Place
    let router: Router

    func makeUIView(context: Context) -> Anchor { Anchor(Swiper(places: places, router: router)) }
    func updateUIView(_ view: Anchor, context: Context) {
      view.swiper.places = places
      view.swiper.rest(on: place)
    }

    /// Holds the swipe on its window, as SwiftUI keeps the tab bar controller to itself.
    final class Anchor: UIView {
      let swiper: Swiper

      init(_ swiper: Swiper) {
        self.swiper = swiper
        super.init(frame: .zero)
        isUserInteractionEnabled = false
      }

      required init?(coder: NSCoder) { nil }

      override func willMove(toWindow next: UIWindow?) {
        super.willMove(toWindow: next)
        guard next !== window else { return }
        swiper.leave()
        if let next { swiper.come(to: next) }
      }
    }
  }

  private final class Swiper: NSObject, UIGestureRecognizerDelegate {
    var places: [Place]
    let pan = UIPanGestureRecognizer()
    private let router: Router
    private var slide: Slide?
    private weak var tabs: UITabBarController?

    init(places: [Place], router: Router) {
      self.places = places
      self.router = router
      super.init()
      pan.maximumNumberOfTouches = 1
      pan.delegate = self
      pan.addTarget(self, action: #selector(swiped))
    }

    // MARK: Building ahead

    private var rested: Place?
    private var built: Set<Place> = []

    /// Builds the places beside this one once nothing has moved for a moment, as a first screen takes longer to make
    /// than a frame. Asked for this way it waits for scrolling to end.
    func rest(on place: Place) {
      guard place != rested else { return }
      rested = place
      built.insert(place)
      NSObject.cancelPreviousPerformRequests(withTarget: self)
      perform(#selector(build), with: nil, afterDelay: 1)
    }

    /// One at a time, so a touch between them is answered.
    @objc private func build() {
      guard let rested, let index = places.firstIndex(of: rested),
        let next = [index + 1, index - 1].first(where: { places.indices.contains($0) && !built.contains(places[$0]) })
      else { return }
      defer { perform(#selector(build), with: nil, afterDelay: 0.5) }
      guard slide == nil else { return }
      built.insert(places[next])
      let tabs = (pan.view as? UIWindow)?.rootViewController?.first(UITabBarController.self)
      guard let tabs, let page = tabs.page(next), page.viewIfLoaded?.window == nil else { return }
      page.loadViewIfNeeded()
      page.view.frame = tabs.view.bounds
      page.view.layoutIfNeeded()
    }

    func come(to window: UIWindow) {
      window.addGestureRecognizer(pan)
      rest(on: router.place)
    }

    func leave() {
      NSObject.cancelPreviousPerformRequests(withTarget: self)
      rested = nil
      pan.view?.removeGestureRecognizer(pan)
      slide?.letGo(0)
    }

    // MARK: Whether to swipe

    func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
      if slide != nil { return true }
      guard let tabs = ready(), let hit = touch.view, hit.isDescendant(of: tabs.view), !hit.isDescendant(of: tabs.tabBar) else { return false }
      var view: UIView? = hit
      while let one = view, one !== tabs.view {
        if one is UISlider || one is UISegmentedControl || one is UISwitch { return false }
        if one.isFirstResponder, one is any UITextInput { return false }
        if let scroller = one as? UIScrollView, scroller.isScrollEnabled {
          let inset = scroller.adjustedContentInset
          if scroller.contentSize.width + inset.left + inset.right > scroller.bounds.width + 1 { return false }
        }
        view = one.superview
      }
      return !SwipeKeeper.keeps(touch)
    }

    func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
      let speed = pan.velocity(in: pan.view)
      return abs(speed.x) > abs(speed.y) * 1.2 && (slide != nil || ready() != nil)
    }

    /// A list's own sideways drags, its rows' actions and dragging to select, come first.
    func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldRequireFailureOf other: UIGestureRecognizer) -> Bool {
      guard let other = other as? UIPanGestureRecognizer, let scroller = other.view as? UIScrollView else { return false }
      return other !== scroller.panGestureRecognizer && other.isEnabled && other.minimumNumberOfTouches == 1
    }

    /// The tabs, while the place shown is at its root with nothing over it or in hand.
    private func ready() -> UITabBarController? {
      guard router[router.place].isEmpty, !router.immersed, router.sheet == nil,
        let root = (pan.view as? UIWindow)?.rootViewController, root.presentedViewController == nil
      else { return nil }
      if tabs?.viewIfLoaded?.window == nil { tabs = root.first(UITabBarController.self) }
      guard let tabs, tabs.presentedViewController == nil, tabs.transitionCoordinator == nil,
        let place = places.firstIndex(of: router.place), tabs.shownIndex == place
      else { return nil }
      if let stack = tabs.shown?.first(UINavigationController.self) {
        guard stack.transitionCoordinator == nil, stack.topViewController?.navigationItem.searchController?.isActive != true else { return nil }
      }
      return tabs
    }

    // MARK: Swiping

    @objc private func swiped() {
      let speed = pan.velocity(in: pan.view).x
      switch pan.state {
      case .began:
        pan.setTranslation(.zero, in: pan.view)
        guard let slide else { return start(speed) }
        // Swiping on before a page has settled lands it, and the next movement turns from there.
        if slide.passes(speed) { slide.land() } else { slide.grab() }
      case .changed:
        if slide == nil { start(speed) }
        slide?.drag(pan.translation(in: pan.view).x)
        // Turned back from an end, the finger moves towards the place on the other side.
        if let slide, slide.leavesEnd { slide.land() }
      case .ended: slide?.letGo(speed)
      case .cancelled, .failed: slide?.letGo(0)
      default: break
      }
    }

    private func start(_ speed: CGFloat) {
      guard speed != 0, let tabs = ready(), let index = places.firstIndex(of: router.place) else { return }
      pan.setTranslation(.zero, in: pan.view)
      let from = router.place
      let way = speed < 0 ? 1 : -1
      let next = places.indices.contains(index + way) ? places[index + way] : nil
      let slide = Slide(tabs: tabs, way: CGFloat(way), turns: next != nil) { [weak self] landed in
        guard let self else { return }
        self.slide = nil
        // A link followed meanwhile has the last word.
        if landed, let next, router.place == from { router.place = next }
        if let shown = places.firstIndex(of: router.place), tabs.shownIndex != shown { tabs.show(shown) }
      }
      self.slide = slide
      if next != nil { slide.begin(index + way) }
    }
  }

  /// One swipe between two places, or against an end. It stands in for SwiftUI's delegate while it lasts,
  /// and passes on whatever isn't the transition.
  private final class Slide: NSObject, UITabBarControllerDelegate, UIViewControllerAnimatedTransitioning, UIViewControllerInteractiveTransitioning {
    private let tabs: UITabBarController
    /// 1 towards the next place, -1 towards the one before.
    private let way: CGFloat
    private let turns: Bool
    private let done: (Bool) -> Void
    /// How far apart the pages stand, with a gap between.
    private let step: CGFloat
    private let calm = UIAccessibility.isReduceMotionEnabled
    private nonisolated(unsafe) weak var own: (any NSObjectProtocol)?

    private var context: (any UIViewControllerContextTransitioning)?
    private var from: UIView?
    private var to: UIView?
    private var animator: UIViewPropertyAnimator?
    /// Where the page stands, and the pull that put it there.
    private var x: CGFloat = 0
    private var pulled: CGFloat = 0
    private var dragged: CGFloat = 0
    /// The page nearest when taken hold of, and the one being settled on: 0 for the page left, 1 for the one beside it.
    private var base: CGFloat = 0
    private var goal: CGFloat = 0
    /// The speed it was let go at, before UIKit had begun.
    private var early: CGFloat?
    private var over = false

    init(tabs: UITabBarController, way: CGFloat, turns: Bool, done: @escaping (Bool) -> Void) {
      self.tabs = tabs
      self.way = way
      self.turns = turns
      self.done = done
      step = tabs.view.bounds.width + 16
      super.init()
      if !turns { from = tabs.shown?.view }
    }

    func begin(_ index: Int) {
      own = tabs.delegate
      tabs.delegate = self
      tabs.show(index)
    }

    // MARK: SwiftUI's delegate

    override nonisolated func responds(to selector: Selector!) -> Bool {
      super.responds(to: selector) || own?.responds(to: selector) == true
    }

    override nonisolated func forwardingTarget(for selector: Selector!) -> Any? { own }

    func tabBarController(
      _ tabs: UITabBarController, animationControllerForTransitionFrom from: UIViewController, to: UIViewController
    ) -> (any UIViewControllerAnimatedTransitioning)? { self }

    func tabBarController(
      _ tabs: UITabBarController, interactionControllerFor animator: any UIViewControllerAnimatedTransitioning
    ) -> (any UIViewControllerInteractiveTransitioning)? { self }

    // MARK: The transition

    func transitionDuration(using context: (any UIViewControllerContextTransitioning)?) -> TimeInterval { 0.35 }
    func animateTransition(using context: any UIViewControllerContextTransitioning) { startInteractiveTransition(context) }

    func startInteractiveTransition(_ context: any UIViewControllerContextTransitioning) {
      self.context = context
      from = context.view(forKey: .from)
      to = context.view(forKey: .to)
      if let to, let page = context.viewController(forKey: .to) {
        to.frame = context.finalFrame(for: page)
        context.containerView.addSubview(to)
      }
      place()
      if let early { letGo(early) }
    }

    // MARK: Moving

    func grab() {
      animator?.stopAnimation(true)
      animator = nil
      x = calm ? -way * step * (to?.alpha ?? 0) : from?.transform.tx ?? 0
      let edge = inside(x)
      let past = x - edge
      // The pull that shows as this much past an end, so the page doesn't jump.
      pulled = edge + past * step / (0.55 * (step - abs(past)))
      base = along.rounded()
      dragged = 0
    }

    func drag(_ distance: CGFloat) {
      guard !over, animator == nil else { return }
      dragged = distance
      let edge = inside(pulled + distance)
      let past = pulled + distance - edge
      x = edge + past * 0.55 * step / (step + 0.55 * abs(past))
      place()
      context?.updateInteractiveTransition(along)
    }

    func letGo(_ speed: CGFloat) {
      guard !over, animator == nil else { return }
      if turns, context == nil {
        guard early == nil else { return }
        early = speed
        // Without a transition to drive, UIKit has simply changed the tab.
        DispatchQueue.main.async { if self.context == nil { self.finish(true) } }
        return
      }
      goal = turns ? landing(-way * speed) : 0
      let rest = -way * step * goal
      guard abs(rest - x) > 0.5 else { return finish(goal == 1) }
      let spring = UISpringTimingParameters(
        mass: 1, stiffness: goal == base ? 500 : 440, damping: goal == base ? 32 : 36,
        initialVelocity: CGVector(dx: calm ? 0 : speed / (rest - x), dy: 0))
      let animator = UIViewPropertyAnimator(duration: 0, timingParameters: spring)
      animator.addAnimations {
        self.x = rest
        self.place()
      }
      animator.addCompletion { _ in self.finish(self.goal == 1) }
      self.animator = animator
      animator.startAnimation()
    }

    /// Whether a new swipe goes on past the page being settled on.
    func passes(_ speed: CGFloat) -> Bool { animator != nil && (goal == 1) == (-way * speed > 0) }

    /// Whether a pull against an end has gone back past where it began.
    var leavesEnd: Bool { !turns && animator == nil && way * (pulled + dragged) > 0 }

    func land() {
      animator?.stopAnimation(true)
      finish(goal == 1)
    }

    /// How much of the way to the page beside it has come.
    private var along: CGFloat { min(1, max(0, -way * x / step)) }

    private func inside(_ x: CGFloat) -> CGFloat {
      guard turns else { return 0 }
      return way > 0 ? min(0, max(-step, x)) : max(0, min(step, x))
    }

    /// The page a finger let go at, as on the web: a flick turns its way, a flick back returns, and a slow drag turns past a third.
    private func landing(_ speed: CGFloat) -> CGFloat {
      let moved = -way * dragged
      if abs(speed) > 240 {
        if speed * moved < 0 { return speed > 0 ? along.rounded(.up) : along.rounded(.down) }
        if abs(moved) > 14 { return speed > 0 ? 1 : 0 }
      }
      let turned = along - base
      return abs(turned) > 1 / 3 && turned * moved > 0 ? 1 - base : base
    }

    private func place() {
      if calm {
        to?.alpha = along
      } else {
        from?.transform = CGAffineTransform(translationX: x, y: 0)
        to?.transform = CGAffineTransform(translationX: x + way * step, y: 0)
      }
    }

    private func finish(_ landed: Bool) {
      guard !over else { return }
      over = true
      animator = nil
      from?.transform = .identity
      to?.transform = .identity
      to?.alpha = 1
      if let context {
        if landed {
          context.finishInteractiveTransition()
        } else {
          to?.removeFromSuperview()
          context.cancelInteractiveTransition()
        }
        context.completeTransition(landed)
      }
      if tabs.delegate === self { tabs.delegate = own as? any UITabBarControllerDelegate }
      done(landed)
    }
  }

  extension UITabBarController {
    fileprivate var shown: UIViewController? { selectedTab?.viewController ?? selectedViewController }
    fileprivate var shownIndex: Int? { tabs.isEmpty ? selectedIndex : tabs.firstIndex { $0 === selectedTab } }
    fileprivate func page(_ index: Int) -> UIViewController? {
      if tabs.isEmpty { return viewControllers.flatMap { $0.indices.contains(index) ? $0[index] : nil } }
      return tabs.indices.contains(index) ? tabs[index].viewController : nil
    }
    fileprivate func show(_ index: Int) { if tabs.isEmpty { selectedIndex = index } else { selectedTab = tabs[index] } }
  }

  extension UIViewController {
    fileprivate func first<Kind: UIViewController>(_ kind: Kind.Type) -> Kind? {
      if let found = self as? Kind { return found }
      for child in children { if let found = child.first(kind) { return found } }
      return nil
    }
  }
#endif
