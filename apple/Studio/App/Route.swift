import StudioKit

/// One of the app's main places: a tab on iPhone, a sidebar row on iPad and Mac.
enum Place: String, CaseIterable, Codable, Identifiable {
  case gallery, dream, chat, browse, library

  var id: Self { self }

  var title: String {
    switch self {
    case .gallery: "Gallery"
    case .dream: "Dream"
    case .chat: "Chat"
    case .browse: "Browse"
    case .library: "Library"
    }
  }

  var symbol: String {
    switch self {
    case .gallery: "photo.on.rectangle.angled"
    case .dream: "moon.stars"
    case .chat: "bubble.left.and.bubble.right"
    case .browse: "safari"
    case .library: "books.vertical"
    }
  }

  /// The plugins the place needs one of; none where it is part of every Studio.
  var plugins: [String] {
    switch self {
    case .gallery, .library: []
    case .dream: ["dream"]
    case .chat: ["chat"]
    case .browse: ["civitai", "reddit"]
    }
  }

  var root: Route {
    switch self {
    case .gallery: .gallery(GalleryQuery())
    case .dream: .dream
    case .chat: .chats
    case .browse: .browse
    case .library: .library
    }
  }
}

/// Everywhere the app can go. A feature shows its own routes from its folder's `…Routes` view, which
/// `RouteView` hands them to.
enum Route: Hashable {
  case gallery(GalleryQuery)
  case item(ItemRoute)
  case dream, dreamProject(Int), taste
  case chats, chat(String)
  case browse, civitai, reddit(path: String)
  case library, libraryItem(kind: String, id: String)
  case iterate, trail(String)
  case comparisons, comparison(Int)
  case storyboards, storyboard(Int)
  case characters
  case settings
  case web(WebPage)

  /// The plugin the route needs, so nothing offers it while that plugin is off.
  var plugin: String? {
    switch self {
    case .dream, .dreamProject: "dream"
    case .taste: "taste"
    case .chats, .chat: "chat"
    case .civitai: "civitai"
    case .reddit: "reddit"
    case .comparisons, .comparison: "compare"
    case .storyboards, .storyboard: "storyboard"
    case .gallery, .item, .browse, .library, .libraryItem, .iterate, .trail, .characters, .settings, .web: nil
    }
  }

  /// Where the route opens when it is followed from outside, such as a notification.
  var place: Place {
    switch self {
    case .dream, .dreamProject, .taste: .dream
    case .chats, .chat: .chat
    case .browse, .civitai, .reddit: .browse
    case .library, .libraryItem: .library
    default: .gallery
    }
  }
}

/// What opens over the current screen.
enum Sheet: Identifiable, Hashable {
  case composer(ComposerStart)
  case activity
  case collections([Int])
  case notes(Int)
  case report(Int)

  var id: Self { self }
}

/// What the composer opens with: nothing, or an item to work from.
enum ComposerStart: Hashable {
  case blank
  case animate(Int), edit(Int), recreate(Int), upscale(Int)
}

/// One of Studio's own web pages, shown inside the app.
enum WebPage: String, Hashable {
  case administration = "/administration"
  case setup = "/setup"
}
