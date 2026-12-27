import Foundation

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

extension Route {
  /// Where one of Studio's addresses under `/browse` goes, such as `/browse/civitai/models/12`.
  init(browsing parts: ArraySlice<String>, query: [URLQueryItem]) {
    let place = parts.dropFirst()
    switch parts.first {
    case "civitai":
      let id = place.first == "models" ? place.dropFirst().first.flatMap(Int.init) : nil
      self = id.map { .find(.model($0, version: nil)) } ?? .civitai
    case "reddit" where !place.isEmpty:
      var address = URLComponents()
      address.path = "/" + place.joined(separator: "/")
      if !query.isEmpty { address.queryItems = query }
      self = .reddit(path: address.string ?? address.path)
    default: self = .browse
    }
  }
}
