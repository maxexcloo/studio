import Foundation

extension Route {
  /// The screen one of Studio's own addresses names, as notifications, widgets and shared links give them:
  /// a path, a page on the server, or `studio://` with the path after it.
  init?(link: URL) {
    var parts = link.pathComponents.filter { $0 != "/" }
    if link.scheme == "studio", let host = link.host() { parts.insert(host, at: 0) }
    let first = parts.first ?? "images"
    let second = parts.dropFirst().first
    let query = URLComponents(url: link, resolvingAgainstBaseURL: false)?.queryItems ?? []
    switch first {
    case "images", "videos", "audio":
      let kind: GalleryQuery.Kind = first == "images" ? .image : first == "videos" ? .video : .audio
      if let id = second.flatMap(Int.init) {
        self = .item(ItemRoute(id: id))
      } else {
        var asked = GalleryQuery(kind: kind)
        asked.search = query.first { $0.name == "q" }?.value ?? ""
        self = .gallery(asked)
      }
    case "dream": self = .dream
    case "dream-settings":
      let project = query.first { $0.name == "project" }?.value.flatMap(Int.init)
      self = project.map(Route.dreamProject) ?? .dream
    case "taste": self = .taste
    case "chat": self = second.map(Route.chat) ?? .chats
    case "compare": self = second.flatMap(Int.init).map(Route.comparison) ?? .comparisons
    case "iterate": self = second.map { .trail("trail:\($0)") } ?? .iterate
    case "storyboard": self = second.flatMap(Int.init).map(Route.storyboard) ?? .storyboards
    case "characters": self = .characters
    case "library": self = .library
    case "browse": self = Route(browsing: parts.dropFirst(), query: query)
    case "civitai": self = .civitai
    case "settings": self = second == "notifications" ? .notifications : .settings
    case "administration": self = .web(second.flatMap { WebPage(rawValue: "/administration/\($0)") } ?? .administration)
    default: return nil
    }
  }
}

extension Session {
  /// Opens a link from outside the app, unless it names something this Studio doesn't have.
  func follow(_ link: URL) {
    if link.host() == "create" || link.path() == "/create" {
      router.sheet = .composer(.blank)
    } else if link.host() == "activity" {
      router.sheet = .activity
    } else if let route = Route(link: link), offers(route) {
      router.follow(route)
    }
  }
}
