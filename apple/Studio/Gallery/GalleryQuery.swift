import Foundation
import StudioKit

/// What a gallery shows: a kind of media, one of its views, and any search, sort and filters.
struct GalleryQuery: Hashable {
  enum Kind: String, CaseIterable, Identifiable {
    case image, video, audio

    var id: Self { self }

    var title: String {
      switch self {
      case .image: "Images"
      case .video: "Videos"
      case .audio: "Audio"
      }
    }

    var symbol: String {
      switch self {
      case .image: "photo"
      case .video: "film"
      case .audio: "waveform"
      }
    }
  }

  enum Sort: String, CaseIterable, Identifiable {
    case newest, oldest, best, starred, shuffle

    var id: Self { self }

    var title: String {
      switch self {
      case .newest: "Newest First"
      case .oldest: "Oldest First"
      case .best: "Best First"
      case .starred: "Liked First"
      case .shuffle: "Shuffle"
      }
    }

    /// What tells the two apart that sound alike.
    var about: String? {
      switch self {
      case .best: "What you're likely to like."
      case .starred: "What you've already liked."
      default: nil
      }
    }
  }

  /// Choosing Shuffle again deals a new order.
  var sorting: Sort {
    get { sort }
    set { (sort, seed) = (newValue, Int.random(in: 1..<1_000_000)) }
  }

  enum Rating: String, CaseIterable, Identifiable {
    case star, neutral, hide

    var id: Self { self }

    var title: String {
      switch self {
      case .star: "Liked"
      case .neutral: "Unrated"
      case .hide: "Disliked"
      }
    }
  }

  /// How long a clip is, in seconds.
  enum Length: String, CaseIterable, Identifiable {
    case short, medium, long, extended

    var id: Self { self }

    var title: String {
      switch self {
      case .short: "Under 6 s"
      case .medium: "6 to 11 s"
      case .long: "11 to 19 s"
      case .extended: "More Than 19 s"
      }
    }

    var from: Double? {
      switch self {
      case .short: nil
      case .medium: 6.5
      case .long: 11
      case .extended: 19
      }
    }

    var to: Double? {
      switch self {
      case .short: 6.5
      case .medium: 11
      case .long: 19
      case .extended: nil
      }
    }
  }

  /// How alike Similar's items are.
  enum Closeness: String, CaseIterable, Identifiable {
    case close, similar, loose

    var id: Self { self }
    var title: String { rawValue.capitalized }
  }

  var kind = Kind.image
  var view = GalleryScope.all
  var search = ""
  var sort = Sort.newest
  /// What Shuffle and Best First keep their order by.
  var seed = 0
  var rating: Rating?
  var viewed: Bool?
  /// How many days back it goes.
  var days: Int?
  var length: Length?
  /// Whether it was a comparison's side.
  var compared: Bool?
  var originals = false
  /// Whether each upscale has a tile of its own.
  var upscales = false
  var models: [String] = []
  var families: [String] = []
  var loras: [String] = []
  var aspects: [String] = []
  var sizes: [String] = []
  var origins: [String] = []
  var tags: [String] = []
  /// Whether it deals Review's deck: what hasn't been rated or skipped.
  var reviewing = false
  /// Only these items, in this order, whatever their kind.
  var ids: [Int] = []
  /// Items like these, closest first.
  var similar: [Int] = []
  var closeness = Closeness.similar
  /// The day it opens at, with the rest of the order after it.
  var day: Date?

  /// How many filters narrow it, for the Filters button.
  var filters: Int {
    if reviewing {
      // Review starts at Unrated and Unviewed.
      var plain = self
      plain.reviewing = false
      if rating == .neutral { plain.rating = nil }
      if viewed == false { plain.viewed = nil }
      return plain.filters
    }
    return [models, families, loras, aspects, sizes, origins, tags].reduce(0) { $0 + $1.count }
      + (rating == nil ? 0 : 1) + (viewed == nil ? 0 : 1) + (days == nil ? 0 : 1) + (originals ? 1 : 0)
      + (length == nil ? 0 : 1) + (compared == nil ? 0 : 1)
  }

