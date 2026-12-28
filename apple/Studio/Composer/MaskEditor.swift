import StudioKit
import SwiftUI

/// Paints what an edit may change over its picture: a finger, Pencil or pointer paints, and Select Subject
/// fills in the main thing in it.
struct MaskEditor: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  @Environment(\.accessibilityReduceMotion) private var calm
  #if os(iOS)
    @Environment(\.preferredPencilDoubleTapAction) private var doubleTap
    @Environment(\.preferredPencilSqueezeAction) private var squeeze
  #endif
  let composer: Composer
  let id: Int

  private struct Stroke {
    var points: [CGPoint]
    /// Its width, as a share of the picture's.
    let width: Double
    let erases: Bool
  }

  /// One undoable step: a stroke, or a whole mask in place of what was painted.
  private enum Mark {
    case stroke(Stroke)
    case whole(CGImage)
    /// What was painted left alone, and the rest painted.
    case inverted
    /// Everything painted so far taken away.
    case cleared
  }

  private enum Tool { case paint, erase, move }

  @State private var item: StoreMedia?
  @State private var picture: CGImage?
  @State private var marks: [Mark] = []
  @State private var undone: [Mark] = []
  /// How many marks it opened with: one where the draft already had a mask.
  @State private var before = 0
  @State private var painting: Stroke?
  @State private var brush = 0.08
  @State private var tool = Tool.paint
  @State private var finding = false
  /// How far the picture is enlarged, and how far its middle has moved.
  @State private var zoom = 1.0
  @State private var shift = CGSize.zero
  /// How far the pinch and the drag under way had come when last heard from.
  @State private var pinched = 1.0
  @State private var dragged = CGSize.zero
  @State private var pinching = false
  @State private var panning = false
  /// Whether the finger down was one of two, so it paints nothing until it lifts.
  @State private var idle = false
  @FocusState private var keyed: Bool

  var body: some View {
    VStack(spacing: 0) {
      GeometryReader { space in
        if let item, let picture {
          let width = min(space.size.width, space.size.height * item.ratio)
          let size = CGSize(width: width, height: width / item.ratio)
          ZStack {
            Image(decorative: picture, scale: 1).resizable()
            Canvas { context, size in
              context.opacity = 0.55
              context.drawLayer { layer in paint(&layer, size, with: .color(.accentColor)) }
            }
            .gesture(brushing(size), isEnabled: tool != .move)
            .accessibilityLabel("Mask")
          }
          .frame(width: size.width, height: size.height)
          .scaleEffect(zoom)
          .offset(shift)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
          .contentShape(.rect)
          .clipped()
          .gesture(moving(size), isEnabled: tool == .move)
          .simultaneousGesture(pinch(size, in: space.size))
          #if os(iOS)
            .gesture(
              TwoFingerPan { by in
                halt()
                panning = true
                pan(by, size)
              } ended: {
                panning = false
              })
          #else
            .background { ScrollPan { pan($0, size) } }
          #endif
        } else {
          ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        }
      }
      .padding(12)
      .overlay(alignment: .topTrailing) {
        if zoom > 1 { Button("Reset View", action: reset).buttonStyle(.glass).padding(20) }
      }
      controls
    }
    .focusable()
    .focusEffectDisabled()
    .focused($keyed)
    .onKeyPress(characters: CharacterSet(charactersIn: "bem[]0")) { key in
      switch key.characters {
      case "b": tool = .paint
      case "e": tool = .erase
      case "m": tool = .move
      case "[": brush = max(0.02, brush - 0.02)
      case "]": brush = min(0.25, brush + 0.02)
      default: reset()
      }
      return .handled
    }
    .onKeyPress(keys: [.delete, .deleteForward]) { _ in
      clear()
      return .handled
    }
    .navigationTitle("Paint Mask")
    .toolbar {
      ToolbarItemGroup(placement: .primaryAction) {
        Button(.undo) { if let last = marks.popLast() { undone.append(last) } }
          .disabled(marks.isEmpty)
          .keyboardShortcut("z")
        Button("Redo", systemImage: "arrow.uturn.forward") { if let last = undone.popLast() { marks.append(last) } }
          .disabled(undone.isEmpty)
          .keyboardShortcut("z", modifiers: [.command, .shift])
      }
      ToolbarItem(placement: .confirmationAction) { Button("Use Mask") { finish() }.disabled(marks.isEmpty) }
    }
    // Cancel stands where Back would, which would drop what was painted without asking.
    .navigationBarBackButtonHidden()
    .cancels(unsaved: marks.count != before || !undone.isEmpty)
    #if os(iOS)
      // Pencil's own shortcuts change tool, unless they are turned off in Settings.
      .onPencilDoubleTap { _ in if doubleTap != .ignore { tool = tool == .erase ? .paint : .erase } }
      .onPencilSqueeze { if case .ended = $0, squeeze != .ignore { tool = tool == .erase ? .paint : .erase } }
    #endif
    .task {
      keyed = true
      await load()
    }
  }

  /// Two fingers move the picture. What one painted as the second came down was only on its way there, but more is kept.
  private func halt() {
    if painting?.points.count ?? 0 > 8 { keep() } else { painting = nil }
    idle = true
  }

  private func keep() {
    guard let painting else { return }
    marks.append(.stroke(painting))
    self.painting = nil
    undone = []
  }

  private var painted: Bool { if case .cleared? = marks.last { false } else { !marks.isEmpty } }

  private func clear() {
    guard painted else { return }
    marks.append(.cleared)
    undone = []
  }

  private func reset() { withMotion { (zoom, shift) = (1, .zero) } }

  private func place(_ zoom: Double, _ shift: CGSize, _ size: CGSize) {
    self.zoom = min(max(zoom, 1), 8)
    // The picture's edge never comes past where it stands unenlarged.
    let (x, y) = (size.width * (self.zoom - 1) / 2, size.height * (self.zoom - 1) / 2)
    self.shift = CGSize(width: min(max(shift.width, -x), x), height: min(max(shift.height, -y), y))
  }

  private func moving(_ size: CGSize) -> some Gesture {
    DragGesture()
      .onChanged { value in
        // Two fingers move it themselves.
        if !panning, !pinching {
          pan(CGSize(width: value.translation.width - dragged.width, height: value.translation.height - dragged.height), size)
        }
        dragged = value.translation
      }
      .onEnded { _ in dragged = .zero }
  }

  private func pan(_ by: CGSize, _ size: CGSize) {
    place(zoom, CGSize(width: shift.width + by.width, height: shift.height + by.height), size)
  }

  /// Enlarges about where the fingers are.
  private func pinch(_ size: CGSize, in space: CGSize) -> some Gesture {
    MagnifyGesture()
      .onChanged { value in
        halt()
        pinching = true
        let by = min(max(zoom * value.magnification / pinched, 1), 8) / zoom
        pinched = value.magnification
        let at = CGPoint(x: value.startLocation.x - space.width / 2, y: value.startLocation.y - space.height / 2)
        place(zoom * by, CGSize(width: at.x - (at.x - shift.width) * by, height: at.y - (at.y - shift.height) * by), size)
      }
      .onEnded { _ in (pinching, pinched) = (false, 1) }
  }

  private var controls: some View {
    VStack(spacing: 14) {
      HStack {
        Image(systemName: "circle.fill").imageScale(.small).font(.caption2)
        Slider(value: $brush, in: 0.02...0.25) { Text("Brush Size") }.labelsHidden()
        Image(systemName: "circle.fill").font(.title3)
      }
      .foregroundStyle(.secondary)
      HStack {
        Picker("Tool", selection: $tool) {
          Label("Paint", systemImage: "paintbrush.pointed").tag(Tool.paint)
          Label("Erase", systemImage: "eraser").tag(Tool.erase)
          Label("Move", systemImage: "hand.draw").tag(Tool.move)
        }
        .pickerStyle(.segmented)
        .labelsHidden()
        Button("Select Subject", systemImage: "person.and.background.dotted") { Task { await find() } }
          .buttonStyle(.bordered)
          .disabled(finding || item == nil)
        Button("Invert", systemImage: "circle.lefthalf.filled.inverse") {
          marks.append(.inverted)
          undone = []
        }
        .labelStyle(.iconOnly)
        .buttonStyle(.bordered)
        .help("Paint What Isn't Painted")
        .disabled(!painted)
        Button("Clear", systemImage: "trash", action: clear)
          .labelStyle(.iconOnly)
          .buttonStyle(.bordered)
          .help("Clear the Mask")
          .disabled(!painted)
      }
    }
    .padding(.horizontal, 20)
    .padding(.bottom, 12)
  }

  private func brushing(_ size: CGSize) -> some Gesture {
    DragGesture(minimumDistance: 0)
      .onChanged { value in
        // A finger just put down has gone nowhere yet.
        if !pinching, !panning, value.translation == .zero { idle = false }
        guard !idle else { return }
        let point = CGPoint(x: value.location.x / size.width, y: value.location.y / size.height)
        if painting == nil { painting = Stroke(points: [point], width: brush / zoom, erases: tool == .erase) } else { painting!.points.append(point) }
      }
      .onEnded { _ in
        keep()
      }
  }

  private func paint(_ context: inout GraphicsContext, _ size: CGSize, with colour: GraphicsContext.Shading) {
    for mark in marks + (painting.map { [.stroke($0)] } ?? []) {
      switch mark {
      case .whole(let mask):
        context.blendMode = .copy
        context.fill(Path(CGRect(origin: .zero, size: size)), with: .color(.clear))
        context.blendMode = .normal
        context.drawLayer { layer in
          layer.clip(to: Path(CGRect(origin: .zero, size: size)))
          layer.draw(Image(decorative: mask, scale: 1), in: CGRect(origin: .zero, size: size))
          layer.blendMode = .sourceIn
          layer.fill(Path(CGRect(origin: .zero, size: size)), with: colour)
        }
      case .cleared:
        context.blendMode = .copy
        context.fill(Path(CGRect(origin: .zero, size: size)), with: .color(.clear))
      case .inverted:
        context.blendMode = .xor
        context.fill(Path(CGRect(origin: .zero, size: size)), with: colour)
      case .stroke(let stroke):
        var path = Path()
        let points = stroke.points.map { CGPoint(x: $0.x * size.width, y: $0.y * size.height) }
        path.addLines(points.count == 1 ? [points[0], points[0]] : points)
        context.blendMode = stroke.erases ? .destinationOut : .normal
        context.stroke(path, with: colour, style: StrokeStyle(lineWidth: stroke.width * size.width, lineCap: .round, lineJoin: .round))
      }
    }
  }

  private func load() async {
    await session.perform {
      let item = try await session.send(API.getMedia(id: id))
      self.item = item
      if marks.isEmpty, let held = composer.draft.mask, let mask = Self.image(held) { (marks, before) = ([.whole(mask)], 1) }
      picture = try await session.account.images.image(
        ImageRequest(media: id, .display, pixels: CGSize(width: 1600, height: 1600), fill: false))
    }
  }

  private func find() async {
    finding = true
    defer { finding = false }
    await session.perform {
      let data = try await session.send(API.postMediaMask(id: String(id)))
      if let mask = Self.subject(data) {
        marks.append(.whole(mask))
        undone = []
      }
    }
  }

  /// White where the picture may change, at its own size.
  private func finish() {
    guard let item else { return }
    guard painted else {
      composer.draft.mask = nil
      return dismiss()
    }
    let size = CGSize(width: item.shown.width, height: item.shown.height)
    let drawn = ImageRenderer(
      content: Canvas { context, size in paint(&context, size, with: .color(.white)) }.frame(width: size.width, height: size.height))
    drawn.scale = 1
    guard let image = drawn.cgImage, let png = Self.png(image) else { return }
    composer.paint("data:image/png;base64," + png.base64EncodedString())
    dismiss()
  }

  private static func png(_ image: CGImage) -> Data? {
    let data = NSMutableData()
    guard let to = CGImageDestinationCreateWithData(data, "public.png" as CFString, 1, nil) else { return nil }
    CGImageDestinationAddImage(to, image, nil)
    return CGImageDestinationFinalize(to) ? data as Data : nil
  }

  private static func image(_ address: String) -> CGImage? {
    guard let data = address.split(separator: ",").last.flatMap({ Data(base64Encoded: String($0)) }),
      let source = CGImageSourceCreateWithData(data as CFData, nil)
    else { return nil }
    return CGImageSourceCreateImageAtIndex(source, 0, nil)
  }

  /// Studio's black and white mask as one whose bright parts are solid and the rest clear.
  private static func subject(_ data: Data) -> CGImage? {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil), let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
    else { return nil }
    let (width, height) = (image.width, image.height)
    var grey = [UInt8](repeating: 0, count: width * height)
    let drawn: Void? = grey.withUnsafeMutableBytes { bytes in
      CGContext(
        data: bytes.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width,
        space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue
      )?.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    }
    guard drawn != nil else { return nil }
    let clear = grey.flatMap { [$0, $0, $0, $0] }
    guard let provider = CGDataProvider(data: Data(clear) as CFData) else { return nil }
    return CGImage(
      width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(),
      bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue), provider: provider, decode: nil,
      shouldInterpolate: true, intent: .defaultIntent)
  }
}

