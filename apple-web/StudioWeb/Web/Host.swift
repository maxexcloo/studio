import Foundation

/// What the web app says of itself, as `frontend/src/lib/host.ts` sends it.
enum Host {
  struct Item: Codable, Hashable, Identifiable {
    let id: String
    let label: String
    var text: String?
    var symbol: String?
    var menu: String?
    var role: Role?
    var on: Bool?
    var danger: Bool?
    var disabled: Bool?
    var badge: String?
    var progress: Double?
    var picture: String?
  }

  enum Role: String, Codable { case account, activity, primary }

  struct Search: Codable, Hashable {
    let id: String
    let label: String
    let text: String
  }

  struct Segments: Codable, Hashable {
    struct Option: Codable, Hashable {
      let id: String
      let label: String
      var symbol: String?
    }
    let value: String
    let options: [Option]
  }

  enum Cover: String, Codable {
    case none = ""
    case sheet, viewer
  }

  struct State: Codable, Hashable {
    var place = "gallery"
    var places = ["gallery"]
    var stack: [String] = []
    var title = ""
    var subtitle: String?
    var titleMenu: String?
    var items: [Item] = []
    var search: Search?
    var segments: Segments?
    var badges: [String: Int] = [:]
    var cover = Cover.none
    var tabs = true
    /// How much of the page's foot its own message box or bar takes.
    var foot: Double?
  }

  struct Theme: Codable, Hashable {
    let accent: String
    let background: String
    let dark: Bool
    let mode: String
  }

  struct Row: Codable, Hashable {
    let id: Int
    let label: String
    var detail: String?
    var hint: String?
    var symbol: String?
    var section: String?
    var divider: Bool?
    var checked: Bool?
    var danger: Bool?
    var disabled: Bool?
    var stays: Bool?
    var split: Bool?
    var lazy: Bool?
    var rows: [Row]?
  }

  struct Rect: Codable {
    let x, y, width, height: Double
    var cg: CGRect { CGRect(x: x, y: y, width: width, height: height) }
  }

  struct Menu: Codable {
    let id: String
    let rect: Rect
    let rows: [Row]
  }

  /// Something a finger is on, which has a menu.
  struct Touch: Codable {
    let rect: Rect
    let radius: Double
  }

  struct Held: Codable {
    let id: String
    let rows: [Row]
  }

  struct Question: Codable {
    let title: String
    let message: String
    let action: String
    let danger: Bool
  }

  struct Notice: Codable, Hashable {
    let id: String
    let message: String
    let kind: String
    var action: String?
  }

  /// Whether the server is answering, as the page's own stream from it finds.
  struct Connection: Codable {
    enum Status: String, Codable { case live, reconnecting, offline }
    let status: Status
  }

  enum Place {
    static func label(_ id: String) -> String { id.prefix(1).uppercased() + id.dropFirst() }
    static func symbol(_ id: String) -> String {
      switch id {
      case "browse": "safari"
      case "chat": "bubble.left.and.bubble.right"
      case "dream": "wand.and.stars"
      case "iterate": "arrow.trianglehead.2.clockwise"
      default: "photo.on.rectangle"
      }
    }
  }

  static func decode<T: Decodable>(_ type: T.Type, _ body: Any) -> T? {
    guard let data = try? JSONSerialization.data(withJSONObject: body, options: .fragmentsAllowed) else { return nil }
    do { return try JSONDecoder().decode(type, from: data) } catch {
      assertionFailure("\(type): \(error)")
      return nil
    }
  }
}
