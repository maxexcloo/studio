import StudioKit
import SwiftUI

/// Paints what an edit may change over its picture: a finger, Pencil or pointer paints, and Find Subject
/// fills in the main thing in it.
struct MaskEditor: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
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
  }

  @State private var item: StoreMedia?
  @State private var picture: CGImage?
  @State private var marks: [Mark] = []
  @State private var undone: [Mark] = []
  @State private var painting: Stroke?
  @State private var brush = 0.08
  @State private var erases = false
  @State private var finding = false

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
            .gesture(brushing(size))
            .accessibilityLabel("Mask")
          }
          .frame(width: size.width, height: size.height)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
          ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        }
      }
      .padding(12)
      controls
    }
    .navigationTitle("Paint Mask")
    .toolbar {
      ToolbarItemGroup(placement: .primaryAction) {
        Button("Undo", systemImage: "arrow.uturn.backward") { if let last = marks.popLast() { undone.append(last) } }
          .disabled(marks.isEmpty)
          .keyboardShortcut("z")
        Button("Redo", systemImage: "arrow.uturn.forward") { if let last = undone.popLast() { marks.append(last) } }
          .disabled(undone.isEmpty)
          .keyboardShortcut("z", modifiers: [.command, .shift])
        Button("Done", role: .confirm) { finish() }.disabled(marks.isEmpty)
      }
    }
    #if os(iOS)
      // Pencil's own shortcuts change tool, unless they are turned off in Settings.
      .onPencilDoubleTap { _ in if doubleTap != .ignore { erases.toggle() } }
      .onPencilSqueeze { if case .ended = $0, squeeze != .ignore { erases.toggle() } }
    #endif
    .task { await load() }
  }

  private var controls: some View {
    VStack(spacing: 14) {
      HStack {
        Image(systemName: "circle.fill").font(.system(size: 6))
        Slider(value: $brush, in: 0.02...0.25) { Text("Brush Size") }.labelsHidden()
        Image(systemName: "circle.fill").font(.system(size: 18))
      }
      .foregroundStyle(.secondary)
      HStack {
        Picker("Tool", selection: $erases) {
          Label("Paint", systemImage: "paintbrush.pointed").tag(false)
          Label("Erase", systemImage: "eraser").tag(true)
        }
        .pickerStyle(.segmented)
        .labelsHidden()
        Button("Find Subject", systemImage: "person.and.background.dotted") { Task { await find() } }
          .buttonStyle(.bordered)
          .disabled(finding || item == nil)
        Button("Invert", systemImage: "circle.lefthalf.filled.inverse") {
          marks.append(.inverted)
          undone = []
        }
        .labelStyle(.iconOnly)
        .buttonStyle(.bordered)
        .help("Paint What Isn't Painted")
        .disabled(marks.isEmpty)
      }
    }
    .padding(.horizontal, 20)
    .padding(.bottom, 12)
  }

  private func brushing(_ size: CGSize) -> some Gesture {
    DragGesture(minimumDistance: 0)
      .onChanged { value in
        let point = CGPoint(x: value.location.x / size.width, y: value.location.y / size.height)
        if painting == nil { painting = Stroke(points: [point], width: brush, erases: erases) } else { painting!.points.append(point) }
      }
      .onEnded { _ in
        if let painting { marks.append(.stroke(painting)) }
        painting = nil
        undone = []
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
      if marks.isEmpty, let kept = composer.draft.mask, let mask = Self.image(kept) { marks = [.whole(mask)] }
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
