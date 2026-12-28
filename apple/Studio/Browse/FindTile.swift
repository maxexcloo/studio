import AVFoundation
import CoreImage
import StudioKit
import SwiftUI

/// What a tile says of a find beside its picture.
nonisolated struct FindMarks: Equatable {
  var liked = false
  var imported = false
  var busy = false
  /// What its file says of how it was made: Has Prompt, or Comfy where its settings are ComfyUI's.
  var made: String?
  /// Why its picture is blurred, if it is.
  var veil: String?
  /// What this Studio has of a model or makes of it: Installed, Works Here, Won't Run Here.
  var status: String?
  var good = false

  static let prompted = "Has Prompt"
  static let comfy = "Comfy"

  /// What a tile says after its name to VoiceOver.
  func value(of find: Find) -> String {
    let pictures = find.pictures
    var parts: [String] = []
    if pictures.first?.video == true { parts.append("Video") }
    if pictures.count > 1 { parts.append("\(pictures.count) items") }
    if liked { parts.append("Liked") }
    if imported { parts.append("Imported") }
    if let made { parts.append(made == Self.comfy ? "Has ComfyUI Metadata" : made) }
    if let status { parts.append(status) }
    if let veil { parts.append(veil) }
    return parts.joined(separator: ", ")
  }
}

#if os(iOS)
  typealias NativeView = UIView
  typealias NativeFont = UIFont
  typealias NativeColor = UIColor
  typealias TileLabel = UILabel
#else
  typealias NativeView = NSView
  typealias NativeFont = NSFont
  typealias NativeColor = NSColor
  final class TileLabel: NSTextField {
    override func accessibilityPerformPress() -> Bool { pressFind() }
  }
#endif

/// A find's picture or playing clip, with its marks and name over the corners. It is the system's own
/// layers and labels, reused as a grid scrolls, as SwiftUI takes longer than a frame to make a row.
final class FindTileView: NativeView {
  struct Look: Equatable {
    var badges = true
    var captions = true
    var type = DynamicTypeSize.large
    var corner = 0.0
    var selected: Bool?
  }

  private let picture = CALayer()
  private let shade = CAGradientLayer()
  /// Behind the marks at the top. A shadow drawn round every letter took longer than the rest of a tile.
  private let cap = CAGradientLayer()
  private let pill = CALayer()
  private let dim = CALayer()
  private var labels: [Part: TileLabel] = [:]
  private var texts: [Part: NSAttributedString] = [:]
  private enum Part { case marks, status, count, title, byline, likes, veil, tick }

  private var find: Find?
  private var marks = FindMarks()
  private var look = Look()
  var corner: Double { look.corner }
  private var showing: (address: String, request: ImageRequest, veiled: Bool)?
  private var loading: Task<Void, Never>?
  private var player: ClipView.Player?

  override init(frame: CGRect) {
    super.init(frame: frame)
    #if os(iOS)
      clipsToBounds = true
      isUserInteractionEnabled = false
      isAccessibilityElement = false
    #else
      wantsLayer = true
      layerContentsRedrawPolicy = .never
      root.masksToBounds = true
    #endif
    picture.contentsGravity = .resizeAspectFill
    picture.masksToBounds = true
    shade.colors = [CGColor(gray: 0, alpha: 0), CGColor(gray: 0, alpha: 0.65)]
    cap.colors = [CGColor(gray: 0, alpha: 0.4), CGColor(gray: 0, alpha: 0)]
    dim.backgroundColor = CGColor(gray: 0, alpha: 0.3)
    for layer in [picture, shade, cap, pill, dim] {
      layer.actions = ["contents": NSNull(), "bounds": NSNull(), "position": NSNull(), "hidden": NSNull(), "backgroundColor": NSNull(), "cornerRadius": NSNull()]
      root.addSublayer(layer)
    }
    for layer in [shade, cap, pill, dim] { layer.isHidden = true }
  }

  required init?(coder: NSCoder) { fatalError("made in code") }

  #if os(iOS)
    private var root: CALayer { layer }
    private var scale: Double { traitCollection.displayScale }
    override func layoutSubviews() {
      super.layoutSubviews()
      place()
    }
  #else
    private var root: CALayer { layer! }
    private var scale: Double { Double(window?.backingScaleFactor ?? 2) }
    override var isFlipped: Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    override func accessibilityPerformPress() -> Bool { pressFind() }
    override func layout() {
      super.layout()
      place()
    }
  #endif

