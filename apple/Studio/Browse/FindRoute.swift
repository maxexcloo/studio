/// Where Browse goes: a listing, or one thing found.
enum FindRoute: Hashable {
  case list(FindQuery)
  case viewer(FindQuery, Find.ID, index: Int)
  case review(FindQuery)
  case model(Int, version: Int?)
  case post(id: String, subreddit: String?)

  var site: Site {
    switch self {
    case .list(let query), .viewer(let query, _, _), .review(let query): query.site
    case .model: .civitai
    case .post: .reddit
    }
  }

  /// Whether it fills the screen with its own actions.
  var full: Bool {
    switch self {
    case .viewer, .review: true
    default: false
    }
  }
}
