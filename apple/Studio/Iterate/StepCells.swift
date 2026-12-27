import StudioKit
import SwiftUI

#if os(iOS)
  typealias PlatformView = UIView
  typealias PlatformFont = UIFont
  typealias PlatformColor = UIColor
  typealias PlatformLabel = UILabel

  extension UIColor {
    fileprivate static var quiet: UIColor { .secondaryLabel }
    fileprivate static var loud: UIColor { .label }
  }
#else
  typealias PlatformView = NSView
  typealias PlatformFont = NSFont
  typealias PlatformColor = NSColor
  typealias PlatformLabel = NSTextField

  extension NSColor {
    fileprivate static var quiet: NSColor { .secondaryLabelColor }
    fileprivate static var loud: NSColor { .labelColor }
  }
#endif

extension PlatformLabel {
  fileprivate static func made(lines: Int = 1) -> PlatformLabel {
    #if os(iOS)
      let label = UILabel()
      label.numberOfLines = lines
      label.isAccessibilityElement = false
    #else
      let label = NSTextField(labelWithString: "")
      label.maximumNumberOfLines = lines
      label.cell?.truncatesLastVisibleLine = true
      label.lineBreakMode = lines == 1 ? .byTruncatingTail : .byWordWrapping
    #endif
    return label
  }

  fileprivate func write(_ value: String, _ font: PlatformFont, _ color: PlatformColor) {
    #if os(iOS)
      if text != value { text = value }
      if self.font != font { self.font = font }
      textColor = color
    #else
      if stringValue != value { stringValue = value }
      if self.font != font { self.font = font }
      textColor = color
    #endif
  }
}

/// What a step says over its results.
struct StepWords: Equatable {
  /// The session its picture came from.
  var source: String?
  var change = ""
  var status = ""
  var working = false
  let text: String
  var problem: String?

  #if os(iOS)
    static func small() -> PlatformFont { .preferredFont(forTextStyle: .footnote) }

    static func medium() -> PlatformFont {
      let font = PlatformFont.preferredFont(forTextStyle: .subheadline)
      return .systemFont(ofSize: font.pointSize, weight: .medium)
    }
  #else
    // The Mac's text has one size, and looking a font up takes a while.
    private static let smallFont = PlatformFont.preferredFont(forTextStyle: .footnote)
    private static let mediumFont = PlatformFont.systemFont(
      ofSize: PlatformFont.preferredFont(forTextStyle: .subheadline).pointSize, weight: .medium)
    static func small() -> PlatformFont { smallFont }
    static func medium() -> PlatformFont { mediumFont }
  #endif

  init(_ step: Step, source: String?) {
    self.source = source
    change = step.varied ? "" : step.change ?? ""
    status = step.status
    working = !step.waiting.isEmpty
    text = step.heading
    if status == "Failed" { problem = step.jobs.first?.reason }
  }

  static func line(_ font: PlatformFont) -> Double {
    #if os(iOS)
      font.lineHeight.rounded(.up)
    #else
      (font.ascender - font.descender + font.leading).rounded(.up)
    #endif
  }

  private struct Room: Hashable {
    let text: String
    let font: PlatformFont
    let width: Double
  }
  private static var rooms: [Room: Double] = [:]

  /// Measured once, as steps are arranged, and not again as they scroll in.
  private static func room(_ text: String, _ font: PlatformFont, width: Double) -> Double {
    let key = Room(text: text, font: font, width: width)
    if let known = rooms[key] { return known }
    let height = NSAttributedString(string: text, attributes: [.font: font])
      .boundingRect(with: CGSize(width: width, height: .greatestFiniteMagnitude), options: [.usesLineFragmentOrigin, .usesFontLeading], context: nil)
      .height.rounded(.up)
    if rooms.count > 1000 { rooms = [:] }
    rooms[key] = height
    return height
  }

  /// The height of each of its parts, none for one it hasn't.
  func heights(width: Double, whole: Bool) -> (source: Double, change: Double, text: Double, problem: Double) {
    let (small, medium) = (Self.small(), Self.medium())
    // Two lines need no more than this measured, however long the prompt.
    let words = whole ? text : String(text.prefix(Int(width)))
    let full = text.isEmpty ? 0 : Self.room(words, medium, width: width - (PlatformLabel.inset * 2))
    return (
      source == nil ? 0 : max(Self.line(small) + 8, 28), change.isEmpty && status.isEmpty ? 0 : Self.line(small) + 2,
      whole ? full + 2 : min(full, Self.line(medium) * 2 + 2), problem.map { Self.room($0, small, width: width - 4) + 2 } ?? 0
    )
  }

