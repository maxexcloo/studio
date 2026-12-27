import SwiftUI

/// The newest reply's Markdown. It draws the same being written and finished, so finishing builds nothing again.
struct GrowingMarkdownView: View {
  let blocks: [LiveBlock]
  var reply: StreamingReply?

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      ForEach(blocks.indices, id: \.self) { LiveBlockView(block: blocks[$0], reply: $0 == blocks.count - 1 ? reply : nil).equatable() }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

private struct LiveBlockView: View, Equatable {
  let block: LiveBlock
  /// The reply that is still writing it.
  let reply: StreamingReply?

  nonisolated static func == (a: Self, b: Self) -> Bool { a.block == b.block && a.reply === b.reply }

  var body: some View {
    switch block {
    case .words(let lines, quoted: false): GrowingText(lines: lines, reply: reply)
    case .words(let lines, quoted: true):
      GrowingText(lines: lines, reply: reply, quiet: true)
        .padding(.leading, 12)
        .overlay(alignment: .leading) { Capsule().fill(.quaternary).frame(width: 3) }
    case .code(let lines, let language):
      CodeCard(language: language, code: { lines.map { String($0.text.characters) }.joined(separator: "\n") }) {
        GrowingText(lines: lines, reply: reply, wraps: false)
      }
    case .other(let block): MarkdownView(blocks: [block])
    }
  }
}

/// Words in the system's own text view, which lays out only the paragraph that changed. SwiftUI's `Text` lays
/// all of them out for each word that comes.
struct GrowingText {
  @Environment(\.dynamicTypeSize) private var size
  @Environment(\.openURL) private var openURL
  let lines: [TextLine]
  var reply: StreamingReply?
  var quiet = false
  var wraps = true

  private func update(_ view: GrowingTextView) {
    view.open = { openURL($0) }
    // SwiftUI may draw it between writes, when the lines it holds are a few words behind.
    view.show(reply?.newest ?? lines, quiet: quiet, wraps: wraps, size: size)
    reply?.pen = view
  }
}

#if os(macOS)
  extension GrowingText: NSViewRepresentable {
    func makeNSView(context: Context) -> GrowingTextView { .make() }
    func updateNSView(_ view: GrowingTextView, context: Context) { update(view) }
    func sizeThatFits(_ proposal: ProposedViewSize, nsView: GrowingTextView, context: Context) -> CGSize? {
      nsView.fit(proposal.width)
    }
  }
#else
  extension GrowingText: UIViewRepresentable {
    func makeUIView(context: Context) -> GrowingTextView { .make() }
    func updateUIView(_ view: GrowingTextView, context: Context) { update(view) }
    func sizeThatFits(_ proposal: ProposedViewSize, uiView: GrowingTextView, context: Context) -> CGSize? {
      uiView.fit(proposal.width)
    }
  }
#endif

#if os(macOS)
  typealias PlatformTextView = NSTextView
#else
  typealias PlatformTextView = UITextView
#endif

/// A text view that takes lines and changes only what differs from those it shows.
final class GrowingTextView: PlatformTextView {
  var open: ((URL) -> Void)?
  private var lines: [TextLine] = []
  /// Where each line starts.
  private var starts: [Int] = []
  private var look: Look?
  private var fitted: CGSize?
  private var markers: [String: Double] = [:]

  private struct Look: Equatable {
    let quiet: Bool
    let wraps: Bool
    let size: DynamicTypeSize
  }

  static func make() -> GrowingTextView {
    let view = GrowingTextView(usingTextLayoutManager: true)
    view.isEditable = false
    view.isSelectable = true
    view.delegate = view
    #if os(macOS)
      view.drawsBackground = false
      view.isVerticallyResizable = false
      view.isHorizontallyResizable = false
      view.textContainerInset = .zero
      view.textContainer?.widthTracksTextView = false
      view.textContainer?.lineFragmentPadding = 0
      view.setContentHuggingPriority(.required, for: .vertical)
    #else
      view.backgroundColor = nil
      view.isScrollEnabled = false
      view.textContainerInset = .zero
      view.textContainer.widthTracksTextView = false
      view.textContainer.lineFragmentPadding = 0
      view.adjustsFontForContentSizeCategory = false
    #endif
    return view
  }

  private var words: NSTextStorage? { textStorage }
  private var room: NSTextContainer? { textContainer }

  func show(_ next: [TextLine], quiet: Bool, wraps: Bool, size: DynamicTypeSize) {
    let look = Look(quiet: quiet, wraps: wraps, size: size)
    if look != self.look { (self.look, lines, starts, markers) = (look, [], [], [:]) }
    let same = zip(lines, next).prefix { $0 == $1 }.count
    guard same < next.count || next.count != lines.count, let words else { return }
    let from = same < starts.count ? starts[same] : same == 0 ? 0 : words.length
    starts.removeSubrange(same...)
    let end = NSMutableAttributedString()
    for at in same..<next.count {
      // The break belongs to the line after it, so the lines already shown stay as they are.
      starts.append(from + end.length)
      if at > 0 { end.append(NSAttributedString(string: "\n", attributes: at == same && at > 0 ? tail(words, before: from) : ending(end))) }
      end.append(line(next[at], quiet: quiet))
    }
    replace(from, in: words, with: end)
    lines = next
    fitted = nil
  }

