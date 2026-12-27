import AVFoundation
import SwiftUI

/// What shows on one half of the split: a picture, and a clip over it once it plays.
struct SplitHalf: Equatable {
  var image: CGImage?
  var player: AVPlayer?
  let ratio: Double
}

/// The split's divider and zoom, for the controls and keys beside it.
@Observable
final class SplitControl {
  /// How large the pictures are, in percent.
  fileprivate(set) var percent = 100
  /// Where the divider was last left, from 0 at the leading edge to 1.
  fileprivate(set) var divider = 0.5
  @ObservationIgnored fileprivate weak var canvas: SplitCanvasView?

  static let most = 16.0

  func zoom(by factor: Double) { canvas?.zoom(by: factor) }
  func fit() { canvas?.fit() }
  func move(to divider: Double) { canvas?.move(to: divider) }
}

/// Two pictures over each other with a divider, zoomed and panned as one. A drag moves the layers
/// themselves, so SwiftUI redraws nothing while a finger is down.
struct SplitCanvas {
  let left: SplitHalf
  let right: SplitHalf
  let control: SplitControl
  /// The first zoom in, when the whole pictures are worth loading.
  let zoomed: () -> Void
}

/// The size a shape fits a box at.
private nonisolated func contain(_ ratio: Double, in box: CGSize) -> CGSize {
  let width = min(box.width, box.height * ratio)
  return CGSize(width: width, height: width / ratio)
}

