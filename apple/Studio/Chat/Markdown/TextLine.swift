import SwiftUI

/// A paragraph, heading, list item or line of code of a reply that grows, for `GrowingText` to draw.
nonisolated struct TextLine: Equatable, Sendable {
  enum Look: Sendable { case body, heading, title, code }

  let text: AttributedString
  let look: Look
  /// The bullet or number before it.
  let marker: String
  /// The widest marker of each list it lies in, whose words line up.
  let columns: [String]
  /// The space above it.
  let gap: Double
  /// Stands for all of it, so comparing a long reply costs a glance.
  private let stamp: Int

  init(_ text: AttributedString, look: Look = .body, marker: String = "", columns: [String] = [], gap: Double = 0) {
    (self.text, self.look, self.marker, self.columns, self.gap) = (text, look, marker, columns, gap)
    var hasher = Hasher()
    hasher.combine(text)
    hasher.combine(look)
    hasher.combine(marker)
    hasher.combine(columns)
    hasher.combine(gap)
    stamp = hasher.finalize()
  }

  static func == (a: Self, b: Self) -> Bool { a.stamp == b.stamp }

  /// Text, headings and lists as lines; nothing where they hold a block that draws itself.
  static func lines(_ block: MarkdownBlock, columns: [String] = [], gap: Double = 10) -> [Self]? {
    switch block {
    case .text(let text): return [Self(text, columns: columns, gap: gap)]
    case .heading(let text, let large): return [Self(text, look: large ? .title : .heading, columns: columns, gap: gap + 4)]
    case .list(let items):
      let widest = items.map(\.marker).max { $0.count < $1.count } ?? "•"
      var lines: [Self] = []
      for (at, item) in items.enumerated() {
        let columns = columns + [widest]
        let above = at == 0 ? gap : 6
        guard case .text(let first)? = item.blocks.first ?? .text(AttributedString()) else { return nil }
        lines.append(Self(first, marker: item.marker, columns: columns, gap: above))
        for block in item.blocks.dropFirst() {
          guard let more = Self.lines(block, columns: columns) else { return nil }
          lines += more
        }
      }
      return lines
    default: return nil
    }
  }
}

/// A piece of the newest reply: neighbouring words as one text that grows at its end, and everything else as
/// it is in the messages before it.
nonisolated enum LiveBlock: Equatable, Sendable {
  case words([TextLine], quoted: Bool)
  case code([TextLine], language: String?)
  case other(MarkdownBlock)

  /// What `GrowingText` draws of it.
  var lines: [TextLine] {
    switch self {
    case .words(let lines, _), .code(let lines, _): lines
    case .other: []
    }
  }

  /// Whether another is this block with other lines.
  func joined(by next: Self) -> Bool {
    switch (self, next) {
    case (.words(_, let quoted), .words(_, let next)): quoted == next
    case (.code(_, let language), .code(_, let next)): language == next
    default: false
    }
  }

  static func blocks(_ blocks: [MarkdownBlock]) -> [Self] {
    var live: [Self] = []
    for block in blocks {
      if let lines = TextLine.lines(block) {
        if case .words(let before, quoted: false)? = live.last {
          live[live.count - 1] = .words(before + lines, quoted: false)
        } else {
          live.append(.words(lines, quoted: false))
        }
      } else if case .quote(let inner) = block, case let lines = inner.compactMap({ TextLine.lines($0) }), lines.count == inner.count {
        live.append(.words(lines.flatMap(\.self), quoted: true))
      } else if case .code(let code, let language) = block {
        live.append(.code(self.lines(code), language: language))
      } else {
        live.append(.other(block))
      }
    }
    return live
  }

  private static func lines(_ code: AttributedString) -> [TextLine] {
    var lines: [TextLine] = []
    var from = code.startIndex
    while let end = code[from...].characters.firstIndex(of: "\n") {
      lines.append(TextLine(AttributedString(code[from..<end]), look: .code))
      from = code.index(afterCharacter: end)
    }
    lines.append(TextLine(AttributedString(code[from...]), look: .code))
    return lines
  }
}

/// How words look to the system's text views, as SwiftUI draws them.
nonisolated enum TextLook {
  static func font(_ look: TextLine.Look) -> PlatformFont {
    switch look {
    case .body: .preferredFont(forTextStyle: .body)
    case .heading: .preferredFont(forTextStyle: .headline)
    case .title: with(.preferredFont(forTextStyle: .title3), bold: true)
    case .code: with(.preferredFont(forTextStyle: .callout), mono: true)
    }
  }

  static func words(_ text: AttributedString, font: PlatformFont, colour: PlatformColor) -> NSMutableAttributedString {
    let words = NSMutableAttributedString()
    for run in text.runs {
      let intent = run.inlinePresentationIntent ?? []
      var look: [NSAttributedString.Key: Any] = [
        .font: with(
          font, bold: intent.contains(.stronglyEmphasized), italic: intent.contains(.emphasized), mono: intent.contains(.code)),
        .foregroundColor: run.foregroundColor.map(platform) ?? colour,
      ]
      if run.backgroundColor != nil { look[.backgroundColor] = platform(.secondary).withAlphaComponent(0.15) }
      if intent.contains(.strikethrough) { look[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
      if let link = run.link { look[.link] = link }
      // A break within a paragraph leaves it one paragraph.
      words.append(NSAttributedString(string: String(text[run.range].characters).replacing("\n", with: "\u{2028}"), attributes: look))
    }
    return words
  }

  /// How wide words are on one line.
  static func width(_ text: AttributedString, font: PlatformFont) -> Double {
    text.characters.isEmpty ? 0 : words(text, font: font, colour: platform(.primary)).size().width.rounded(.up)
  }

  static func with(_ font: PlatformFont, bold: Bool = false, italic: Bool = false, mono: Bool = false) -> PlatformFont {
    guard bold || italic || mono else { return font }
    var traits = font.fontDescriptor.symbolicTraits
    #if os(macOS)
      if bold { traits.insert(.bold) }
      if italic { traits.insert(.italic) }
      let from = mono ? NSFont.monospacedSystemFont(ofSize: font.pointSize, weight: .regular).fontDescriptor : font.fontDescriptor
      return NSFont(descriptor: bold || italic ? from.withSymbolicTraits(traits) : from, size: font.pointSize) ?? font
    #else
      if bold { traits.insert(.traitBold) }
      if italic { traits.insert(.traitItalic) }
      let from = mono ? UIFont.monospacedSystemFont(ofSize: font.pointSize, weight: .regular).fontDescriptor : font.fontDescriptor
      return UIFont(descriptor: bold || italic ? from.withSymbolicTraits(traits) ?? from : from, size: font.pointSize)
    #endif
  }

  static func platform(_ colour: Color) -> PlatformColor {
    #if os(macOS)
      switch colour {
      case .primary: .labelColor
      case .secondary: .secondaryLabelColor
      default: NSColor(colour)
      }
    #else
      switch colour {
      case .primary: .label
      case .secondary: .secondaryLabel
      default: UIColor(colour)
      }
    #endif
  }
}
