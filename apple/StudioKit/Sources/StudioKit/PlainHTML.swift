import Foundation

/// Reddit's small HTML and Civitai's Markdown as text SwiftUI shows, without a web view.
public enum PlainHTML {
  /// Its first words alone, for a tile.
  @concurrent public static func excerpt(_ html: String) async -> String { String(attributed(html).characters.prefix(400)) }

  /// Many at once, such as a post's comments.
  @concurrent public static func all(_ html: [String]) async -> [AttributedString] { html.map(attributed) }
  @concurrent public static func all(markdown: [String]) async -> [AttributedString] { markdown.map(PlainHTML.markdown) }

  /// Paragraphs, lists, quotes, links and emphasis; anything else shows as its words.
  public static func attributed(_ html: String) -> AttributedString {
    var result = AttributedString()
    var bold = 0, italic = 0, code = 0, quote = 0
    var link: URL?
    var pending = 0
    func add(_ words: String) {
      guard !words.isEmpty else { return }
      if pending > 0, !result.characters.isEmpty { result += AttributedString(String(repeating: "\n", count: pending)) }
      pending = 0
      var run = AttributedString(words)
      var intent: InlinePresentationIntent = []
      if bold > 0 { intent.insert(.stronglyEmphasized) }
      if italic > 0 || quote > 0 { intent.insert(.emphasized) }
      if code > 0 { intent.insert(.code) }
      if !intent.isEmpty { run.inlinePresentationIntent = intent }
      if let link { run.link = link }
      result += run
    }
    var rest = Substring(html)
    while let open = rest.firstIndex(of: "<") {
      add(words(rest[..<open], after: result, breaks: pending > 0, code: code > 0))
      guard let close = rest[open...].firstIndex(of: ">") else { break }
      let tag = rest[rest.index(after: open)..<close]
      rest = rest[rest.index(after: close)...]
      let ends = tag.hasPrefix("/")
      let name = tag.drop { $0 == "/" }.prefix { $0.isLetter || $0.isNumber }.lowercased()
      let step = ends ? -1 : 1
      switch name {
      case "strong", "b", "h1", "h2", "h3", "h4":
        bold = max(0, bold + step)
        if name.hasPrefix("h") { pending = max(pending, 2) }
      case "em", "i": italic = max(0, italic + step)
      case "code", "pre": code = max(0, code + step)
      case "blockquote":
        quote = max(0, quote + step)
        pending = max(pending, 2)
      case "p", "div", "ul", "ol", "table": pending = max(pending, 2)
      case "br", "tr", "hr": pending = max(pending, 1)
      case "li":
        pending = 1
        if !ends { add("• ") }
      case "a":
        link = ends ? nil : tag.firstMatch(of: /href=["']([^"']+)["']/).flatMap { URL(string: unescaped(String($0.1))) }
        if link?.scheme == nil, let path = link?.absoluteString, path.hasPrefix("/") { link = URL(string: "https://www.reddit.com\(path)") }
        link = page(link)
      default: break
      }
    }
    add(words(rest, after: result, breaks: pending > 0, code: code > 0))
    return result
  }

  /// A stranger's link, where it opens a page rather than another app or a file.
  public static func page(_ link: URL?) -> URL? { link.flatMap { ["http", "https"].contains($0.scheme?.lowercased()) ? $0 : nil } }

  private static func words(_ raw: Substring, after: AttributedString, breaks: Bool, code: Bool) -> String {
    var text = unescaped(String(raw))
    if code { return text }
    text = text.replacing(/\s+/, with: " ")
    let starts = breaks || after.characters.isEmpty || after.characters.last?.isWhitespace == true
    return starts ? String(text.drop(while: \.isWhitespace)) : text
  }

  private static func unescaped(_ text: String) -> String {
    guard text.contains("&") else { return text }
    var text = text
    for (name, value) in ["&lt;": "<", "&gt;": ">", "&quot;": "\"", "&#x27;": "'", "&#39;": "'", "&#x2F;": "/", "&nbsp;": " ", "&#32;": " "] {
      text = text.replacing(name, with: value)
    }
    return text.replacing(/&#(x?)([0-9a-fA-F]+);/) { match in
      UInt32(match.2, radix: match.1.isEmpty ? 10 : 16).flatMap(Unicode.Scalar.init).map { String(Character($0)) } ?? ""
    }.replacing("&amp;", with: "&")
  }

  /// Civitai's Markdown, a paragraph or list item to a line.
  public static func markdown(_ text: String) -> AttributedString {
    let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace, failurePolicy: .returnPartiallyParsedIfPossible)
    let lines = text.replacing(/(?m)^\s*[-*+]\s+/, with: "• ").replacing(/(?m)^#{1,6}\s+(.+)$/) { "**\($0.1)**" }
    guard var result = try? AttributedString(markdown: lines, options: options) else { return AttributedString(text) }
    for (link, range) in result.runs[\.link] where page(link) == nil { result[range].link = nil }
    return result
  }
}