  // MARK: Showing

  func show(_ find: Find, marks: FindMarks, look: Look, size: CGSize, session: Session) {
    if find != self.find || marks != self.marks || look != self.look {
      if find.id != self.find?.id { play(false, session) }
      (self.find, self.marks, self.look) = (find, marks, look)
      // Each layer is rounded itself, as clipping the whole tile takes a pass of its own.
      for layer in [picture, shade, cap, dim] { layer.cornerRadius = look.corner }
      player?.layer.cornerRadius = look.corner
      write(find)
    }
    if let first = find.pictures.first { load(first.thumbnail, size, session.account.images) }
  }

  func clear() {
    loading?.cancel()
    (showing, find) = (nil, nil)
    picture.contents = nil
    player?.stop()
    player?.layer.removeFromSuperlayer()
    player = nil
  }

  func play(_ on: Bool, _ session: Session) {
    let on = on && marks.veil == nil
    guard on != (player != nil) else { return }
    if on, let clip = find?.pictures.first?.clip, let asset = session.clip(clip) {
      let next = ClipView.Player(asset)
      next.layer.frame = bounds
      (next.layer.cornerRadius, next.layer.masksToBounds) = (look.corner, true)
      next.layer.actions = ["bounds": NSNull(), "position": NSNull(), "cornerRadius": NSNull()]
      root.insertSublayer(next.layer, above: picture)
      player = next
    } else {
      player?.stop()
      player?.layer.removeFromSuperlayer()
      player = nil
    }
  }

  private func load(_ address: String, _ size: CGSize, _ images: ImagePipeline) {
    let request = ImageRequest(address: address, pixels: CGSize(width: size.width * scale, height: size.height * scale))
    let veiled = marks.veil != nil
    if let showing, showing.request == request, showing.veiled == veiled { return }
    // The copy for another size stays until this one is ready, so a resize never flashes.
    let same = showing?.address == address && showing?.veiled == veiled
    loading?.cancel()
    showing = (address, request, veiled)
    if !veiled, let ready = images.cached(request) { return picture.contents = ready }
    if !same {
      picture.contents = nil
      picture.backgroundColor = NativeColor.gray.withAlphaComponent(0.2).cgColor
    }
    loading = Task { [weak self] in
      guard let image = try? await images.image(request) else {
        if !Task.isCancelled { self?.fail() }
        return
      }
      let shown = veiled ? await Self.blurred(image) : image
      if !Task.isCancelled { self?.picture.contents = shown }
    }
  }

  private func fail() {
    showing = nil
    if marks.veil == nil { set(.veil, TileText.text([.symbol("photo.badge.exclamationmark")], .title3)) }
    turn()
  }

  private static let context = CIContext()

  @concurrent private static func blurred(_ image: CGImage) async -> CGImage? {
    let whole = CIImage(cgImage: image)
    let blurred = whole.clampedToExtent().applyingGaussianBlur(sigma: whole.extent.width / 14)
    return await context.createCGImage(blurred, from: whole.extent)
  }

  // MARK: Words

