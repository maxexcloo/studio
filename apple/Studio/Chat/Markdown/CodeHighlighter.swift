import Foundation
import SwiftUI

/// Colours code's comments, strings, numbers and keywords, the same few for every language.
nonisolated enum CodeHighlighter {
  /// Longer code than this shows plain.
  private static let longest = 20_000

  static func highlight(_ code: String, language: String?) -> AttributedString {
    var text = AttributedString(code)
    guard let language = language?.lowercased(), !plain.contains(language), code.utf8.count <= longest else { return text }
    let hash = hashComments.contains(language)
    var from = text.startIndex
    var place = code.startIndex
    for match in code.matches(of: tokens) {
      let output = match.output
      let colour: Color
      if let comment = output.comment {
        guard comment.hasPrefix("#") == hash || comment.hasPrefix("/*") else { continue }
        colour = .secondary
      } else if output.string != nil {
        colour = .green
      } else if output.number != nil {
        colour = .orange
      } else if keywords.contains(String(output.0)) {
        colour = .purple
      } else {
        continue
      }
      let start = text.index(from, offsetByCharacters: code.distance(from: place, to: match.range.lowerBound))
      let end = text.index(start, offsetByCharacters: output.0.count)
      text[start..<end].foregroundColor = colour
      (from, place) = (end, match.range.upperBound)
    }
    return text
  }

  private static let plain: Set<String> = ["", "text", "txt", "plain", "plaintext", "markdown", "md"]
  private static let hashComments: Set<String> = [
    "bash", "dockerfile", "ini", "make", "perl", "py", "python", "r", "rb", "ruby", "sh", "shell", "toml", "yaml", "yml", "zsh",
  ]
  private static let keywords: Set<String> = [
    "and", "as", "async", "await", "break", "case", "catch", "class", "const", "continue", "def", "default", "defer", "do",
    "elif", "else", "enum", "export", "extends", "extension", "false", "False", "final", "finally", "fn", "for", "from", "func",
    "function", "go", "guard", "if", "impl", "import", "in", "interface", "is", "lambda", "let", "match", "mut", "new", "nil",
    "None", "not", "null", "or", "package", "private", "protocol", "pub", "public", "raise", "return", "select", "self",
    "static", "struct", "super", "switch", "this", "throw", "throws", "true", "True", "try", "type", "undefined", "use",
    "var", "void", "where", "while", "with", "yield", "SELECT", "FROM", "WHERE", "INSERT", "UPDATE", "DELETE", "JOIN",
  ]

  // Read-only once made.
  nonisolated(unsafe) private static let tokens =
    /(?<comment>\/\*[\s\S]*?\*\/|\/\/[^\n]*|#[^\n]*)|(?<string>"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`[^`]*`)|(?<number>\b\d[\w.]*)|\b[A-Za-z_]\w*/
}