#if os(iOS)
  /// Two fingers dragging together, told of each move since the last.
  private struct TwoFingerPan: UIGestureRecognizerRepresentable {
    let moved: (CGSize) -> Void
    let ended: () -> Void

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
      func gestureRecognizer(_ one: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
    }

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
      let pan = UIPanGestureRecognizer()
      (pan.minimumNumberOfTouches, pan.maximumNumberOfTouches) = (2, 2)
      // A trackpad's scrolling too.
      pan.allowedScrollTypesMask = .all
      pan.cancelsTouchesInView = false
      pan.delegate = context.coordinator
      return pan
    }

    func handleUIGestureRecognizerAction(_ pan: UIPanGestureRecognizer, context: Context) {
      switch pan.state {
      case .began, .changed:
        let by = pan.translation(in: pan.view)
        pan.setTranslation(.zero, in: pan.view)
        moved(CGSize(width: by.x, height: by.y))
      case .ended, .cancelled, .failed: ended()
      default: break
      }
    }
  }
#else
  /// Scrolling over the picture, told of each move.
  private struct ScrollPan: NSViewRepresentable {
    let moved: (CGSize) -> Void

    func makeNSView(context: Context) -> ScrollView { ScrollView() }
    func updateNSView(_ view: ScrollView, context: Context) { view.moved = moved }

    final class ScrollView: NSView {
      var moved: (CGSize) -> Void = { _ in }
      private var monitor: Any?

      override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = window == nil ? nil : NSEvent.addLocalMonitorForEvents(matching: .scrollWheel) { [weak self] event in
          guard let self, event.window === window, bounds.contains(convert(event.locationInWindow, from: nil)) else { return event }
          moved(CGSize(width: event.scrollingDeltaX, height: event.scrollingDeltaY))
          return nil
        }
      }
    }
  }
#endif