  private func write(_ find: Find) {
    let pictures = find.pictures
    let badges = look.badges && look.selected == nil
    var marked: [TileText.Piece] = []
    if marks.busy { marked.append(.symbol("arrow.down.circle.dotted")) }
    if let made = marks.made { marked.append(made == FindMarks.comfy ? .words(made) : .symbol("sparkles")) }
    if marks.liked { marked.append(.symbol("hand.thumbsup.fill")) }
    if marks.imported { marked.append(.symbol("checkmark.circle.fill")) }
    set(.marks, badges && !marked.isEmpty ? TileText.text(marked, .caption2) : nil)
    set(.status, badges ? marks.status.map { TileText.text([.words($0)], .caption2) } : nil)
    pill.isHidden = !badges || marks.status == nil
    pill.backgroundColor = marks.good ? NativeColor.systemGreen.withAlphaComponent(0.85).cgColor : CGColor(gray: 0, alpha: 0.5)

    var counts: [TileText.Piece] = []
    if pictures.count > 1 { counts += [.symbol("square.on.square"), .words("\(pictures.count)")] }
    if let first = pictures.first, first.video {
      if let seconds = first.seconds, seconds > 0 {
        counts.append(.words("\(Int(seconds) / 60):\(String(format: "%02d", Int(seconds) % 60))"))
      } else {
        counts.append(.symbol("play.fill"))
      }
    }
    set(.count, badges && !counts.isEmpty ? TileText.text(counts, .caption2) : nil)

    cap.isHidden = (!badges || marked.isEmpty && counts.isEmpty) && look.selected == nil && marks.veil == nil

    let captioned = look.captions && !pictures.isEmpty
    let media = if case .media = find { true } else { false }
    set(.title, captioned && !media ? TileText.text([.words(find.title)], .caption1) : nil)
    set(.byline, captioned ? TileText.text([.words(find.byline)], .caption1, heavy: false) : nil)
    let likes = find.likes ?? 0
    set(.likes, captioned && likes > 0
      ? TileText.text([.symbol(find.site == .reddit ? "arrow.up" : "hand.thumbsup"), .words(TileText.short(likes))], .caption1, heavy: false) : nil)
    shade.isHidden = !captioned

    set(.veil, marks.veil.map { TileText.text([.symbol("eye.slash"), .words($0)], .caption1) })
    set(.tick, look.selected.map { TileText.text([.symbol($0 ? "checkmark.circle.fill" : "circle")], .title3) })
    dim.isHidden = look.selected != true
    turn()
  }

  private func turn() {
    #if os(iOS)
      setNeedsLayout()
    #else
      needsLayout = true
    #endif
  }

  private func set(_ part: Part, _ text: NSAttributedString?) {
    texts[part] = text
    guard text != nil || labels[part] != nil else { return }
    let label = labels[part] ?? make(part)
    label.isHidden = text == nil
    guard let text else { return }
    label.write(text)
  }

  private func make(_ part: Part) -> TileLabel {
    let label = TileText.label(lines: part == .title ? 2 : 1)
    labels[part] = label
    addSubview(label)
    return label
  }

  // MARK: Placing

  private func place() {
    let bounds = bounds
    guard bounds.width > 0 else { return }
    (picture.frame, dim.frame) = (bounds, bounds)
    player?.layer.frame = bounds
    cap.frame = CGRect(x: 0, y: 0, width: bounds.width, height: 44)
    let edge = 8.0
    let room = bounds.width - edge * 2

    var x = edge
    let count = size(.count, room)
    if let size = size(.marks, room) {
      labels[.marks]?.frame = CGRect(x: x, y: edge, width: size.width, height: size.height)
      x += size.width + 6
    }
    if let size = size(.status, max(20, room - x - (count?.width ?? 0) - 6)) {
      let frame = CGRect(x: x + 6, y: edge, width: size.width, height: size.height)
      labels[.status]?.frame = frame
      pill.frame = frame.insetBy(dx: -6, dy: -2)
      pill.cornerRadius = pill.bounds.height / 2
    }
    if let count { labels[.count]?.frame = CGRect(x: bounds.maxX - edge - count.width, y: edge, width: count.width, height: count.height) }
    if let tick = size(.tick, room) { labels[.tick]?.frame = CGRect(x: bounds.maxX - edge - tick.width, y: edge, width: tick.width, height: tick.height) }

    var y = bounds.maxY - edge
    let likes = size(.likes, room)
    if let byline = size(.byline, max(10, room - (likes.map { $0.width + 6 } ?? 0))) {
      y -= byline.height
      labels[.byline]?.frame = CGRect(x: edge, y: y, width: byline.width, height: byline.height)
      if let likes { labels[.likes]?.frame = CGRect(x: bounds.maxX - edge - likes.width, y: y, width: likes.width, height: likes.height) }
    }
    if let title = size(.title, room) {
      y -= title.height + 1
      labels[.title]?.frame = CGRect(x: edge, y: y, width: room, height: title.height)
    }
    if !shade.isHidden { shade.frame = CGRect(x: 0, y: y - 24, width: bounds.width, height: bounds.maxY - y + 24) }
    if let veil = size(.veil, room) {
      labels[.veil]?.frame = CGRect(x: bounds.midX - veil.width / 2, y: bounds.midY - veil.height / 2, width: veil.width, height: veil.height)
    }
  }

