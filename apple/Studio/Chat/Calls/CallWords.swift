import Foundation
import StudioKit

/// How Studio words what its tools say.
nonisolated enum CallWords {
  /// A tool's name as people read it: `edit_library` is Edit Library, and an outside server's
  /// `home_assistant__turn_on` is Home Assistant · Turn On.
  static func title(_ name: String) -> String {
    name.components(separatedBy: "__").map { part in
      part.split(separator: "_").map { $0.prefix(1).uppercased() + $0.dropFirst() }.joined(separator: " ")
    }.joined(separator: " · ")
  }

  static func count(_ count: Int, _ one: String, _ many: String? = nil) -> String {
    "\(count) \(count == 1 ? one : many ?? one + "s")"
  }

  static func clip(_ text: String, _ most: Int = 160) -> String {
    text.count > most ? text.prefix(most - 1).trimmingCharacters(in: .whitespaces) + "…" : text
  }

  static func number(_ value: Double) -> String { value.formatted(.number.grouping(.never).precision(.fractionLength(0...4))) }

  static func kind(_ kind: String) -> String { kind == "chat" ? "Text" : title(kind) }

  /// A job's or record's status in Studio's words.
  static func status(_ status: String) -> String {
    switch status {
    case "cancelled": "Stopped"
    case "cancelling": "Stopping"
    case "queued": "Waiting"
    default: title(status)
    }
  }

  /// What a call asked for as one plain line of its values: a limit of 50 sorted by newest is
  /// 50 · Newest. A switch that is on shows as its name; nested values are left out.
  static func line(_ arguments: JSONValue) -> String {
    func word(_ value: JSONValue) -> String? {
      switch value {
      case .string(let text): text.wholeMatch(of: /[a-z_]+/) == nil ? text : title(text)
      case .number(let value): number(value)
      default: nil
      }
    }
    return arguments.entries.compactMap { key, value in
      switch value {
      case .bool(true): title(key)
      case .array(let values): values.compactMap(word).joined(separator: ", ")
      default: word(value)
      }
    }.filter { !$0.isEmpty }.joined(separator: " · ")
  }
}
