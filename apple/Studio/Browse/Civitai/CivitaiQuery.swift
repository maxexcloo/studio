import Foundation
import StudioKit

/// What a Civitai listing shows: a kind, whose or what it is of, and any search, sort and filters.
nonisolated struct CivitaiQuery: Hashable, Codable {
  enum Tab: String, Codable, CaseIterable, Identifiable {
    case models, images, videos

    var id: Self { self }
    var title: String { rawValue.capitalized }
    var symbol: String {
      switch self {
      case .models: "shippingbox"
      case .images: "photo"
      case .videos: "film"
      }
    }

    /// Civitai's sorts, the usual one first.
    var sorts: [String] {
      self == .models
        ? ["Highest Rated", "Most Liked", "Most Downloaded", "Most Collected", CivitaiQuery.newest, CivitaiQuery.oldest]
        : ["Most Reactions", "Most Comments", "Most Collected", CivitaiQuery.newest, CivitaiQuery.oldest]
    }
    var usual: Order { Order(sort: sorts[0], period: self == .models ? .all : .month) }
  }

  struct Order: Hashable, Codable {
    var sort: String
    var period: Period
  }

  enum Period: String, Codable, CaseIterable, Identifiable {
    case day = "Day", week = "Week", month = "Month", year = "Year", all = "AllTime"

    var id: Self { self }
    var title: String {
      switch self {
      case .day: "Today"
      case .week: "This Week"
      case .month: "This Month"
      case .year: "This Year"
      case .all: "All Time"
      }
    }
  }

  /// Something of Civitai's own by its ID, shown by its name.
  struct Named: Hashable, Codable {
    let id: Int
    let name: String
  }

  enum Source: Hashable, Codable {
    case all
    /// What every creator followed made, in one order.
    case following
    /// What the account liked, or one of its collections.
    case liked(collection: Int?)
    /// Chosen items, such as a model's samples.
    case ids([Int])
  }

  enum LikedSort: String, Codable, CaseIterable, Identifiable {
    case newest, oldest, popular, popularReverse, name, nameReverse

    var id: Self { self }
    var title: String {
      switch self {
      case .newest: "Newest Liked"
      case .oldest: "Oldest Liked"
      case .popular: "Most Liked"
      case .popularReverse: "Least Liked"
      case .name: "Name A–Z"
      case .nameReverse: "Name Z–A"
      }
    }
  }

  enum Length: String, Codable, CaseIterable, Identifiable {
    case short, medium, long

    var id: Self { self }
    var title: String {
      switch self {
      case .short: "Under 10 s"
      case .medium: "10–30 s"
      case .long: "Over 30 s"
      }
    }

    init(seconds: Double) { self = seconds < 10 ? .short : seconds <= 30 ? .medium : .long }
  }

  static let newest = "Newest"
  static let oldest = "Oldest"

  var tab = Tab.models
  var source = Source.all
  var search = ""
  var order = Tab.models.usual
  var likedSort = LikedSort.newest
  var creator = ""
  /// Models filter by a tag's name, media by its ID.
  var tag = ""
  var mediaTag: Named?
  /// The model, or one version of it, whose images and videos show.
  var model: Named?
  var version: Named?
  /// The post whose images and videos show together.
  var post: Named?
  var types: [String] = []
  var bases: [String] = []
  var ratings: [Int] = []
  var lengths: [Length] = []
  /// Only images and videos that list their prompt.
  var prompted = false
  /// Only models this Studio has.
  var installed = false
  /// Leaves out models in Library and media already imported.
  var hidesOwned = false

  var media: Bool { tab != .models }

  /// Whether it is one creator's or model's listing, or those followed, which shows whole rather than narrowed by base model.
  var scoped: Bool {
    source == .following || !creator.isEmpty || (media && (model != nil || version != nil || post != nil))
  }

  var sort: String { order.sort }
  /// Whether Studio puts it in order itself: those followed, creator by creator, and its own models.
  var merged: Bool { source == .following || (installed && !media) }
  /// Its sorts. Civitai doesn't say how often something was collected, so there is nothing to merge that by.
  var sorts: [String] { tab.sorts.filter { !merged || $0 != "Most Collected" } }
  var ranked: Bool { sort != Self.newest && sort != Self.oldest }
  /// Whether its ranked sorts look over a time: a post and Studio's own models show whole.
  var spans: Bool { media ? post == nil : !installed }
  var period: Period { spans && ranked ? order.period : .all }

  /// Civitai lists it, so its sorts and filters apply.
  var listed: Bool {
    switch source {
    case .all, .following: true
    case .liked, .ids: false
    }
  }

  var liked: Bool { if case .liked = source { true } else { false } }

  /// Whether what is read is narrowed here, so more pages may be needed to fill a screen.
  var narrowsHere: Bool { media && (!search.isEmpty || prompted || !lengths.isEmpty || hidesOwned) || hidesOwned }

  /// The filters away from their defaults.
  var filters: Int {
    guard listed else { return 0 }
    var all = [!ratings.isEmpty, hidesOwned, !(media ? mediaTag == nil : tag.isEmpty)]
    if !scoped { all.append(!bases.isEmpty) }
    all.append(contentsOf: media ? [prompted, tab == .videos && !lengths.isEmpty] : [!types.isEmpty, installed])
    return all.count(where: \.self)
  }

  mutating func clearFilters() {
    (types, bases, ratings, lengths) = ([], [], [], [])
    (prompted, installed, hidesOwned) = (false, false, false)
    (tag, mediaTag) = ("", nil)
  }

  /// The listing of one thing, in place of what this one was narrowed by.
  func only(_ tab: Tab, _ change: (inout Self) -> Void) -> Self {
    var next = Self()
    next.tab = tab
    next.order = Order(sort: tab.usual.sort, period: .all)
    next.ratings = ratings
    change(&next)
    return next
  }

  /// What it is a listing of, for its title.
  var title: String {
    switch source {
    case .following: return "Following"
    case .liked: return "Liked"
    case .ids: return tab.title
    case .all: break
    }
    if media, let named = post ?? version ?? model { return named.name }
    if !creator.isEmpty { return creator }
    if media, let mediaTag { return mediaTag.name }
    return tag.isEmpty || media ? "Civitai" : tag
  }

  // MARK: Saved searches

  /// It as a saved search's path, as Studio's server takes it.
  var path: String? {
    guard listed else { return nil }
    var items: [URLQueryItem] = []
    func add(_ name: String, _ value: String?) { if let value, !value.isEmpty { items.append(URLQueryItem(name: name, value: value)) } }
    if media {
      add("prompt", search)
      add("modelId", model.map { String($0.id) })
      add("modelVersionId", version.map { String($0.id) })
      add("postId", post.map { String($0.id) })
      add("tag", mediaTag?.name)
      add("tagId", mediaTag.map { String($0.id) })
    } else {
      add("query", search)
      types.forEach { add("types", $0) }
      add("tag", tag)
    }
    if !scoped { bases.forEach { add("baseModels", $0) } }
    add("username", creator)
    ratings.forEach { add("rating", String($0)) }
    add("sort", sort)
    add("period", period.rawValue)
    var url = URLComponents()
    url.path = "/\(tab.rawValue)"
    url.queryItems = items
    return url.string?.replacing("+", with: "%2B")
  }

  /// A saved search's listing, unless it is a page of another kind.
  init?(path: String) {
    guard let url = URLComponents(string: path), let tab = Tab(rawValue: String(url.path.dropFirst())), url.query != nil else { return nil }
    let items = (url.queryItems ?? []).map { ($0.name, $0.value ?? "") }
    func all(_ name: String) -> [String] { items.filter { $0.0 == name }.map(\.1) }
    func one(_ name: String) -> String { all(name).first ?? "" }
    func named(_ name: String, _ noun: String) -> Named? { Int(one(name)).map { Named(id: $0, name: "\(noun) \($0)") } }
    self.init()
    self.tab = tab
    search = one(tab == .models ? "query" : "prompt")
    types = all("types")
    bases = all("baseModels")
    ratings = all("rating").compactMap(Int.init)
    creator = one("username")
    order = Order(sort: tab.sorts.first { $0 == one("sort") } ?? tab.usual.sort, period: Period(rawValue: one("period")) ?? .all)
    if tab == .models {
      tag = one("tag")
    } else {
      mediaTag = Int(one("tagId")).map { Named(id: $0, name: one("tag").isEmpty ? "Tag" : one("tag")) }
      model = named("modelId", "Model")
      version = named("modelVersionId", "Version")
      post = named("postId", "Post")
    }
  }

  init(types: [String] = []) { self.types = types }

  /// What a saved search of it is called: whose or what it is, then what narrows it.
  var name: String {
    let whole = scoped || !ranked ? Period.all : tab.usual.period
    let parts: [String?] =
      [creator.isEmpty ? tab.title : "\(creator)'s \(tab.title)", search.isEmpty ? nil : "\"\(search)\""]
      + (media ? [model?.name, version?.name, post?.name, mediaTag?.name] : [tag])
      + ratings.map { CivitaiTerms.ratings[$0] } + (media ? [] : types.map { CivitaiTerms.types[$0] }) + (scoped ? [] : bases)
      + [sort == tab.usual.sort ? nil : sort, period == whole ? nil : period.title]
    return String(parts.compactMap(\.self).filter { !$0.isEmpty }.joined(separator: " · ").prefix(80))
  }
}