  private func size(_ part: Part, _ width: Double) -> CGSize? {
    guard texts[part] != nil, let label = labels[part] else { return nil }
    return TileText.fit(label, width)
  }
}

/// Words and symbols for the labels of tiles and cards.
enum TileText {
  enum Piece {
    case symbol(String), words(String)
  }

  private static var symbols: [String: NSTextAttachment] = [:]

  static func text(_ pieces: [Piece], _ style: NativeFont.TextStyle, heavy: Bool = true, color: NativeColor = .white) -> NSAttributedString {
    let font = font(style, heavy)
    let whole = NSMutableAttributedString()
    for (index, piece) in pieces.enumerated() {
      if index > 0 { whole.append(NSAttributedString(string: " ")) }
      switch piece {
      case .symbol(let name): whole.append(NSAttributedString(attachment: symbol(name, font, color)))
      case .words(let words): whole.append(NSAttributedString(string: words))
      }
    }
    whole.addAttributes([.font: font, .foregroundColor: color], range: NSRange(location: 0, length: whole.length))
    return whole
  }

  static func font(_ style: NativeFont.TextStyle, _ heavy: Bool) -> NativeFont {
    let weight = heavy ? NativeFont.Weight.semibold : .regular
    #if os(iOS)
      let size: Double =
        switch style {
        case .title3: 20
        case .subheadline: 15
        case .footnote: 13
        case .caption2: 11
        default: 12
        }
      return UIFontMetrics(forTextStyle: style).scaledFont(for: .systemFont(ofSize: size, weight: weight), maximumPointSize: size * 1.5)
    #else
      let size: Double =
        switch style {
        case .title3: 17
        case .subheadline: 13
        case .caption2: 11
        default: 12
        }
      return .systemFont(ofSize: size, weight: weight)
    #endif
  }

  private static func symbol(_ name: String, _ font: NativeFont, _ color: NativeColor) -> NSTextAttachment {
    let key = "\(name) \(font.pointSize) \(color.hash)"
    if let made = symbols[key] { return made }
    let attachment = NSTextAttachment()
    #if os(iOS)
      attachment.image = UIImage(systemName: name, withConfiguration: UIImage.SymbolConfiguration(font: font, scale: .small))?
        .withTintColor(color, renderingMode: .alwaysOriginal)
    #else
      attachment.image = NSImage(systemSymbolName: name, accessibilityDescription: nil)?
        .withSymbolConfiguration(.init(pointSize: font.pointSize, weight: .semibold, scale: .small).applying(.init(paletteColors: [color])))
    #endif
    symbols[key] = attachment
    return attachment
  }

  /// 1234 as 1.2K, without the formatter's cost on every tile.
  static func short(_ count: Int) -> String {
    switch count {
    case ..<1000: "\(count)"
    case ..<10_000: String(format: "%.1fK", Double(count / 100) / 10).replacing(".0K", with: "K")
    case ..<1_000_000: "\(count / 1000)K"
    default: String(format: "%.1fM", Double(count / 100_000) / 10).replacing(".0M", with: "M")
    }
  }

  /// A label of so many lines, or as many as fit for none.
  static func label(lines: Int) -> TileLabel {
    #if os(iOS)
      let label = UILabel()
      label.numberOfLines = lines
      label.isAccessibilityElement = false
    #else
      let label = lines == 1 ? TileLabel(labelWithString: "") : TileLabel(wrappingLabelWithString: "")
      label.maximumNumberOfLines = lines
      label.cell?.truncatesLastVisibleLine = true
      if lines == 1 { label.lineBreakMode = .byTruncatingTail }
      label.isSelectable = false
      label.setAccessibilityElement(false)
    #endif
    return label
  }

  static func fit(_ label: TileLabel, _ width: Double) -> CGSize {
    let fit = label.sizeThatFits(CGSize(width: width, height: 1000))
    return CGSize(width: min(fit.width.rounded(.up), width), height: fit.height.rounded(.up))
  }
}

extension TileLabel {
  func write(_ text: NSAttributedString) {
    #if os(iOS)
      attributedText = text
    #else
      attributedStringValue = text
    #endif
  }
}
