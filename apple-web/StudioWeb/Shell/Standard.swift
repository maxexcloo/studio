import Foundation

/// How the native app names, draws and orders what can be done to a thing, which this app's own menus and bars follow.
enum Standard {
  /// The symbol for an action, by the web app's words for it.
  static func symbol(_ label: String) -> String? {
    let words = label.trimmingCharacters(in: ["…"])
    if let symbol = symbols[words] { return symbol }
    if words.hasPrefix("Copy"), words.hasSuffix("Link") { return "link" }
    if words.hasPrefix("Copy ") { return "document.on.document" }
    if words.hasPrefix("Revoke ") { return "minus.circle" }
    if words.hasPrefix("Download ") { return "square.and.arrow.down" }
    return nil
  }

  private static let symbols = [
    "Accept": "checkmark", "Add to Collection": "folder.badge.plus", "Add to Dream Project": "moon.stars",
    "Animate": "film", "Chat About This": "bubble.left", "Compare": "rectangle.split.2x1", "Copy": "document.on.document",
    "Delete": "trash", "Details": "info.circle", "Dislike": "hand.thumbsdown", "Download": "square.and.arrow.down",
    "Extend": "film", "Like": "hand.thumbsup", "More": "ellipsis", "New Chat": "square.and.pencil",
    "Recreate": "arrow.clockwise", "Rename": "pencil", "Report": "flag", "Revoke": "minus.circle",
    "Run Again": "shuffle", "Select": "checkmark.circle", "Share": "square.and.arrow.up",
    "Show in Gallery": "photo.on.rectangle.angled", "Upscale": "arrow.up.left.and.arrow.down.right",
  ]

  /// An item's menu in the native app's order, which every one with both Like and Delete is. Others keep the web app's.
  static func arranged(_ rows: [Host.Row]) -> [Host.Row] {
    let labels = Set(rows.map(\.label))
    guard labels.contains("Delete"), !labels.isDisjoint(with: ["Like", "Undo Like"]) else { return rows.map { drawn($0) } }
    // A row the order doesn't name stays behind the one it followed.
    var after = (0, 0)
    let placed = rows.enumerated().map { index, row in
      after = place(row.label) ?? after
      return (group: after.0, order: after.1, index: index, row: row)
    }.sorted { ($0.group, $0.order, $0.index) < ($1.group, $1.order, $1.index) }
    return placed.enumerated().map { index, item in
      var row = drawn(item.row)
      if row.label == "Edit" { row.symbol = "paintbrush" }
      row.section = nil
      row.divider = index > 0 && placed[index - 1].group != item.group
      return row
    }
  }

  private static func drawn(_ row: Host.Row) -> Host.Row {
    var row = row
    row.symbol = symbol(row.label) ?? row.symbol
    return row
  }

  private static let order: [[String]] = [
    ["Select"],
    ["Accept", "Like", "Undo Like", "Dislike", "Undo Dislike"],
    ["Edit", "Animate", "Extend", "Recreate", "Run Again", "Upscale"],
    ["Compare", "Chat About This", "Add to Collection", "Add to Dream Project"],
    ["Share", "Download", "Download Video", "Copy Image", "Copy Link", "Copy Prompt", "Copy Details", "Revoke Links"],
    ["Details", "Title & Notes", "Report"],
    ["Delete"],
  ]

  private static func place(_ label: String) -> (Int, Int)? {
    let words = label.trimmingCharacters(in: ["…"])
    for (group, names) in order.enumerated() { if let at = names.firstIndex(of: words) { return (group, at) } }
    return nil
  }
}
