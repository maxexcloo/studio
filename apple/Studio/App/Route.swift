import StudioKit

/// One of the app's main places: a tab on iPhone, a sidebar row on iPad and Mac. The last three have a row
/// only in the sidebar, as Gallery's menu opens them where there is just a tab bar.
enum Place: String, CaseIterable, Codable, Identifiable {
  case gallery, dream, chat, browse, library
  case iterate, compare, storyboards

  static let tabs: [Self] = [.gallery, .dream, .chat, .browse, .library]
  static let making: [Self] = [.iterate, .compare, .storyboards]

  var id: Self { self }

  var title: String {
    switch self {
    case .gallery: "Gallery"
    case .dream: "Dream"
    case .chat: "Chat"
    case .browse: "Browse"
    case .library: "Library"
    case .iterate: "Iterate"
    case .compare: "Compare"
    case .storyboards: "Storyboards"
    }
  }

  var symbol: String {
    switch self {
    case .gallery: "photo.on.rectangle.angled"
    case .dream: "moon.stars"
    case .chat: "bubble.left.and.bubble.right"
    case .browse: "safari"
    case .library: "books.vertical"
    case .iterate: "arrow.trianglehead.2.clockwise"
    case .compare: "rectangle.split.2x1"
    case .storyboards: "rectangle.3.group"
    }
  }

  /// The plugins the place needs one of; none where it is part of every Studio.
  var plugins: [String] {
    switch self {
    case .gallery, .library, .iterate: []
    case .dream: ["dream"]
    case .chat: ["chat"]
    case .browse: ["civitai", "reddit"]
    case .compare: ["compare"]
    case .storyboards: ["storyboard"]
    }
  }

  var root: Route {
    switch self {
    case .gallery: .gallery(GalleryQuery())
    case .dream: .dream
    case .chat: .chats
    case .browse: .browse
    case .library: .library
    case .iterate: .iterate
    case .compare: .comparisons
    case .storyboards: .storyboards
    }
  }
}

/// Everywhere the app can go. A feature shows its own routes from its folder's `…Routes` view, which
/// `RouteView` hands them to.
enum Route: Hashable {
  case gallery(GalleryQuery)
  case item(ItemRoute)
  /// The unrated items of a gallery, run or chat as a deck.
  case review(GalleryQuery)
  case dream, dreamProject(Int), taste
  case dreamDiscards, dreamProjects, dreamSuggestions(project: Int?), dreamSettings, promptRules
  case chats, chat(String), newChat(ChatStart)
  case browse, civitai, reddit(path: String), find(FindRoute)
  case library, libraryList(LibraryList), libraryItem(kind: String, id: String)
  case shares, itemLinks(Int)
  case iterate, trail(String)
  case comparisons, comparison(Int)
  case storyboards, storyboard(Int)
  case characters, character(Int)
  case settings, notifications, settingsPage(SettingsPage)
  case web(WebPage)

  /// The plugin the route needs, so nothing offers it while that plugin is off.
  var plugin: String? {
    switch self {
    case .dream, .dreamProject: "dream"
    case .dreamDiscards, .dreamProjects, .dreamSettings: "dream"
    case .taste, .promptRules: "taste"
    case .chats, .chat, .newChat: "chat"
    case .civitai: "civitai"
    case .reddit: "reddit"
    case .find(let find): find.site.rawValue
    case .comparisons, .comparison: "compare"
    case .storyboards, .storyboard: "storyboard"
    case .shares, .itemLinks: "shares"
    case .settingsPage(let page): page.plugin
    case .gallery(let query), .review(let query): query.view.plugin
    case .item, .browse, .library, .libraryList, .libraryItem, .iterate, .trail, .characters, .character, .settings, .notifications, .web: nil
    // Taste's tidy-ups show there too, with or without Dream.
    case .dreamSuggestions: nil
    }
  }

  /// Where the route opens when it is followed from outside, such as a notification.
  var place: Place {
    switch self {
    case .dream, .dreamProject, .taste: .dream
    case .dreamDiscards, .dreamProjects, .dreamSuggestions, .dreamSettings, .promptRules: .dream
    case .chats, .chat, .newChat: .chat
    case .browse, .civitai, .reddit, .find: .browse
    case .library, .libraryList, .libraryItem, .characters, .character, .shares: .library
    default: .gallery
    }
  }
}

extension Route {
  /// The sidebar's own row for it, where there is one.
  var row: Place? {
    switch self {
    case .iterate, .trail: .iterate
    case .comparisons, .comparison: .compare
    case .storyboards, .storyboard: .storyboards
    default: nil
    }
  }
}

/// What opens over the current screen.
enum Sheet: Identifiable, Hashable {
  case composer(ComposerStart)
  case activity
  case change([Int], ChangeMode)
  case collections([Int])
  case join([Int])
  case moodboard([Int])
  case notes(Int)
  /// The title and notes of the run an item is from.
  case runNotes(Int)
  case projects([Int])
  case report(Int)
  /// An item beside its upscales.
  case upscales(Int)
  case comparison(CompareStart)
  case character(CharacterStart)
  /// A LoRA's strengths, compared.
  case strengths(String)

  var id: Self { self }
}

/// What a new chat opens holding.
struct ChatStart: Hashable {
  var text = ""
  var pictures: [Int] = []
  /// The saved characters it keeps in everything it makes.
  var characters: [Int] = []
  /// What the empty message box asks, in place of its usual words.
  var hint = ""
  /// A small text file, by its name.
  var file: (name: String, text: String)?
  /// Sends at once rather than waiting to be read.
  var sends = false

  private var key: [String] { [text, hint, file?.name ?? "", file?.text ?? "", sends ? "sends" : ""] + pictures.map(String.init) + characters.map { "character \($0)" } }
  static func == (a: Self, b: Self) -> Bool { a.key == b.key }
  func hash(into hasher: inout Hasher) { hasher.combine(key) }
}

/// What the composer opens with: the draft as it was, a draft made elsewhere, or an item to work from.
enum ComposerStart: Hashable {
  case blank
  case draft(GalleryQuery.Kind, Draft)
  /// An item to edit or animate, with what was said of it elsewhere.
  case animate(Int, saying: String = ""), edit(Int, saying: String = "")
  case recreate(Int), reference(Int)
  /// An item's picture, opened on painting its mask.
  case mask(Int)
  /// An item's LoRAs, put in the draft as it is.
  case loras(Int)
  case character(StoreCharacter)
}

/// One of Studio's own web pages, shown inside the app.
enum WebPage: String, Hashable {
  case administration = "/administration"
  case loras = "/administration/loras"
  case models = "/administration/models"
  case setup = "/setup"
  case templates = "/administration/templates"
  case files = "/administration/files"
  case workers = "/administration/workers"
}