#if os(iOS)
  extension SplitCanvas: UIViewRepresentable {
    func makeUIView(context: Context) -> SplitCanvasView { SplitCanvasView(control: control) }

    func updateUIView(_ view: SplitCanvasView, context: Context) {
      control.canvas = view
      view.zoomed = zoomed
      view.show(left, right)
    }
  }

  final class SplitCanvasView: UIView, UIScrollViewDelegate, UIGestureRecognizerDelegate {
    var zoomed: () -> Void = {}
    private let control: SplitControl
    private let left = Half()
    private let right = Half()
    /// Shows the left picture as far as the divider.
    private let pane = UIView()
    private let line = UIView()
    /// Takes the fingers. It holds no picture: both follow the frame of the empty view it zooms.
    private let scroll = UIScrollView()
    private let frameView = UIView()
    private let drag = UIPanGestureRecognizer()
    private var divider = 0.5
    private var before = 0.5
    private var laidOut = CGSize.zero
    private let reach = 28.0

    init(control: SplitControl) {
      self.control = control
      divider = control.divider
      super.init(frame: .zero)
      clipsToBounds = true
      pane.clipsToBounds = true
      pane.autoresizesSubviews = false
      pane.addSubview(left)
      line.backgroundColor = .white
      line.layer.shadowOpacity = 0.5
      line.layer.shadowRadius = 4
      line.layer.shadowOffset = .zero
      let grip = UIImageView(image: UIImage(systemName: "chevron.compact.left.chevron.compact.right") ?? UIImage(systemName: "arrow.left.and.right"))
      grip.tintColor = .black
      grip.backgroundColor = .white
      grip.contentMode = .center
      grip.preferredSymbolConfiguration = UIImage.SymbolConfiguration(pointSize: 13, weight: .semibold)
      grip.frame = CGRect(x: -15, y: -15, width: 32, height: 32)
      grip.layer.cornerRadius = 16
      grip.autoresizingMask = [.flexibleTopMargin, .flexibleBottomMargin]
      line.addSubview(grip)
      scroll.delegate = self
      scroll.maximumZoomScale = SplitControl.most
      scroll.showsVerticalScrollIndicator = false
      scroll.showsHorizontalScrollIndicator = false
      scroll.contentInsetAdjustmentBehavior = .never
      scroll.addSubview(frameView)
      for view in [right, pane, line, scroll] { addSubview(view) }
      drag.addTarget(self, action: #selector(dragged))
      drag.maximumNumberOfTouches = 1
      drag.delegate = self
      addGestureRecognizer(drag)
      scroll.panGestureRecognizer.require(toFail: drag)
      let twice = UITapGestureRecognizer(target: self, action: #selector(doubleTapped))
      twice.numberOfTapsRequired = 2
      addGestureRecognizer(twice)
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    func show(_ left: SplitHalf, _ right: SplitHalf) {
      let reshaped = left.ratio != self.left.half?.ratio || right.ratio != self.right.half?.ratio
      self.left.half = left
      self.right.half = right
      if reshaped {
        laidOut = .zero
        setNeedsLayout()
      }
    }

    override func layoutSubviews() {
      super.layoutSubviews()
      guard laidOut != bounds.size, bounds.width > 0, bounds.height > 0 else { return }
      laidOut = bounds.size
      scroll.zoomScale = 1
      scroll.frame = bounds
      let sizes = [left, right].map { half in
        half.transform = .identity
        half.bounds.size = contain(half.half?.ratio ?? 1, in: bounds.size)
        return half.bounds.size
      }
      frameView.frame = CGRect(x: 0, y: 0, width: sizes.map(\.width).max()!, height: sizes.map(\.height).max()!)
      scroll.contentSize = frameView.frame.size
      place()
    }

    /// Puts both pictures where the zoom frame is, and the pane's edge on the divider.
    private func place() {
      let x = max(0, (bounds.width - scroll.contentSize.width) / 2), y = max(0, (bounds.height - scroll.contentSize.height) / 2)
      let inset = UIEdgeInsets(top: y, left: x, bottom: y, right: x)
      if scroll.contentInset != inset { scroll.contentInset = inset }
      let centre = CGPoint(x: frameView.frame.midX - scroll.contentOffset.x, y: frameView.frame.midY - scroll.contentOffset.y)
      let scale = CGAffineTransform(scaleX: scroll.zoomScale, y: scroll.zoomScale)
      for half in [left, right] { (half.center, half.transform) = (centre, scale) }
      let edge = divider * bounds.width
      pane.frame = CGRect(x: 0, y: 0, width: edge, height: bounds.height)
      // The line covers the pictures, not the space around them.
      let covered = CGRect(x: 0, y: centre.y - scroll.contentSize.height / 2, width: 2, height: scroll.contentSize.height)
        .intersection(CGRect(x: 0, y: 0, width: 2, height: bounds.height))
      line.bounds.size = CGSize(width: 2, height: covered.height)
      line.center = CGPoint(x: edge, y: covered.midY)
      let percent = Int((scroll.zoomScale * 100).rounded())
      if control.percent != percent { control.percent = percent }
    }

    // MARK: The divider

    @objc private func dragged(_ gesture: UIPanGestureRecognizer) {
      switch gesture.state {
      case .began:
        before = divider
        Meter.watch("Divider")
        fallthrough
      case .changed:
        divider = min(1, max(0, before + gesture.translation(in: self).x / bounds.width))
        place()
      default:
        control.divider = divider
      }
    }

    func move(to divider: Double) {
      self.divider = min(1, max(0, divider))
      control.divider = self.divider
      animate { self.place() }
    }

    /// Fitted, a drag anywhere moves the divider; zoomed in, only one from the divider does and others pan.
    override func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
      guard gesture === drag else { return super.gestureRecognizerShouldBegin(gesture) }
      let start = gesture.location(in: self).x - drag.translation(in: self).x
      return scroll.zoomScale <= 1.001 || abs(start - divider * bounds.width) < reach
    }

    func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
      other === scroll.pinchGestureRecognizer
    }

    /// Going back by a swipe still works from the screen's edge.
    func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
      other.view.map { !$0.isDescendant(of: self) } ?? false && !(other is UIScreenEdgePanGestureRecognizer)
    }

    // MARK: Zoom

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { frameView }
    func scrollViewDidScroll(_ scrollView: UIScrollView) { if laidOut == bounds.size { place() } }
    func scrollViewDidZoom(_ scrollView: UIScrollView) { if laidOut == bounds.size { place() } }

    func scrollViewWillBeginZooming(_ scrollView: UIScrollView, with view: UIView?) {
      Meter.watch("Split zoom")
      // A second finger makes it a pinch, so what the first did to the divider is undone.
      if drag.state == .began || drag.state == .changed {
        drag.isEnabled = false
        drag.isEnabled = true
        divider = before
        place()
      }
    }

    /// The whole files take the pictures' place once the zoom rests, as swapping them costs frames.
    func scrollViewDidEndZooming(_ scrollView: UIScrollView, with view: UIView?, atScale scale: CGFloat) {
      if scale > 1.001 { zoomed() }
    }

    func zoom(by factor: Double) {
      let middle = scroll.convert(CGPoint(x: bounds.midX, y: bounds.midY), from: self)
      zoom(to: scroll.zoomScale * factor, at: frameView.convert(middle, from: scroll))
    }

    func fit() { zoom(to: 1, at: CGPoint(x: frameView.bounds.midX, y: frameView.bounds.midY)) }

    private func zoom(to scale: Double, at point: CGPoint) {
      let scale = min(SplitControl.most, max(1, scale))
      let size = CGSize(width: bounds.width / scale, height: bounds.height / scale)
      animate { [self] in
        if scale == 1 {
          scroll.zoomScale = 1
        } else {
          scroll.zoom(
            to: CGRect(x: point.x - size.width / 2, y: point.y - size.height / 2, width: size.width, height: size.height),
            animated: false)
        }
        place()
      } then: { [self] in
        if scale > 1 { zoomed() }
      }
    }

    @objc private func doubleTapped(_ gesture: UITapGestureRecognizer) {
      if abs(gesture.location(in: self).x - divider * bounds.width) < reach { return move(to: 0.5) }
      if scroll.zoomScale > 1.001 { fit() } else { zoom(to: 2.5, at: gesture.location(in: frameView)) }
    }

    private func animate(_ change: @escaping () -> Void, then done: @escaping () -> Void = {}) {
      if UIAccessibility.isReduceMotionEnabled {
        change()
        return done()
      }
      UIView.animate(withDuration: 0.25, delay: 0, options: [.curveEaseOut, .allowUserInteraction], animations: change) { _ in done() }
    }

    private final class Half: UIImageView {
      private let clip = AVPlayerLayer()
      var half: SplitHalf? {
        didSet {
          guard half != oldValue else { return }
          if half?.image !== oldValue?.image { image = half?.image.map { UIImage(cgImage: $0) } }
          clip.player = half?.player
          clip.isHidden = half?.player == nil
        }
      }

      init() {
        super.init(frame: .zero)
        contentMode = .scaleAspectFit
        layer.addSublayer(clip)
        // Sharp once zoomed past the picture's own pixels, to compare them.
        layer.magnificationFilter = .linear
      }

      required init?(coder: NSCoder) { fatalError("made in code") }

      override func layoutSubviews() {
        super.layoutSubviews()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        clip.frame = bounds
        CATransaction.commit()
      }
    }
  }
