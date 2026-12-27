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

  subscript(key: String) -> JSONValue { if case .object(let fields) = self { fields[key] ?? .null } else { .null } }

  /// Its text without space around it; empty for anything else.
  var string: String {
    if case .string(let value) = self { value.trimmingCharacters(in: .whitespacesAndNewlines) } else { "" }
  }

  var number: Double? { if case .number(let value) = self { value } else { nil } }
  var int: Int? { number.flatMap { Int(exactly: $0) } }
  var bool: Bool? { if case .bool(let value) = self { value } else { nil } }
  var list: [JSONValue] { if case .array(let value) = self { value } else { [] } }
  var isList: Bool { if case .array = self { true } else { false } }
  var isRecord: Bool { if case .object = self { true } else { false } }
  var records: [JSONValue] { list.filter(\.isRecord) }
  var strings: [String] { list.map(\.string).filter { !$0.isEmpty } }
  /// A record's fields A–Z, as JSON objects have no order of their own here.
  var fields: [(key: String, value: JSONValue)] {
    if case .object(let fields) = self { fields.sorted { $0.key < $1.key } } else { [] }
  }

  /// Laid out for reading.
  var pretty: String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
    return (try? encoder.encode(self)).map { String(decoding: $0, as: UTF8.self) } ?? ""
  }
}
