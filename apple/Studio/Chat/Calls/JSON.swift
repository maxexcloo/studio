import Foundation
import StudioKit

/// Reads JSON a model or a tool wrote, whose shape nothing promises.
nonisolated extension JSONValue {
  init?(json: String?) {
    guard let json, let value = try? JSONSerialization.jsonObject(with: Data(json.utf8), options: .fragmentsAllowed) else { return nil }
    self.init(value)
  }

  private init(_ value: Any) {
    switch value {
    case let value as String: self = .string(value)
    case let value as NSNumber: self = CFGetTypeID(value) == CFBooleanGetTypeID() ? .bool(value.boolValue) : .number(value.doubleValue)
    case let value as [Any]: self = .array(value.map(Self.init))
    case let value as [String: Any]: self = .object(value.mapValues(Self.init))
    default: self = .null
    }
  }

  subscript(key: String) -> JSONValue { fields[key] ?? .null }

  /// Its text without space around it; empty for anything else.
  var string: String {
    if case .string(let value) = self { value.trimmingCharacters(in: .whitespacesAndNewlines) } else { "" }
  }

  var int: Int? { number.flatMap { Int(exactly: $0) } }
  var bool: Bool? { if case .bool(let value) = self { value } else { nil } }
  var isList: Bool { if case .array = self { true } else { false } }
  var isRecord: Bool { if case .object = self { true } else { false } }
  var records: [JSONValue] { list.filter(\.isRecord) }
  var strings: [String] { list.map(\.string).filter { !$0.isEmpty } }
  /// A record's fields A–Z, as JSON objects have no order of their own here.
  var entries: [(key: String, value: JSONValue)] { fields.sorted { $0.key < $1.key }.map { ($0.key, $0.value) } }

  /// Laid out for reading.
  var pretty: String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
    return (try? encoder.encode(self)).map { String(decoding: $0, as: UTF8.self) } ?? ""
  }
}