  func height(width: Double, whole: Bool) -> Double {
    let each = heights(width: width, whole: whole)
    return each.source + each.change + each.text + each.problem
  }
}

extension PlatformLabel {
  /// The room a label keeps each side of its words.
  fileprivate static var inset: Double {
    #if os(iOS)
      0
    #else
      2
    #endif
  }
}

/// A step's words, in a cell reused as steps scroll. A click or tap on it shows a long prompt whole.
final class StepHeading: PlatformView {
  private let change = PlatformLabel.made()
  private let status = PlatformLabel.made()
  private let text = PlatformLabel.made(lines: 0)
  private let problem = PlatformLabel.made(lines: 0)
  private lazy var source: StepButton = {
    let button = StepButton("", "arrow.turn.left.up", bare: true)
    addSubview(button)
    return button
  }()
  #if os(iOS)
    private lazy var spinner: UIActivityIndicatorView = {
      let spinner = UIActivityIndicatorView(style: .medium)
      spinner.transform = CGAffineTransform(scaleX: 0.7, y: 0.7)
      addSubview(spinner)
      return spinner
    }()
  #else
    private lazy var spinner: NSProgressIndicator = {
      let spinner = NSProgressIndicator()
      spinner.style = .spinning
      spinner.controlSize = .mini
      addSubview(spinner)
      return spinner
    }()
  #endif
  private var words = StepWords(text: "")
  private var whole = false
  private var spins = false

  override init(frame: CGRect) {
    super.init(frame: frame)
    for label in [change, status, text, problem] { addSubview(label) }
    #if os(iOS)
      text.isAccessibilityElement = true
      text.accessibilityTraits = .header
      problem.isAccessibilityElement = true
    #else
      for label in [change, status] { label.setAccessibilityElement(false) }
      text.setAccessibilityRole(NSAccessibility.Role(rawValue: "AXHeading"))
    #endif
  }

  required init?(coder: NSCoder) { fatalError("made in code") }

  func show(_ words: StepWords, whole: Bool, from: @escaping () -> Void) {
    let (small, medium) = (StepWords.small(), StepWords.medium())
    (self.words, self.whole) = (words, whole)
    change.write(words.change, small, .quiet)
    status.write(words.status, small, words.problem == nil ? .quiet : .systemRed)
    text.write(words.text, medium, .loud)
    problem.write(words.problem ?? "", small, .systemRed)
    problem.isHidden = words.problem == nil
    change.isHidden = words.change.isEmpty
    status.isHidden = words.status.isEmpty
    if let name = words.source {
      source.title = "From \(name)"
      source.run = from
    }
    if words.source != nil || source(shown: false) { source.isHidden = words.source == nil }
    if words.working != spins {
      spins = words.working
      spinner.isHidden = !spins
      #if os(iOS)
        if spins { spinner.startAnimating() } else { spinner.stopAnimating() }
      #else
        if spins { spinner.startAnimation(nil) } else { spinner.stopAnimation(nil) }
      #endif
    }
    let said = [words.change, words.status].filter { !$0.isEmpty }.joined(separator: ", ")
    #if os(iOS)
      text.accessibilityValue = said
      setNeedsLayout()
    #else
      text.setAccessibilityHelp(said)
      needsLayout = true
    #endif
  }

  /// Whether the source button has been made, without making it.
  private func source(shown: Bool) -> Bool { subviews.contains { $0 is StepButton } }

  private func arrange() {
    let each = words.heights(width: bounds.width, whole: whole)
    var y = 0.0
    if words.source != nil {
      source.frame = CGRect(x: 0, y: 0, width: min(source.wants, bounds.width), height: each.source)
      y += each.source
    }
    let said = words.status.isEmpty ? 0 : status.intrinsicContentSize.width.rounded(.up)
    status.frame = CGRect(x: bounds.width - said, y: y, width: said, height: each.change)
    if spins {
      let size = spinner.intrinsicContentSize.width
      spinner.frame = CGRect(x: bounds.width - said - size - 4, y: y + (each.change - size) / 2, width: size, height: size)
    }
    change.frame = CGRect(x: 0, y: y, width: max(0, bounds.width - said - 28), height: each.change)
    y += each.change
    text.frame = CGRect(x: 0, y: y, width: bounds.width, height: each.text)
    problem.frame = CGRect(x: 0, y: y + each.text, width: bounds.width, height: each.problem)
  }

  #if os(iOS)
    override func layoutSubviews() {
      super.layoutSubviews()
      text.numberOfLines = whole ? 0 : 2
      arrange()
    }
  #else
    override var isFlipped: Bool { true }

