import Foundation
import StudioKit

/// What a tool's reply holds for the person: its error, the items it returned, whether more match than
/// it returned, the jobs it queued, and whether the person ran the call themselves.
nonisolated struct CallOutcome: Equatable, Sendable {
  struct Item: Equatable, Sendable, Identifiable {
    let id: Int
    let kind: String
    var width = 1
    var height = 1

    var ratio: Double { width > 0 && height > 0 ? Double(width) / Double(height) : 1 }
  }

  var error: String?
  var items: [Item] = []
  var more = false
  var jobs: [Int] = []
  var person = false
  /// The call waits for the person to allow it.
  var held = false

  init() {}

  init(_ value: JSONValue) {
    held = !value["held"].string.isEmpty
    person = !value["person"].string.isEmpty
    if case .string(let error) = value["error"] {
      self.error = error
      return
    }
    more = !value["nextCursor"].string.isEmpty
    // A record deeper in a result with an ID and a status, such as a comparison, is no job of the call's.
    let jobs = value.isRecord ? value["jobs"].list : value.list
    if jobs.allSatisfy({ $0["id"].int != nil && !$0["status"].string.isEmpty }) { self.jobs = jobs.compactMap { $0["id"].int } }
    var seen: Set<Int> = []
    collect(value, &seen)
  }

  private mutating func collect(_ node: JSONValue, _ seen: inout Set<Int>) {
    switch node {
    case .array(let nodes): nodes.forEach { collect($0, &seen) }
    case .object:
      let media = node["media"]
      if let id = media["id"].int, !media["kind"].string.isEmpty {
        if seen.insert(id).inserted {
          items.append(Item(id: id, kind: media["kind"].string, width: media["width"].int ?? 1, height: media["height"].int ?? 1))
        }
      } else {
        node.entries.forEach { if $0.key != "jobs" { collect($0.value, &seen) } }
      }
    default: break
    }
  }
}

/// Something of Studio's a call's result names, to open.
nonisolated struct CallLink: Equatable, Sendable, Identifiable {
  enum Place: Hashable, Sendable {
    case comparison(Int), storyboard(Int), project(Int), character(Int), collection(id: String, name: String)
    case civitai(Int), reddit(path: String), chatSettings, taste, dream, suggestions
  }

  let label: String
  let place: Place
  var id: Place { place }

  /// The most one call opens; more are the model's to name.
  private static let most = 6

  static func links(_ name: String, _ value: JSONValue) -> [CallLink] {
    guard value.isRecord, value["error"].string.isEmpty else { return [] }
    func each(_ key: String, _ make: (Int, JSONValue) -> CallLink?) -> [CallLink] {
      Array((value[key].isList ? value[key].list : [value]).compactMap { record in record["id"].int.flatMap { make($0, record) } }.prefix(most))
    }
    func named(_ words: String, or other: String) -> String { words.isEmpty ? other : words }
    switch name {
    case "variants", "comparisons":
      return each("comparisons") { id, record in
        CallLink(label: named(value["comparisons"].isList ? record["title"].string : "", or: "Open Comparison"), place: .comparison(id))
      }
    case "storyboard":
      return each("storyboards") { CallLink(label: named($1["title"].string, or: "Open Storyboard"), place: .storyboard($0)) }
    case "project", "edit_project":
      return each("projects") { $1["name"].string.isEmpty ? nil : CallLink(label: $1["name"].string, place: .project($0)) }
    case "characters":
      guard let id = value["id"].int, !value["name"].string.isEmpty else { return [] }
      return [CallLink(label: value["name"].string, place: .character(id))]
    case "gallery":
      let (id, name) = (value["id"].string, value["name"].string)
      guard !id.isEmpty, !name.isEmpty, value["count"].number != nil else { return [] }
      return [CallLink(label: name, place: .collection(id: id, name: name))]
    case "civitai":
      return each("items") { id, record in
        record["name"].string.isEmpty || record["type"].string.isEmpty ? nil : CallLink(label: record["name"].string, place: .civitai(id))
      }
    case "reddit", "reddit_look":
      let posts = name == "reddit_look" && value["posts"].isList ? value["posts"].list : [value["post"].isRecord ? value["post"] : value]
      return posts.compactMap { post in
        let (id, title, subreddit) = (post["id"].string, post["title"].string, post["subreddit"].string)
        guard !id.isEmpty, !title.isEmpty, !subreddit.isEmpty else { return nil }
        return CallLink(label: title, place: .reddit(path: "/r/\(subreddit)/comments/\(id)"))
      }.prefix(most).map(\.self)
    case "chat_presets": return [CallLink(label: "Chat Settings", place: .chatSettings)]
    case "taste", "edit_taste", "tidy_taste": return [CallLink(label: "Taste", place: .taste)]
    case "dream":
      if value["proposals"].isList { return [CallLink(label: "Suggestions", place: .suggestions)] }
      return value["cards"].isList || value["image"].isRecord || value["video"].isRecord ? [CallLink(label: "Open Dream", place: .dream)] : []
    default: return []
    }
  }
}
