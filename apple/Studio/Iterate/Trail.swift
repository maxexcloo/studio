import Foundation

/// How an Iterate session is named in routes: its ID, then the item it starts from where it has one.
enum Trail {
  static func fresh(from item: Int? = nil) -> String {
    UUID().uuidString.lowercased() + (item.map { ":\($0)" } ?? "")
  }
}