  var narrowed: Bool { filters > 0 || !search.trimmingCharacters(in: .whitespaces).isEmpty }

  /// Sorted by date, the grid heads each day.
  var byDay: Bool { (sort == .newest || sort == .oldest) && ids.isEmpty && similar.isEmpty }

  /// What a folded tile stands for: its whole run or chat as a gallery with the same filters, or its comparison.
  func whole(of item: StoreMedia) -> Route? {
    guard let stack = item.stack, stack > 1 else { return nil }
    if view == .comparisons { return item.comparisonId.map(Route.comparison) }
    var next = self
    next.day = nil
    if view == .chats {
      guard item.origin == "chat", let chat = item.originRef, !chat.hasPrefix("trail:") else { return nil }
      next.view = .source(origin: "chat", ref: chat, name: item.originDetail.flatMap { $0.isEmpty ? nil : $0 } ?? "Chat")
    } else {
      guard let run = item.setId else { return nil }
      next.view = .run(id: run, name: item.setTitle.flatMap { $0.isEmpty ? nil : $0 } ?? "Run")
    }
    return .gallery(next)
  }

  func cleared() -> Self {
    var query = GalleryQuery(kind: kind, view: view)
    query.search = search
    query.sort = sort
    query.seed = seed
    query.upscales = upscales
    return reviewing ? query.toReview() : query
  }

  enum Asking {
    /// The IDs of everything it matches, for Select All.
    case ids
    /// What the search describes rather than names.
    case meaning
  }

  func page(after cursor: String?, limit: Int, _ asking: Asking? = nil) -> StudioRequest<HttpapiMediaPage> {
    if !ids.isEmpty {
      return API.getMedia(id: ids.map(String.init), limit: String(max(limit, ids.count)))
    }
    let search = search.trimmingCharacters(in: .whitespaces)
    // To the hour, so asking for the next page names the same list.
    let from = days.map { days in
      let start = Date.now.timeIntervalSince1970 - Double(days) * 86_400
      return String(Int(start / 3600) * 3_600_000)
    }
    // Newest first, a day opens at its end; oldest first, at its start.
    let opens = day.map { String(Int((sort == .oldest ? $0 : Calendar.current.date(byAdding: .day, value: 1, to: $0)!).timeIntervalSince1970 * 1000)) }
    return API.getMedia(
      aspect: aspects, chats: view == .chats ? "1" : nil, collection: view.collection,
      comparison: compared.map { $0 ? "compared" : "standalone" },
      comparisons: view == .comparisons ? "1" : nil, cursor: cursor, family: families,
      folded: view == .runs ? "1" : nil, from: sort == .oldest ? opens ?? from : from, ids: asking == .ids ? "true" : nil,
      imported: view == .imported ? "1" : nil, kind: kind.rawValue, limit: String(limit), lora: loras,
      maxDuration: length?.to.map { String($0) },
      meaning: asking == .meaning ? "true" : nil, minDuration: length?.from.map { String($0) }, model: models, origin: view.origin.map { [$0] } ?? origins,
      originRef: view.ref, originals: originals ? "1" : nil, q: search.isEmpty ? nil : search,
      review: reviewing ? "pending" : view == .archived ? "archived" : nil,
      seed: asking != .meaning && (sort == .shuffle || sort == .best) ? String(seed) : nil, set: view.run.map(String.init), similar: similar.map(String.init), size: sizes,
      sort: asking == .meaning ? nil : sort.rawValue,
      strictness: similar.isEmpty || closeness == .similar ? nil : closeness.rawValue, tag: tags,
      until: sort == .newest ? opens : nil,
      uploads: view == .uploads ? "1" : nil, upscales: upscales && kind == .image ? "1" : nil,
      verdict: view.rating?.rawValue ?? rating?.rawValue, viewed: viewed.map { $0 ? "true" : "false" })
  }

