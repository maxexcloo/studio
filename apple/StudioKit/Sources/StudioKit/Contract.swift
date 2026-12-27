import Foundation

/// A request to one of Studio's routes, which `API` makes.
public struct StudioRequest<Response: Decodable & Sendable>: Sendable {
  enum Body: Sendable {
    case none
    case json(any Encodable & Sendable)
    case file(URL)
    case form([UploadFile])
  }

  let method: String
  /// The percent-encoded path and query.
  public let address: String
  let body: Body

  init(_ method: String, _ path: String, query: [[URLQueryItem]] = [], body: Body = .none) {
    var components = URLComponents()
    components.percentEncodedPath = path
    let items = query.flatMap(\.self)
    if !items.isEmpty {
      components.queryItems = items
      // Go reads a bare plus as a space.
      components.percentEncodedQuery = components.percentEncodedQuery?.replacing("+", with: "%2B")
    }
    self.init(method, address: components.string ?? path, body: body)
  }

  init(_ method: String, address: String, body: Body = .none) {
    self.method = method
    self.address = address
    self.body = body
  }
}

/// A file to upload, under its own name unless given another.
public struct UploadFile: Sendable {
  public let url: URL
  public let name: String

  public init(_ url: URL, name: String? = nil) {
    self.url = url
    self.name = name ?? url.lastPathComponent
  }
}

/// The answer of a route with nothing to say.
public struct Nothing: Decodable, Sendable {}

/// Something Studio has written, or is still writing and will bring in an event.
public enum Pending<Value: Decodable & Sendable>: Decodable, Sendable {
  case ready(Value)
  case pending(status: String)

  private enum CodingKeys: CodingKey { case status }

  public init(from decoder: any Decoder) throws {
    if let status = try decoder.container(keyedBy: CodingKeys.self).decodeIfPresent(String.self, forKey: .status) {
      self = .pending(status: status)
    } else {
      self = .ready(try Value(from: decoder))
    }
  }
}

/// A string with known values, which still holds one a newer Studio adds.
public protocol Choice: RawRepresentable<String>, CaseIterable, Codable, Hashable, Sendable {}

/// JSON whose shape Studio doesn't fix.
public enum JSONValue: Codable, Equatable, Sendable {
  case null
  case bool(Bool)
  case number(Double)
  case string(String)
  case array([JSONValue])
  case object([String: JSONValue])

  public init(from decoder: any Decoder) throws {
    let container = try decoder.singleValueContainer()
    if container.decodeNil() {
      self = .null
    } else if let value = try? container.decode(String.self) {
      self = .string(value)
    } else if let value = try? container.decode(Bool.self) {
      self = .bool(value)
    } else if let value = try? container.decode(Double.self) {
      self = .number(value)
    } else if let value = try? container.decode([JSONValue].self) {
      self = .array(value)
    } else {
      self = .object(try container.decode([String: JSONValue].self))
    }
  }

  public func encode(to encoder: any Encoder) throws {
    var container = encoder.singleValueContainer()
    switch self {
    case .null: try container.encodeNil()
    case .bool(let value): try container.encode(value)
    case .number(let value): try container.encode(value)
    case .string(let value): try container.encode(value)
    case .array(let value): try container.encode(value)
    case .object(let value): try container.encode(value)
    }
  }
}

enum Wire {
  static func segment(_ value: some CustomStringConvertible) -> String {
    let unreserved = CharacterSet.alphanumerics.intersection(CharacterSet(charactersIn: "\0"..."\u{7F}"))
      .union(CharacterSet(charactersIn: "-._~"))
    return value.description.addingPercentEncoding(withAllowedCharacters: unreserved) ?? ""
  }

  static func segments(_ value: String) -> String {
    value.split(separator: "/", omittingEmptySubsequences: false).map { segment(String($0)) }.joined(separator: "/")
  }

  static func query(_ name: String, _ value: String?) -> [URLQueryItem] {
    value.map { [URLQueryItem(name: name, value: $0)] } ?? []
  }

  static func query(_ name: String, _ values: [String]) -> [URLQueryItem] {
    values.map { URLQueryItem(name: name, value: $0) }
  }

  static func decode<T: Decodable>(_ type: T.Type, from data: Data) throws -> T {
    if let data = data as? T { return data }
    if let nothing = Nothing() as? T { return nothing }
    if let list = type as? any EmptyWhenNull.Type, data.trimmingPrefix(while: { $0 == 0x20 }).starts(with: Data("null".utf8)) {
      return list.init() as! T
    }
    return try JSONDecoder().decode(type, from: data)
  }
}

// Go writes an empty list or map as null, or leaves it out.
private protocol EmptyWhenNull { init() }
extension Array: EmptyWhenNull {}
extension Dictionary: EmptyWhenNull {}

// The app and its server update apart, so a field either lacks reads as Go's zero value rather than failing
// the whole answer. The compiler's own Decodable code for the contract's structs calls these ahead of the
// standard ones. A missing struct still fails, as it has no zero value here.
extension KeyedDecodingContainer {
  func decode(_ type: Bool.Type, forKey key: Key) throws -> Bool { try decodeIfPresent(type, forKey: key) ?? false }
  func decode(_ type: Int.Type, forKey key: Key) throws -> Int { try decodeIfPresent(type, forKey: key) ?? 0 }
  func decode(_ type: UInt64.Type, forKey key: Key) throws -> UInt64 { try decodeIfPresent(type, forKey: key) ?? 0 }
  func decode(_ type: Double.Type, forKey key: Key) throws -> Double { try decodeIfPresent(type, forKey: key) ?? 0 }
  func decode(_ type: String.Type, forKey key: Key) throws -> String { try decodeIfPresent(type, forKey: key) ?? "" }
  func decode(_ type: JSONValue.Type, forKey key: Key) throws -> JSONValue { try decodeIfPresent(type, forKey: key) ?? .null }

  func decode<T: Choice>(_ type: T.Type, forKey key: Key) throws -> T {
    try decodeIfPresent(type, forKey: key) ?? T(rawValue: "")!
  }

  func decode<T: Decodable>(_ type: [T].Type, forKey key: Key) throws -> [T] {
    try decodeIfPresent(type, forKey: key) ?? []
  }

  func decode<T: Decodable>(_ type: [String: T].Type, forKey key: Key) throws -> [String: T] {
    try decodeIfPresent(type, forKey: key) ?? [:]
  }
}
