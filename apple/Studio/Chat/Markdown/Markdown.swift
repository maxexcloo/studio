import Foundation
import SwiftUI

/// A piece of a reply's Markdown, ready to draw. Raw HTML shows as text.
nonisolated enum MarkdownBlock: Equatable, Sendable {
  struct Item: Equatable, Sendable {
    var marker: String
    var blocks: [MarkdownBlock]
  }

  struct Table: Equatable, Sendable {
    var header: [AttributedString]
    var rows: [[AttributedString]]
    var trailing: Set<Int>
    /// How wide each column is.
    var widths: [Double] = []
  }

  case text(AttributedString)
  case heading(AttributedString, large: Bool)
  case code(AttributedString, language: String?)
  case maths(String)
  case quote([MarkdownBlock])
  case list([Item])
  case table(Table)
  /// Studio's own items, the only pictures a reply shows: another address could carry the chat out.
  case media([Int])
  case rule
}

nonisolated enum Markdown {
  static func blocks(_ text: String) -> [MarkdownBlock] {
    pieces(text).flatMap { piece in
      switch piece {
      case .maths(let maths): [MarkdownBlock.maths(maths)]
      case .text(let text): parse(text)
      }
    }
  }

  /// The words with their maths as it reads, still marked up otherwise.
  static func withPlainMaths(_ text: String) -> String {
    pieces(text).map { piece in
      switch piece {
      case .maths(let maths): Maths.plain(maths)
      case .text(let text): inlineMaths(text).replacing(String(maths), with: "")
      }
    }.joined()
  }

  private enum Piece { case text(String), maths(String) }

  /// Parts maths on lines of its own from the rest, as Markdown would eat its backslashes.
  private static func pieces(_ text: String) -> [Piece] {
    guard text.contains("$$") || text.contains("\\[") else { return [.text(text)] }
    var pieces: [Piece] = []
    var from = text.startIndex
    for match in text.matches(of: /(?m)^ {0,3}(?:\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\])[ \t]*$/) where !fenced(text[..<match.range.lowerBound]) {
      pieces.append(.text(String(text[from..<match.range.lowerBound])))
      let maths = match.output.1 ?? match.output.2 ?? ""
      pieces.append(.maths(maths.trimmingCharacters(in: .whitespacesAndNewlines)))
      from = match.range.upperBound
    }
    pieces.append(.text(String(text[from...])))
    return pieces
  }

  private static func fenced(_ text: Substring) -> Bool {
    text.split(separator: "\n").count { $0.drop { $0 == " " }.hasPrefix("```") } % 2 == 1
  }

  /// Marks maths in a line as code, whose words Markdown leaves alone. A `$` can't open on a space or close before a digit, so prices stay text.
  private static func inlineMaths(_ text: String) -> String {
    guard text.contains("$") || text.contains("\\(") else { return text }
    var fence = false
    return text.split(separator: "\n", omittingEmptySubsequences: false).map { line -> String in
      if line.drop(while: { $0 == " " }).hasPrefix("```") { fence.toggle() }
      guard !fence, !line.contains("`") else { return String(line) }
      return String(line)
        .replacing(/\\\((.+?)\\\)/) { "`\(maths)\(Maths.plain(String($0.output.1)))`" }
        .replacing(/\$(?![\s$])((?:\\.|[^\\$])+?)\$(?!\d)/) { match in
          match.output.1.last == " " ? String(match.output.0) : "`\(maths)\(Maths.plain(String(match.output.1)))`"
        }
    }.joined(separator: "\n")
  }

  /// Comes first in code that is maths; it never shows.
  private static let maths: Character = "\u{2061}"

  private static func parse(_ text: String) -> [MarkdownBlock] {
    guard text.contains(where: { !$0.isWhitespace }) else { return [] }
    let options = AttributedString.MarkdownParsingOptions(
      interpretedSyntax: .full, failurePolicy: .returnPartiallyParsedIfPossible)
    guard let parsed = try? AttributedString(markdown: inlineMaths(text), options: options) else {
      return [.text(AttributedString(text))]
    }
    let leaves = parsed.runs[\.presentationIntent].map { intent, range in
      Leaf(path: intent.map { $0.components.reversed() } ?? [], text: AttributedString(parsed[range]))
    }
    return build(leaves[...], depth: 0)
  }

  /// A stretch of text and the blocks it lies in, outermost first.
  private struct Leaf {
    let path: [PresentationIntent.IntentType]
    let text: AttributedString
  }

  /// Gathers neighbouring leaves that share the block at `depth`.
  private static func groups(_ leaves: ArraySlice<Leaf>, _ depth: Int) -> [(PresentationIntent.IntentType?, ArraySlice<Leaf>)] {
    var groups: [(PresentationIntent.IntentType?, ArraySlice<Leaf>)] = []
    for at in leaves.indices {
      let kind = leaves[at].path.count > depth ? leaves[at].path[depth] : nil
      if let last = groups.last, last.0?.identity == kind?.identity {
        groups[groups.count - 1].1 = leaves[last.1.startIndex...at]
      } else {
        groups.append((kind, leaves[at...at]))
      }
    }
    return groups
  }

  private static func build(_ leaves: ArraySlice<Leaf>, depth: Int) -> [MarkdownBlock] {
    groups(leaves, depth).flatMap { kind, leaves -> [MarkdownBlock] in
      switch kind?.kind {
      case .header(let level): [.heading(line(leaves), large: level < 3)]
      case .codeBlock(let language):
        [.code(CodeHighlighter.highlight(code(leaves), language: language), language: language)]
      case .thematicBreak: [.rule]
      case .blockQuote: [.quote(build(leaves, depth: depth + 1))]
      case .orderedList: list(leaves, depth: depth + 1, ordered: true)
      case .unorderedList: list(leaves, depth: depth + 1, ordered: false)
      case .table(let columns): [table(leaves, depth: depth + 1, columns: columns)]
      default: paragraph(leaves)
      }
    }
  }

  private static func list(_ leaves: ArraySlice<Leaf>, depth: Int, ordered: Bool) -> [MarkdownBlock] {
    let items = groups(leaves, depth).map { kind, leaves in
      var item = MarkdownBlock.Item(marker: "•", blocks: build(leaves, depth: depth + 1))
      if ordered, case .listItem(let ordinal) = kind?.kind { item.marker = "\(ordinal)." }
      if case .text(var first)? = item.blocks.first, let task = task(first) {
        first.removeSubrange(first.startIndex..<first.index(first.startIndex, offsetByCharacters: 4))
        item.marker = task ? "☑︎" : "☐"
        item.blocks[0] = .text(first)
      }
      return item
    }
    return [.list(items)]
  }

  /// Whether a list item is a task, and one that is done.
  private static func task(_ text: AttributedString) -> Bool? {
    switch String(text.characters.prefix(4)) {
    case "[ ] ": false
    case "[x] ", "[X] ": true
    default: nil
    }
  }

  private static func table(
    _ leaves: ArraySlice<Leaf>, depth: Int, columns: [PresentationIntent.TableColumn]
  ) -> MarkdownBlock {
    var table = MarkdownBlock.Table(header: [], rows: [], trailing: [])
    for (at, column) in columns.enumerated() where column.alignment == .right { table.trailing.insert(at) }
    for (kind, leaves) in groups(leaves, depth) {
      // An empty cell has no text to stand for it, so each goes to the column it names.
      var cells = Array(repeating: AttributedString(), count: columns.count)
      for (cell, leaves) in groups(leaves, depth + 1) {
        if case .tableCell(let column) = cell?.kind, cells.indices.contains(column) { cells[column] = line(leaves) }
      }
      if case .tableHeaderRow = kind?.kind { table.header = cells } else { table.rows.append(cells) }
    }
    let font = PlatformFont.preferredFont(forTextStyle: .callout)
    let bold = TextLook.with(font, bold: true)
    table.widths = columns.indices.map { at in
      let widest = table.rows.map { TextLook.width($0[at], font: font) }.max() ?? 0
      return min(max(TextLook.width(table.header.indices.contains(at) ? table.header[at] : AttributedString(), font: bold), widest) + 1, 280)
    }
    return .table(table)
  }

  private static func paragraph(_ leaves: ArraySlice<Leaf>) -> [MarkdownBlock] {
    let text = line(leaves)
    let media = leaves.flatMap { $0.text.runs.compactMap { $0.imageURL.flatMap(studioItem) } }
    let words = String(text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
    return (words.isEmpty ? [] : [.text(text)]) + (media.isEmpty ? [] : [.media(media)])
  }

  private static func studioItem(_ url: URL) -> Int? {
    guard url.host() == nil, let match = url.path().wholeMatch(of: /\/api\/media\/(\d+)\/.*/) else { return nil }
    return Int(match.output.1)
  }

  private static func code(_ leaves: ArraySlice<Leaf>) -> String {
    let text = leaves.map { String($0.text.characters) }.joined()
    return text.hasSuffix("\n") ? String(text.dropLast()) : text
  }

  /// One line of inline text, with only what draws it: code's look, and links that open web pages.
  private static func line(_ leaves: ArraySlice<Leaf>) -> AttributedString {
    var line = AttributedString()
    for run in leaves.flatMap({ leaf in leaf.text.runs.map { AttributedString(leaf.text[$0.range]) } }) {
      let kind = run.runs.first
      if kind?.imageURL.flatMap(studioItem) != nil { continue }
      var intent = kind?.inlinePresentationIntent ?? []
      let formula = intent.contains(.code) && run.characters.first == maths
      if formula { intent.remove(.code) }
      var text = AttributedString(intent.contains(.softBreak) ? " " : intent.contains(.lineBreak) ? "\n" : String(formula ? run.characters.dropFirst() : run.characters[...]))
      let shown = intent.intersection([.code, .emphasized, .strikethrough, .stronglyEmphasized])
      if !shown.isEmpty { text.inlinePresentationIntent = shown }
      if intent.contains(.code) { text.backgroundColor = .secondary.opacity(0.15) }
      if let link = kind?.link, ["http", "https"].contains(link.scheme?.lowercased()) || link.path().hasPrefix("/") {
        text.link = link
      }
      line += text
    }
    return line
  }
}