  /// Whether an item belongs in the list as far as the app can tell without asking Studio; nothing
  /// where only Studio can say.
  func holds(_ item: StoreMedia) -> Bool? {
    guard ids.isEmpty, similar.isEmpty, search.isEmpty, day == nil else { return nil }
    guard item.kind == kind.rawValue, item.hidden != true else { return false }
    let verdict = view.rating ?? rating
    if let verdict, item.verdict != verdict.rawValue { return false }
    if verdict == nil, item.verdict == Rating.hide.rawValue { return false }
    if view == .all || view.rating != nil, filters == (rating == nil ? 0 : 1) { return true }
    return nil
  }
}

/// One of the gallery's views: how it groups its items, or which it keeps to.
enum GalleryScope: Hashable {
  case all, chats, comparisons, runs
  case liked, disliked, dream, archived
  case imported, uploads, civitai, reddit
  case collection(id: String, name: String)
  /// What one run made, or one chat, trail or page (`ref`) of a part of Studio (`origin`), under its own title.
  case run(id: Int, name: String)
  case source(origin: String, ref: String, name: String)

  static let grouped: [Self] = [.all, .chats, .comparisons, .runs]
  static let kept: [Self] = [.liked, .disliked, .dream, .archived]
  static let brought: [Self] = [.imported, .uploads, .civitai, .reddit]

  var title: String {
    switch self {
    case .all: "All"
    case .chats: "Chats"
    case .comparisons: "Comparisons"
    case .runs: "Runs"
    case .liked: "Liked"
    case .disliked: "Disliked"
    case .dream: "Dream"
    case .archived: "Archived"
    case .imported: "Imported"
    case .uploads: "Uploads"
    case .civitai: "Civitai"
    case .reddit: "Reddit"
    case .collection(_, let name), .run(_, let name), .source(_, _, let name): name
    }
  }

  /// What an empty one says.
  func nothing(of kind: GalleryQuery.Kind) -> String {
    switch self {
    case .all, .run, .source: "No \(kind.title)"
    case .chats, .comparisons, .runs, .uploads: "No \(title)"
    case .liked, .disliked, .archived: "Nothing \(title)"
    case .dream: "No Dream Results"
    case .imported: "No Imports"
    case .civitai, .reddit: "No \(title) Imports"
    case .collection: "Nothing in \(title)"
    }
  }

  var plugin: String? {
    switch self {
    case .chats: "chat"
    case .comparisons: "compare"
    case .dream: "dream"
    case .civitai: "civitai"
    case .reddit: "reddit"
    default: nil
    }
  }

  /// A view by its name in the web app's addresses.
  init?(link name: String) {
    let parts = name.split(separator: ":").map(String.init)
    if parts.count == 2, parts[0] == "collection" {
      self = .collection(id: parts[1], name: "Collection")
    } else if let view = (Self.grouped + Self.kept + Self.brought).first(where: { $0.title.lowercased() == name }) {
      self = view
    } else {
      return nil
    }
  }

  var collection: String? {
    if case .collection(let id, _) = self { id } else { nil }
  }

  var origin: String? {
    switch self {
    case .dream, .civitai, .reddit: plugin
    case .source(let origin, _, _): origin
    default: nil
    }
  }

  var ref: String? { if case .source(_, let ref, _) = self { ref } else { nil } }
  var run: Int? { if case .run(let id, _) = self { id } else { nil } }

  var rating: GalleryQuery.Rating? {
    switch self {
    case .liked: .star
    case .disliked: .hide
    default: nil
    }
  }

  func count(in counts: StoreGalleryCounts) -> Int? {
    switch self {
    case .all: counts.all
    case .chats: counts.chats
    case .comparisons: counts.comparisons
    case .runs: counts.runs
    case .liked: counts.liked
    case .disliked: counts.disliked
    case .dream: counts.dream
    case .archived: counts.archived
    case .imported: counts.imported
    case .uploads: counts.uploads
    case .civitai: counts.civitai
    case .reddit: counts.reddit
    case .collection, .run, .source: nil
    }
  }
}