  /// Shows more lines without SwiftUI, and says whether they fit in the room it has. Where they don't, the
  /// thread makes room at once, so SwiftUI lays the message out only once for them.
  func write(_ next: [TextLine]) -> Bool {
    guard let look, let was = fitted, let room else { return false }
    show(next, quiet: look.quiet, wraps: look.wraps, size: look.size)
    guard let now = fit(look.wraps ? room.size.width : nil), now != was else { return true }
    if now.height > was.height {
      var above = superview
      while let view = above, !(view is ThreadScrollView) { above = view.superview }
      (above as? ThreadScrollView)?.column?.grow(by: now.height - was.height)
    }
    return false
  }

  private func tail(_ words: NSTextStorage, before place: Int) -> [NSAttributedString.Key: Any] {
    place > 0 ? words.attributes(at: place - 1, effectiveRange: nil) : [:]
  }
  private func ending(_ words: NSAttributedString) -> [NSAttributedString.Key: Any] {
    words.length > 0 ? words.attributes(at: words.length - 1, effectiveRange: nil) : [:]
  }

  /// Puts in only what follows the words both have, so a paragraph that grows is added to.
  private func replace(_ from: Int, in words: NSTextStorage, with end: NSAttributedString) {
    let left = words.length - from
    let common = min(left, end.length)
    var same = 0
    while same < common {
      var (old, new) = (NSRange(), NSRange())
      let a = words.attributes(at: from + same, effectiveRange: &old)
      let b = end.attributes(at: same, effectiveRange: &new)
      guard (a as NSDictionary).isEqual(to: b) else { break }
      let to = min(old.upperBound - from, new.upperBound, common)
      let was = (words.string as NSString).substring(with: NSRange(location: from + same, length: to - same)) as NSString
      let now = (end.string as NSString).substring(with: NSRange(location: same, length: to - same)) as NSString
      let shared = was.commonPrefix(with: now as String, options: .literal).utf16.count
      same += shared
      if shared < was.length { break }
    }
    if same > 0, same < end.length { same = (end.string as NSString).rangeOfComposedCharacterSequence(at: same).location }
    words.beginEditing()
    words.replaceCharacters(
      in: NSRange(location: from + same, length: left - same),
      with: end.attributedSubstring(from: NSRange(location: same, length: end.length - same)))
    words.endEditing()
  }

  private func line(_ line: TextLine, quiet: Bool) -> NSAttributedString {
    let font = TextLook.font(line.look)
    let style = NSMutableParagraphStyle()
    style.paragraphSpacingBefore = line.gap
    let words = TextLook.words(line.text, font: font, colour: TextLook.platform(quiet ? .secondary : .primary))
    if !line.columns.isEmpty {
      let widths = line.columns.map(width)
      let indent = widths.reduce(0) { $0 + $1 + 8 }
      (style.headIndent, style.firstLineHeadIndent) = (indent, indent)
      if !line.marker.isEmpty {
        style.firstLineHeadIndent = indent - widths.last! - 8
        style.tabStops = [NSTextTab(textAlignment: .right, location: indent - 8), NSTextTab(textAlignment: .left, location: indent)]
        words.insert(
          NSAttributedString(string: "\t\(line.marker)\t", attributes: [.font: font, .foregroundColor: TextLook.platform(.secondary)]), at: 0)
      }
    }
    words.addAttribute(.paragraphStyle, value: style, range: NSRange(location: 0, length: words.length))
    return words
  }

  private func width(_ marker: String) -> Double {
    if let known = markers[marker] { return known }
    let width = TextLook.width(AttributedString(marker), font: TextLook.font(.body)) + 1
    markers[marker] = width
    return width
  }

  /// Its size for a width. What doesn't wrap grows in steps, as each one lays out what is around it.
  func fit(_ width: CGFloat?) -> CGSize? {
    guard let room, let manager = textLayoutManager, let look else { return nil }
    let wide = look.wraps ? width.flatMap { $0.isFinite ? $0 : nil } ?? 10_000 : 100_000
    if room.size.width != wide {
      room.size = CGSize(width: wide, height: 0)
      fitted = nil
    }
    if let fitted { return fitted }
    manager.ensureLayout(for: manager.documentRange)
    let used = manager.usageBoundsForTextContainer
    let size = CGSize(
      width: look.wraps && wide < 10_000 ? wide : look.wraps ? used.maxX.rounded(.up) : (used.maxX / 80).rounded(.up) * 80,
      height: used.maxY.rounded(.up))
    fitted = size
    return size
  }
}

#if os(macOS)
  extension GrowingTextView: NSTextViewDelegate {
    func textView(_ view: NSTextView, clickedOnLink link: Any, at place: Int) -> Bool {
      guard let url = link as? URL else { return false }
      open?(url)
      return true
    }
  }
#else
  extension GrowingTextView: UITextViewDelegate {
    func textView(_ view: UITextView, primaryActionFor item: UITextItem, defaultAction: UIAction) -> UIAction? {
      guard case .link(let url) = item.content else { return defaultAction }
      return UIAction { [weak self] _ in self?.open?(url) }
    }
  }
#endif