/// Reads a reply as it grows: what came before its last blank line stays as it was read, so a long
/// reply only reads its end again.
nonisolated struct GrowingMarkdown: Sendable {
  private var settled = ""
  private var blocks: [MarkdownBlock] = []

  mutating func read(_ text: String) -> [MarkdownBlock] {
    if !text.hasPrefix(settled) { (settled, blocks) = ("", []) }
    let rest = text[text.index(text.startIndex, offsetBy: settled.count)...]
    let cut = Self.boundary(rest)
    if cut > rest.startIndex {
      blocks += Markdown.blocks(String(rest[..<cut]))
      settled += rest[..<cut]
    }
    return blocks + Markdown.blocks(String(rest[cut...]))
  }

  /// The last place nothing after can change what came before: a blank line outside code, maths, lists,
  /// quotes and tables.
  static func boundary(_ text: Substring) -> Substring.Index {
    var cut = text.startIndex
    var fence: Substring?
    var maths = false
    var blank = false
    for line in text.split(separator: "\n", omittingEmptySubsequences: false) {
      let words = line.drop { $0 == " " || $0 == "\t" }
      if blank, fence == nil, !maths, !words.isEmpty, line.startIndex == words.startIndex, !continues(words) {
        cut = line.startIndex
      }
      blank = words.isEmpty
      if let open = fence {
        if words.hasPrefix(open) { fence = nil }
      } else if words.hasPrefix("```") || words.hasPrefix("~~~") {
        fence = words.prefix(3)
      } else if words.hasPrefix("\\[") || words.hasPrefix("\\]") {
        maths = words.hasPrefix("\\[") && !words.contains("\\]")
      } else if words.matches(of: /\$\$/).count % 2 == 1 {
        maths.toggle()
      }
    }
    return cut
  }

  /// Whether a line may carry on the list or quote before the blank line above it.
  private static func continues(_ line: Substring) -> Bool {
    line.prefixMatch(of: /[-*+>]|\d+[.)]/) != nil
  }
}
