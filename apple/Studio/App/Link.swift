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
    func value(_ name: String) -> String? { query.first { $0.name == name }?.value.flatMap { $0.isEmpty ? nil : $0 } }
    let ids = value("ids")?.split(separator: ",").compactMap { Int($0) } ?? []
    switch first {
    case "images", "videos", "audio":
      let kind: GalleryQuery.Kind = first == "images" ? .image : first == "videos" ? .video : .audio
      if let id = second.flatMap(Int.init) {
        self = .item(ItemRoute(id: id, ids: ids.contains(id) ? ids : []))
        return
      }
      var asked = GalleryQuery(kind: kind)
      asked.search = value("q") ?? ""
      asked.ids = ids
      if let run = value("set").flatMap(Int.init) {
        asked.view = .run(id: run, name: value("title") ?? "Run")
      } else if let ref = value("origin-ref") {
        // An Iterate session's results are named by their reference alone.
        asked.view = .source(origin: value("origin") ?? "composer", ref: ref, name: value("title") ?? "Results")
      } else if let view = value("view").flatMap(GalleryScope.init(link:)) {
        asked.view = view
      }
      self = value("view") == "review" ? .review(asked) : .gallery(asked)
    case "dream": self = .dream
    case "dream-settings", "settings", "library":
      switch second {
      case nil: self = first == "settings" ? .settings : first == "library" ? .library : .dreamProjects
      case "characters": self = .characters
      case "civitai": self = .settingsPage(.connections)
      case "defaults": self = .settingsPage(.models)
      case "discards": self = .dreamDiscards
      case "dream": self = .dreamSettings
      case "loras": self = .libraryList(.loras)
      case "models" where first == "library": self = .libraryList(.models)
      case "notifications": self = .notifications
      case "projects": self = value("project").flatMap(Int.init).map(Route.dreamProject) ?? .dreamProjects
      case "suggestions": self = value("for").flatMap(Int.init).map(Route.dreamProject) ?? .dreamProjects
      case "prompt-rules", "taste": self = .taste
      case let page?:
        if let page = SettingsPage(rawValue: page) {
          self = .settingsPage(page)
        } else if let page = WebPage(rawValue: "/administration/\(page)") {
          self = .web(page)
        } else {
          self = first == "library" ? .library : .settings
        }
      }
    case "taste": self = .taste
    case "chat": self = second.map(Route.chat) ?? .chats
    case "compare": self = second.flatMap(Int.init).map(Route.comparison) ?? .comparisons
    case "iterate": self = second.map(Route.trail) ?? .iterate
    case "storyboard": self = second.flatMap(Int.init).map(Route.storyboard) ?? .storyboards
    case "characters": self = .characters
    case "browse": self = Route(browsing: parts.dropFirst(), query: query)
    case "civitai": self = .civitai
    case "administration": self = .web(second.flatMap { WebPage(rawValue: "/administration/\($0)") } ?? .administration)
    case "setup": self = .web(.setup)
    default: return nil
    }
  }
}

extension Session {
  /// Opens a link from outside the app, saying so where it names something this Studio doesn't have.
  func follow(_ link: URL) {
    guard me != nil else {
      Task {
        await known()
        if me != nil { follow(link) } else { problem = "Studio couldn't be reached to open that link." }
      }
      return
    }
    let parts = (link.scheme == "studio" ? [link.host() ?? ""] : []) + link.pathComponents.filter { $0 != "/" }
    if parts.first == "create" {
      // `/create/12` works from an item.
      router.sheet = .composer(parts.dropFirst().first.flatMap(Int.init).map(ComposerStart.recreate) ?? .blank)
    } else if parts.first == "activity" {
      router.sheet = .activity
    } else if let job = URLComponents(url: link, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "job" })?.value.flatMap(Int.init) {
      // A failed job's notification opens it over whatever was open.
      queue.opening = job
      router.sheet = .activity
      router.raise()
    } else if let route = route(to: link) {
      router.follow(route)
    } else {
      problem = "That link doesn't open anything in this Studio."
    }
  }

  /// The screen a link opens, if this account's Studio has it.
  private func route(to link: URL) -> Route? {
    guard let route = Route(link: link), offers(route), administrator || !route.administers else { return nil }
    return route
  }

  /// The screen one of this Studio's own web addresses opens; nothing for any other site's.
  func route(within url: URL) -> Route? {
    guard url.scheme == nil ? url.path().hasPrefix("/") : account.client.server.owns(url) else { return nil }
    return route(to: url)
  }
}

extension Route {
  fileprivate var administers: Bool { if case .web = self { true } else { false } }
}
