import StudioKit

/// Something Dislike keeps out of a site's listings: an item, or who made it or its subreddit.
struct Hideable: Hashable {
  enum Role { case item, creator, place }

  let role: Role
  let kind: String
  let key: String
  /// How Hidden names it.
  let name: String
  var thumbnail: String?
  /// What teaches Taste.
  var prompt: String?

  static func == (a: Self, b: Self) -> Bool { a.index == b.index }
  func hash(into hasher: inout Hasher) { hasher.combine(index) }

  var index: String { Self.index(kind, key) }
  static func index(_ kind: String, _ key: String) -> String { "\(kind):\(key.lowercased())" }
}

extension Find {
  /// What Dislike hides from it: itself, then who made it, then its subreddit.
  var hideables: [Hideable] {
    var all: [Hideable]
    switch self {
    case .model(let model):
      all = [Hideable(role: .item, kind: "model", key: String(model.id), name: model.name, thumbnail: pictures.first?.thumbnail)]
    case .media(let item):
      all = [Hideable(role: .item, kind: "media", key: String(item.id), name: title, thumbnail: item.thumbnail, prompt: prompt)]
    case .post(let post):
      all = [
        Hideable(
          role: .item, kind: "post", key: post.id, name: post.title, thumbnail: pictures.first?.thumbnail,
          prompt: prompt.map(BrowsePrompt.stripped) ?? post.title)
      ]
    }
    if let creator {
      all.append(
        site == .reddit
          ? Hideable(role: .creator, kind: "user", key: creator, name: "u/\(creator)")
          : Hideable(role: .creator, kind: "creator", key: creator, name: creator))
    }
    if let subreddit { all.append(Hideable(role: .place, kind: "subreddit", key: subreddit, name: "r/\(subreddit)")) }
    return all
  }
}