    override func layout() {
      super.layout()
      text.maximumNumberOfLines = whole ? 0 : 2
      arrange()
    }
  #endif
}

extension StepWords {
  fileprivate init(text: String) { self.text = text }
}

/// What a step, or one picture of a varied step, can have done next.
enum StepNext {
  case vary, edit, branch

  var title: String {
    switch self {
    case .vary: "Vary"
    case .edit: "Edit Prompt"
    case .branch: "Continue From Here"
    }
  }

  /// Its title where the whole one doesn't fit.
  var short: String { self == .branch ? "Continue" : title }

  var symbol: String {
    switch self {
    case .vary: "shuffle"
    case .edit: "pencil"
    case .branch: "arrow.triangle.branch"
    }
  }
}

/// A step's own actions under its results, wrapped where one row can't hold them.
final class StepActions: PlatformView {
  private var buttons: [StepNext: StepButton] = [:]
  private lazy var bin: StepButton = {
    let button = StepButton("", "trash", says: "Delete Step")
    addSubview(button)
    return button
  }()
  private var nexts: [StepNext] = []
  private var deletes = false

  private static let gap = 8.0
  private static let bin = 44.0

  static func arrange(_ nexts: [StepNext], width: Double, deletes: Bool) -> (titles: [String], frames: [CGRect], height: Double) {
    let room = width - (deletes ? bin + gap : 0)
    func line(_ titles: [String]) -> [Double] { zip(titles, nexts).map { StepButton.width($0, $1.symbol) } }
    var titles = nexts.map(\.title)
    var widths = line(titles)
    if widths.reduce(0, +) + gap * Double(nexts.count - 1) > room {
      titles = nexts.map(\.short)
      widths = line(titles)
    }
    let tall = StepButton.height
    var frames: [CGRect] = []
    var (x, y) = (0.0, 0.0)
    for width in widths {
      if x > 0, x + width > room { (x, y) = (0, y + tall + gap) }
      frames.append(CGRect(x: x, y: y, width: min(width, room), height: tall))
      x += width + gap
    }
    return (titles, frames, y + tall)
  }

  func show(_ nexts: [StepNext], deletes: Bool, run: @escaping (StepNext) -> Void, delete: @escaping () -> Void) {
    if nexts != self.nexts || deletes != self.deletes {
      (self.nexts, self.deletes) = (nexts, deletes)
      for (next, button) in buttons { button.isHidden = !nexts.contains(next) }
      for next in nexts where buttons[next] == nil {
        let button = StepButton(next.title, next.symbol, says: next.title)
        addSubview(button)
        buttons[next] = button
      }
    }
    for next in nexts { buttons[next]?.run = { run(next) } }
    bin.isHidden = !deletes
    bin.run = delete
    #if os(iOS)
      setNeedsLayout()
      accessibilityElements = nexts.compactMap { buttons[$0] } + (deletes ? [bin] : [])
    #else
      needsLayout = true
    #endif
  }

  private func arrange() {
    let places = Self.arrange(nexts, width: bounds.width, deletes: deletes)
    for (at, next) in nexts.enumerated() {
      buttons[next]?.title = places.titles[at]
      buttons[next]?.frame = places.frames[at]
    }
    bin.frame = CGRect(x: bounds.width - Self.bin, y: 0, width: Self.bin, height: StepButton.height)
  }

  #if os(iOS)
    override func layoutSubviews() {
      super.layoutSubviews()
      arrange()
    }
  #else
    override var isFlipped: Bool { true }

    override func layout() {
      super.layout()
      arrange()
    }
  #endif
}

/// The same for one picture of a varied step, under it, as each has a prompt of its own.
final class StepNexts: PlatformView {
  static let height = 44.0
  private var buttons: [StepButton] = []

  func show(_ nexts: [StepNext], of item: StoreMedia, run: @escaping (StepNext) -> Void) {
    while buttons.count < nexts.count {
      let button = StepButton("", "", bare: true)
      addSubview(button)
      buttons.append(button)
    }
    for (at, button) in buttons.enumerated() {
      button.isHidden = at >= nexts.count
      guard at < nexts.count else { continue }
      button.show(nexts[at].symbol, says: nexts[at].title)
      button.run = { run(nexts[at]) }
    }
    #if os(iOS)
      setNeedsLayout()
    #else
      needsLayout = true
    #endif
  }

