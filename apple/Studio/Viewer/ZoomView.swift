import SwiftUI

/// A picture under the system's own zoom and pan: pinch, or double tap where it is tapped.
struct ZoomView {
  /// Whose picture it is, where one view shows many: another's starts fitted.
  var id = 0
  let image: CGImage?
  let ratio: Double
  /// Returns to its fitted size, as it does once another page shows.
  let resets: Bool
  var keys: PageKeys?
  let tap: () -> Void
  let zoomed: () -> Void
}

#if os(iOS)
  extension ZoomView: UIViewRepresentable {
    func makeUIView(context: Context) -> ZoomScrollView { ZoomScrollView() }

    func updateUIView(_ view: ZoomScrollView, context: Context) {
      view.tap = tap
      view.zoomed = zoomed
      view.show(image, ratio: ratio)
      if resets, view.zoomScale != 1 { view.setZoomScale(1, animated: false) }
      if !resets { keys?.picture = view }
    }
  }

  final class ZoomScrollView: UIScrollView, UIScrollViewDelegate {
    var tap: () -> Void = {}
    var zoomed: () -> Void = {}
    private let picture = UIImageView()
    private var ratio = 1.0
    private var laidOut = CGSize.zero

    init() {
      super.init(frame: .zero)
      delegate = self
      maximumZoomScale = 6
      showsVerticalScrollIndicator = false
      showsHorizontalScrollIndicator = false
      contentInsetAdjustmentBehavior = .never
      // The bars float over the picture, which runs from edge to edge under them.
      topEdgeEffect.isHidden = true
      bottomEdgeEffect.isHidden = true
      picture.contentMode = .scaleAspectFit
      addSubview(picture)
      let once = UITapGestureRecognizer(target: self, action: #selector(tapped))
      let twice = UITapGestureRecognizer(target: self, action: #selector(doubleTapped))
      twice.numberOfTapsRequired = 2
      once.require(toFail: twice)
      addGestureRecognizer(once)
      addGestureRecognizer(twice)
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    func show(_ image: CGImage?, ratio: Double) {
      if self.ratio != ratio {
        self.ratio = ratio
        laidOut = .zero
        setNeedsLayout()
      }
      if picture.image?.cgImage !== image { picture.image = image.map { UIImage(cgImage: $0) } }
    }

    override func layoutSubviews() {
      super.layoutSubviews()
      if laidOut != bounds.size, bounds.width > 0 {
        laidOut = bounds.size
        zoomScale = 1
        let width = min(bounds.width, bounds.height * ratio)
        picture.frame = CGRect(x: 0, y: 0, width: width, height: width / ratio)
        contentSize = picture.frame.size
      }
      centre()
    }

    private func centre() {
      let x = max(0, (bounds.width - contentSize.width) / 2)
      let y = max(0, (bounds.height - contentSize.height) / 2)
      let inset = UIEdgeInsets(top: y, left: x, bottom: y, right: x)
      if contentInset != inset { contentInset = inset }
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { picture }

    func scrollViewDidZoom(_ scrollView: UIScrollView) { centre() }

    func scrollViewWillBeginZooming(_ scrollView: UIScrollView, with view: UIView?) { zoomed() }

    /// Zooms by a keyboard's step, or fits the picture again without one.
    func zoom(by step: Double?) {
      if step != nil { zoomed() }
      setZoomScale(step.map { min(max(zoomScale * $0, 1), maximumZoomScale) } ?? 1, animated: true)
    }

    @objc private func tapped() { tap() }

    @objc private func doubleTapped(_ gesture: UITapGestureRecognizer) {
      if zoomScale > 1 {
        setZoomScale(1, animated: true)
        return
      }
      let point = gesture.location(in: picture)
      // Fills the screen, or doubles a picture that already does.
      let fill = max(bounds.width / picture.bounds.width, bounds.height / picture.bounds.height)
      let scale = fill > 1.2 ? fill : 2.5
      let size = CGSize(width: bounds.width / scale, height: bounds.height / scale)
      zoom(to: CGRect(x: point.x - size.width / 2, y: point.y - size.height / 2, width: size.width, height: size.height), animated: true)
    }
  }
#else
  extension ZoomView: NSViewRepresentable {
    func makeNSView(context: Context) -> ZoomScrollView { ZoomScrollView() }

    func updateNSView(_ view: ZoomScrollView, context: Context) {
      view.tap = tap
      view.zoomed = zoomed
      view.show(image, ratio: ratio)
      if resets || view.id != id, view.magnification != 1 { view.magnification = 1 }
      view.id = id
      if !resets { keys?.picture = view }
    }
  }

  final class ZoomScrollView: NSScrollView {
    var id = 0
    var tap: () -> Void = {}
    var zoomed: () -> Void = {}
    private let picture = NSView()
    private var ratio = 1.0

    init() {
      super.init(frame: .zero)
      contentView = CentredClipView()
      drawsBackground = false
      contentView.drawsBackground = false
      allowsMagnification = true
      maxMagnification = 6
      minMagnification = 1
      picture.wantsLayer = true
      picture.layer?.contentsGravity = .resizeAspect
      documentView = picture
      let twice = NSClickGestureRecognizer(target: self, action: #selector(doubleClicked))
      twice.numberOfClicksRequired = 2
      addGestureRecognizer(twice)
      NotificationCenter.default.addObserver(
        self, selector: #selector(magnified), name: NSScrollView.willStartLiveMagnifyNotification, object: self)
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    func show(_ image: CGImage?, ratio: Double) {
      picture.layer?.contents = image
      if self.ratio != ratio {
        self.ratio = ratio
        needsLayout = true
      }
    }

    override func layout() {
      super.layout()
      guard bounds.width > 0, bounds.height > 0 else { return }
      let width = min(bounds.width, bounds.height * ratio)
      let size = CGSize(width: width, height: width / ratio)
      if picture.frame.size != size {
        magnification = 1
        picture.setFrameSize(size)
      }
    }

    /// A swipe across a picture that isn't zoomed turns the page.
    override func scrollWheel(with event: NSEvent) {
      if magnification > 1 { super.scrollWheel(with: event) } else { nextResponder?.scrollWheel(with: event) }
    }

    /// Zooms by a keyboard's step, or fits the picture again without one.
    func zoom(by step: Double?) {
      if step != nil { zoomed() }
      animator().magnification = step.map { min(max(magnification * $0, 1), maxMagnification) } ?? 1
    }

    @objc private func magnified() { zoomed() }

    @objc private func doubleClicked(_ gesture: NSClickGestureRecognizer) {
      zoomed()
      let to = magnification > 1 ? 1 : 2.5
      animator().setMagnification(to, centeredAt: gesture.location(in: picture))
    }
  }

  private final class CentredClipView: NSClipView {
    override func constrainBoundsRect(_ proposed: NSRect) -> NSRect {
      var rect = super.constrainBoundsRect(proposed)
      guard let document = documentView?.frame.size else { return rect }
      if document.width < rect.width { rect.origin.x = (document.width - rect.width) / 2 }
      if document.height < rect.height { rect.origin.y = (document.height - rect.height) / 2 }
      return rect
    }
  }
#endif