#else
  extension SplitCanvas: NSViewRepresentable {
    func makeNSView(context: Context) -> SplitCanvasView { SplitCanvasView(control: control) }

    func updateNSView(_ view: SplitCanvasView, context: Context) {
      control.canvas = view
      view.zoomed = zoomed
      view.show(left, right)
    }
  }

  final class SplitCanvasView: NSView {
    var zoomed: () -> Void = {}
    private let control: SplitControl
    private let left = Half()
    private let right = Half()
    private let pane = CALayer()
    private let line = CALayer()
    private let grip = CALayer()
    private var divider = 0.5
    private var zoom = 1.0
    /// How far the pictures' centre is from the view's.
    private var offset = CGPoint.zero
    private var dividing = false
    private var last = CGPoint.zero
    private var resting: Task<Void, Never>?

    init(control: SplitControl) {
      self.control = control
      divider = control.divider
      super.init(frame: .zero)
      wantsLayer = true
      layer?.masksToBounds = true
      pane.masksToBounds = true
      pane.anchorPoint = .zero
      line.backgroundColor = .white
      line.shadowOpacity = 0.5
      line.shadowRadius = 4
      line.shadowOffset = .zero
      grip.backgroundColor = .white
      grip.bounds.size = CGSize(width: 10, height: 36)
      grip.cornerRadius = 5
      line.addSublayer(grip)
      pane.addSublayer(left.layer)
      for part in [right.layer, pane, line] { layer?.addSublayer(part) }
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    func show(_ left: SplitHalf, _ right: SplitHalf) {
      self.left.half = left
      self.right.half = right
      needsLayout = true
    }

    override func layout() {
      super.layout()
      place()
    }

    #if MEASURE
      /// Moves the divider, then the zoom, by themselves through the same steps a hand takes them.
      override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        guard window != nil, UserDefaults.standard.bool(forKey: "meter-split") else { return }
        Task { [self] in
          try? await Task.sleep(for: .seconds(5))
          if let window, let screen = NSScreen.screens.max(by: { $0.maximumFramesPerSecond < $1.maximumFramesPerSecond }) {
            window.setFrameOrigin(CGPoint(x: screen.visibleFrame.minX, y: screen.visibleFrame.maxY - window.frame.height))
          }
          try? await Task.sleep(for: .seconds(1))
          for name in ["Divider", "Split zoom", "Divider", "Split zoom"] {
            var time = 0.0
            Meter.watch(name, for: 2.5) { [self] elapsed in
              time += elapsed
              if name == "Divider" {
                divider = 0.5 + 0.45 * sin(time * 4)
                place()
              } else {
                zoom(by: exp(cos(time * 3) * elapsed * 2), at: CGPoint(x: bounds.width * 0.4, y: bounds.height * 0.6))
              }
            }
            try? await Task.sleep(for: .seconds(3))
          }
        }
      }
    #endif

    private func place(animated: Bool = false) {
      guard bounds.width > 0, bounds.height > 0 else { return }
      CATransaction.begin()
      CATransaction.setDisableActions(!animated || NSWorkspace.shared.accessibilityDisplayShouldReduceMotion)
      let sizes = [left, right].map { half in
        half.resize(in: bounds.size)
      }
      let spare = CGSize(
        width: max(0, (sizes.map(\.width).max()! * zoom - bounds.width) / 2),
        height: max(0, (sizes.map(\.height).max()! * zoom - bounds.height) / 2))
      offset = CGPoint(x: min(spare.width, max(-spare.width, offset.x)), y: min(spare.height, max(-spare.height, offset.y)))
      for half in [left, right] {
        half.layer.position = CGPoint(x: bounds.midX + offset.x, y: bounds.midY + offset.y)
        half.layer.transform = CATransform3DMakeScale(zoom, zoom, 1)
      }
      let edge = divider * bounds.width
      pane.position = .zero
      pane.bounds = CGRect(x: 0, y: 0, width: edge, height: bounds.height)
      // The line covers the pictures, not the space around them.
      let covered = CGRect(
        x: edge - 1, y: bounds.midY + offset.y - sizes.map(\.height).max()! * zoom / 2, width: 2, height: sizes.map(\.height).max()! * zoom
      ).intersection(CGRect(x: edge - 1, y: 0, width: 2, height: bounds.height))
      line.frame = covered
      grip.position = CGPoint(x: 1, y: covered.height / 2)
      CATransaction.commit()
      let percent = Int((zoom * 100).rounded())
      if control.percent != percent { control.percent = percent }
    }

    func move(to divider: Double) {
      self.divider = min(1, max(0, divider))
      control.divider = self.divider
      place(animated: true)
    }

    func zoom(by factor: Double) { zoom(by: factor, at: CGPoint(x: bounds.midX, y: bounds.midY), animated: true) }

    func fit() {
      zoom = 1
      place(animated: true)
    }

    /// Zooms about a point, which stays under the pointer.
    private func zoom(by factor: Double, at point: CGPoint, animated: Bool = false) {
      let next = min(SplitControl.most, max(1, zoom * factor))
      resting?.cancel()
      if next > 1 {
        // The whole files take the pictures' place once the zoom rests, as swapping them costs frames.
        resting = Task { if (try? await Task.sleep(for: .milliseconds(200))) != nil { zoomed() } }
      }
      let from = CGPoint(x: point.x - bounds.midX - offset.x, y: point.y - bounds.midY - offset.y)
      offset.x -= from.x * (next / zoom - 1)
      offset.y -= from.y * (next / zoom - 1)
      zoom = next
      place(animated: animated)
    }

    override func mouseDown(with event: NSEvent) {
      last = convert(event.locationInWindow, from: nil)
      let near = abs(last.x - divider * bounds.width) < 16
      if event.clickCount == 2 {
        dividing = false
        if near { move(to: 0.5) } else if zoom > 1 { fit() } else { zoom(by: 2.5, at: last, animated: true) }
        return
      }
      dividing = zoom == 1 || near
    }

    override func mouseDragged(with event: NSEvent) {
      let now = convert(event.locationInWindow, from: nil)
      if dividing {
        divider = min(1, max(0, divider + (now.x - last.x) / bounds.width))
      } else {
        offset.x += now.x - last.x
        offset.y += now.y - last.y
      }
      last = now
      place()
    }

    override func mouseUp(with event: NSEvent) { control.divider = divider }

    override func magnify(with event: NSEvent) {
      zoom(by: 1 + event.magnification, at: convert(event.locationInWindow, from: nil))
    }

    /// A trackpad pans what is zoomed; a mouse wheel zooms.
    override func scrollWheel(with event: NSEvent) {
      if event.hasPreciseScrollingDeltas {
        guard zoom > 1 else { return super.scrollWheel(with: event) }
        offset.x += event.scrollingDeltaX
        offset.y -= event.scrollingDeltaY
        place()
      } else {
        zoom(by: exp(event.scrollingDeltaY * 0.05), at: convert(event.locationInWindow, from: nil))
      }
    }

    override func resetCursorRects() { addCursorRect(bounds, cursor: .resizeLeftRight) }

    /// A picture, with its clip playing over it.
    private final class Half {
      let layer = CALayer()
      private let clip = AVPlayerLayer()
      var half: SplitHalf? {
        didSet {
          guard half != oldValue else { return }
          layer.contents = half?.image
          clip.player = half?.player
          clip.isHidden = half?.player == nil
        }
      }

      init() {
        layer.contentsGravity = .resizeAspect
        layer.addSublayer(clip)
      }

      func resize(in box: CGSize) -> CGSize {
        let size = contain(half?.ratio ?? 1, in: box)
        if layer.bounds.size != size {
          layer.bounds.size = size
          clip.frame = layer.bounds
        }
        return size
      }
    }
  }
#endif