  private func arrange() {
    let shown = buttons.filter { !$0.isHidden }
    let width = min(bounds.width / Double(max(shown.count, 1)), 64)
    for (at, button) in shown.enumerated() { button.frame = CGRect(x: Double(at) * width, y: 0, width: width, height: bounds.height) }
  }

  #if os(iOS)
    override func layoutSubviews() {
      super.layoutSubviews()
      arrange()
    }
  #else
    override var isFlipped: Bool { true }

    override func layout() {
      super.layout()
      arrange()
    }
  #endif
}

/// A system button in a reused cell: a quiet capsule, or its symbol or words alone where `bare`.
#if os(iOS)
  final class StepButton: UIButton {
    var run: () -> Void = {}

    init(_ title: String, _ symbol: String, says: String? = nil, bare: Bool = false) {
      super.init(frame: .zero)
      var look = bare ? UIButton.Configuration.plain() : .gray()
      look.cornerStyle = .capsule
      look.title = title.isEmpty ? nil : title
      look.image = symbol.isEmpty ? nil : UIImage(systemName: symbol)
      look.imagePadding = 4
      look.titleLineBreakMode = .byTruncatingTail
      // A symbol alone keeps to its cell; one beside a title grows with it.
      let most = title.isEmpty && !symbol.isEmpty || bare ? 26.0 : 60
      look.preferredSymbolConfigurationForImage = UIImage.SymbolConfiguration(pointSize: min(StepWords.small().pointSize, most))
      look.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer {
        var next = $0
        next.font = StepWords.small()
        return next
      }
      look.contentInsets = NSDirectionalEdgeInsets(top: 4, leading: bare ? 0 : 10, bottom: 4, trailing: bare ? 0 : 10)
      if !bare { look.baseForegroundColor = .label }
      configuration = look
      accessibilityLabel = says
      isPointerInteractionEnabled = true
      showsLargeContentViewer = true
      addInteraction(UILargeContentViewerInteraction())
      addAction(UIAction { [unowned self] _ in run() }, for: .primaryActionTriggered)
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    var title: String {
      get { configuration?.title ?? "" }
      set { if title != newValue { configuration?.title = newValue } }
    }

    func show(_ symbol: String, says: String) {
      guard accessibilityLabel != says else { return }
      configuration?.image = UIImage(systemName: symbol)
      accessibilityLabel = says
    }

    var wants: Double { intrinsicContentSize.width.rounded(.up) }

    /// A finger's width, however small it is drawn.
    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
      bounds.insetBy(dx: 0, dy: min(0, (bounds.height - 44) / 2)).contains(point)
    }

    static var height: Double { max(34, StepWords.line(StepWords.small()) + 14) }
  }