/// Civitai's own terms in Studio's words.
nonisolated enum CivitaiTerms {
  /// The kinds of model to filter by, as Studio's server names them.
  static let types: KeyValuePairs = [
    "model": "Checkpoints", "controlnet": "ControlNets", "dora": "DoRAs", "embedding": "Embeddings", "lora": "LoRAs",
    "locon": "LyCORIS", "upscaler": "Upscalers", "vae": "VAEs", "workflow": "Workflows",
  ]
  /// Rating levels; an account without uncensored models sees the first two.
  static let ratings: KeyValuePairs = [1: "PG", 2: "PG-13", 4: "R", 8: "X", 16: "XXX"]

  private static let names = [
    "controlnet": "ControlNet", "dora": "DoRA", "lora": "LoRA", "locon": "LyCORIS", "lycoris": "LyCORIS",
    "motionmodule": "Motion Module", "textualinversion": "Embedding", "workflows": "Workflow", "checkpoint": "Checkpoint",
    "model": "Checkpoint",
  ]
  static func type(_ type: String) -> String { names[type.lowercased()] ?? type }

  /// Studio installs LoRAs from Civitai; Radiance serves its own converted checkpoints.
  static func installable(_ type: String) -> Bool { ["LORA", "LoCon", "DoRA"].contains(type) }

  /// An item's rating level, which older records give by a name of its own.
  static func level(_ level: String) -> Int { ["None": 1, "Soft": 2, "Mature": 4, "X": 8][level] ?? Int(level) ?? 0 }

  /// An item's page on Civitai: civitai.com hides anything rated R or above, which civitai.red shows.
  static func page(_ source: String, mature: Bool) -> URL? {
    URL(string: mature ? source.replacing("//civitai.com/", with: "//civitai.red/") : source)
  }
}

nonisolated extension KeyValuePairs where Key: Equatable {
  subscript(key: Key) -> Value? { first { $0.key == key }?.value }
}