#else
  /// A step's button, drawn once for each title and look: the system's own redraws whenever a cell comes
  /// back into use, which takes most of a frame for a row of them.
  final class StepButton: NSView {
    var run: () -> Void = {}
    var title: String { didSet { if title != oldValue { needsDisplay = true } } }
    private var symbol: String
    private let bare: Bool
    private var over = false { didSet { if over != oldValue { needsDisplay = true } } }
    private var down = false { didSet { if down != oldValue { needsDisplay = true } } }

    init(_ title: String, _ symbol: String, says: String? = nil, bare: Bool = false) {
      (self.title, self.symbol, self.bare) = (title, symbol, bare)
      super.init(frame: .zero)
      wantsLayer = true
      layerContentsRedrawPolicy = .onSetNeedsDisplay
      layer?.contentsGravity = bare && title.isEmpty && symbol != "arrow.turn.left.up" ? .center : .left
      setAccessibilityElement(true)
      setAccessibilityRole(.button)
      if let says { name(says) }
      addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeInKeyWindow, .inVisibleRect], owner: self))
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    private func name(_ says: String) {
      setAccessibilityLabel(says)
      toolTip = says
    }

    func show(_ symbol: String, says: String) {
      guard toolTip != says else { return }
      self.symbol = symbol
      name(says)
      needsDisplay = true
    }

    override func accessibilityLabel() -> String? { super.accessibilityLabel() ?? title }

    var wants: Double { Self.words(title, symbol, bare: bare, color: .labelColor).size().width.rounded(.up) + (bare ? 0 : 24) }

    static let height = 28.0

    // MARK: Drawing

    private struct Look: Hashable {
      let title, symbol, appearance: String
      let bare, over, down: Bool
      let width, scale: Double
    }
    private static var looks: [Look: CGImage] = [:]

    private static func words(_ title: String, _ symbol: String, bare: Bool, color: NSColor) -> NSAttributedString {
      let font = StepWords.small()
      let whole = NSMutableAttributedString()
      let look = NSImage.SymbolConfiguration(pointSize: font.pointSize + (title.isEmpty ? 3 : 1), weight: .regular)
        .applying(NSImage.SymbolConfiguration(paletteColors: [color]))
      if let image = NSImage(systemSymbolName: symbol, accessibilityDescription: nil)?.withSymbolConfiguration(look) {
        let held = NSTextAttachment()
        held.image = image
        held.bounds = CGRect(x: 0, y: (font.capHeight - image.size.height) / 2, width: image.size.width, height: image.size.height)
        whole.append(NSAttributedString(attachment: held))
        if !title.isEmpty { whole.append(NSAttributedString(string: "\u{2009}\u{2009}")) }
      }
      whole.append(NSAttributedString(string: title))
      whole.addAttributes([.font: font, .foregroundColor: color], range: NSRange(location: 0, length: whole.length))
      return whole
    }

    override var wantsUpdateLayer: Bool { true }

    override func updateLayer() {
      let scale = Double(window?.backingScaleFactor ?? 2)
      let look = Look(
        title: title, symbol: symbol, appearance: effectiveAppearance.name.rawValue, bare: bare, over: over, down: down,
        width: bounds.width, scale: scale)
      layer?.contentsScale = scale
      if let known = Self.looks[look] {
        layer?.contents = known
        return
      }
      guard bounds.width > 0, bounds.height > 0,
        let sheet = NSBitmapImageRep(
          bitmapDataPlanes: nil, pixelsWide: Int(bounds.width * scale), pixelsHigh: Int(bounds.height * scale), bitsPerSample: 8,
          samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)
      else { return }
      sheet.size = bounds.size
      NSGraphicsContext.saveGraphicsState()
      NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: sheet)
      effectiveAppearance.performAsCurrentDrawingAppearance { [bounds, bare, over, down, title, symbol] in
        if !bare || over {
          (down ? NSColor.systemFill : over ? .secondarySystemFill : .tertiarySystemFill).setFill()
          let high = min(bounds.height, Self.height)
          let shape = CGRect(x: 0, y: (bounds.height - high) / 2, width: bounds.width, height: high)
          NSBezierPath(roundedRect: shape, xRadius: high / 2, yRadius: high / 2).fill()
        }
        let source = symbol == "arrow.turn.left.up"
        let words = Self.words(title, symbol, bare: bare, color: source ? .controlAccentColor : bare ? .secondaryLabelColor : .labelColor)
        let size = words.size()
        let x = source ? 0 : max(0, (bounds.width - size.width) / 2)
        words.draw(
          with: CGRect(x: x, y: (bounds.height - size.height) / 2, width: bounds.width - x, height: size.height),
          options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine])
      }
      NSGraphicsContext.restoreGraphicsState()
      let image = sheet.cgImage
      if Self.looks.count > 200 { Self.looks = [:] }
      Self.looks[look] = image
      layer?.contents = image
    }

    override func setFrameSize(_ size: NSSize) {
      if size != frame.size { needsDisplay = true }
      super.setFrameSize(size)
    }

    override func viewDidChangeEffectiveAppearance() { needsDisplay = true }

    // MARK: Pointer & keys

    override func mouseEntered(with event: NSEvent) { over = true }
    override func mouseExited(with event: NSEvent) { over = false }
    override func mouseDown(with event: NSEvent) { down = true }

    override func mouseUp(with event: NSEvent) {
      down = false
      if bounds.contains(convert(event.locationInWindow, from: nil)) { run() }
    }

    override var acceptsFirstResponder: Bool { NSApp.isFullKeyboardAccessEnabled }
    override var canBecomeKeyView: Bool { NSApp.isFullKeyboardAccessEnabled && !isHiddenOrHasHiddenAncestor }
    override var focusRingMaskBounds: NSRect { bounds }
    override func drawFocusRingMask() { NSBezierPath(roundedRect: bounds, xRadius: bounds.height / 2, yRadius: bounds.height / 2).fill() }

    override func keyDown(with event: NSEvent) {
      if event.charactersIgnoringModifiers == " " { run() } else { super.keyDown(with: event) }
    }

    override func accessibilityPerformPress() -> Bool {
      run()
      return true
    }
  }
#endif

extension StepButton {
  private static var widths: [String: Double] = [:]

  /// The width a button wants, measured once for each text size.
  static func width(_ title: String, _ symbol: String) -> Double {
    let key = "\(title) \(StepWords.small().pointSize)"
    if let known = widths[key] { return known }
    let made = StepButton(title, symbol).wants
    widths[key] = made
    return made
  }
}
