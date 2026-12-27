import Foundation
import Observation
import StudioKit

/// What the account keeps of Reddit: likes, collections, follows, feeds and how it likes to see it.
@Observable
final class RedditStore {
  struct Like {
    var post: RedditPost
    var lists: [String]
    var savedAt: Int
  }

  /// The collection of liked posts in no other, as the server names it.
  static let liked = "Liked"

  @ObservationIgnored private unowned let browse: BrowseStore
  @ObservationIgnored let hides: HideStore
  private(set) var likes: [String: Like] = [:]
  /// Subreddits and users followed, by lowercased name, A–Z.
  private(set) var subreddits: [String] = []
  private(set) var users: [String] = []
  private(set) var feeds: [RedditFeed] = []
  /// The Redlib links open on, empty for reddit.com.
  private(set) var redlib = ""
  var choices: RedditChoices {
    didSet {
      guard choices != oldValue else { return }
      UserDefaults.standard.set(try? JSONEncoder().encode(choices), forKey: "browse.reddit")
      if choices.nsfw != oldValue.nsfw || choices.spoilers != oldValue.spoilers || choices.hidesImported != oldValue.hidesImported {
        browse.refilter(.reddit)
      }
    }
  }

  @ObservationIgnored private var posts: [String: RedditPostPage] = [:]
  @ObservationIgnored private var files: [String: MediaAIMetadata?] = [:]

  init(browse: BrowseStore) {
    self.browse = browse
    hides = HideStore(browse: browse, site: .reddit)
    choices = UserDefaults.standard.data(forKey: "browse.reddit").flatMap { try? JSONDecoder().decode(RedditChoices.self, from: $0) } ?? RedditChoices()
  }

  private var session: Session { browse.session }

  // MARK: Reading

  func refresh() async {
    async let hides: Void = hides.refresh()
    async let likes: Void = readLikes()
    async let feeds = session.send(API.getRedditFeeds())
    async let site = session.send(API.getRedditSite())
    if let list = try? await feeds { self.feeds = list.items }
    if let site = try? await site { redlib = site.redlibUrl }
    _ = await (hides, likes)
  }

  private func readLikes() async {
    guard let page = try? await session.send(API.getRedditBookmarks()) else { return }
    var likes: [String: Like] = [:]
    for mark in page.items where mark.kind == "post" {
      if likes[mark.id] != nil {
        likes[mark.id]!.lists.append(mark.list)
      } else {
        // A post liked without its details still opens by its ID.
        likes[mark.id] = Like(post: mark.post ?? RedditPost(id: mark.id, likedAt: mark.savedAt), lists: [mark.list], savedAt: mark.savedAt)
      }
    }
    func names(_ kind: String) -> [String] {
      page.items.filter { $0.kind == kind }.map(\.id).sorted { $0.localizedStandardCompare($1) == .orderedAscending }
    }
    self.likes = likes
    subreddits = names("subreddit")
    users = names("user")
    browse.refilter(.reddit)
  }

  func receive(_ event: StudioEvent) {
    switch event {
    case .redditBookmarkChanged: Task { await readLikes() }
    case .redditHidesChanged: Task { await hides.refresh() }
    case .redditFeedsChanged: Task { if let list = try? await session.send(API.getRedditFeeds()) { feeds = list.items } }
    default: break
    }
  }

  // MARK: Listings

  func pages(of query: RedditQuery) -> () async throws -> FindPage {
    switch query.source {
    case .liked:
      return { [unowned self] in
        if likes.isEmpty { await readLikes() }
        return FindPage(items: ordered(query.likedSort).map(Find.post), last: true)
      }
    case .post(let id, let subreddit):
      return { [unowned self] in
        guard let post = try await session.send(API.getRedditPosts(id: id, subreddit: subreddit)).post else {
          throw StudioError.refused(status: 404, message: "Couldn't open that post.")
        }
        return FindPage(items: [.post(post)], last: true)
      }
    case .listing:
      var after: String?
      return { [unowned self] in
        let page = try await session.send(API.getRedditListing(after: after, path: query.listing.path))
        after = page.next.isEmpty ? nil : page.next
        remember(query.listing.place)
        return FindPage(items: page.items.map(Find.post), last: after == nil, about: page.about, searched: page.searched ?? false)
      }
    }
  }

  private func ordered(_ sort: RedditQuery.LikedSort) -> [RedditPost] {
    let all = Array(likes.values)
    func title(_ a: Like, _ b: Like) -> Bool { a.post.title.localizedStandardCompare(b.post.title) == .orderedAscending }
    func by<V: Comparable>(_ value: (Like) -> V, _ first: (V, V) -> Bool) -> [Like] {
      all.sorted { value($0) == value($1) ? title($0, $1) : first(value($0), value($1)) }
    }
    let sorted =
      switch sort {
      case .newest: by(\.savedAt, >)
      case .oldest: by(\.savedAt, <)
      case .posted: by(\.post.created, >)
      case .postedOldest: by(\.post.created, <)
      case .score: by({ $0.post.score ?? 0 }, >)
      case .scoreLowest: by({ $0.post.score ?? 0 }, <)
      case .title: all.sorted(by: title)
      case .titleReverse: all.sorted { title($1, $0) }
      }
    return sorted.map(\.post)
  }

  func shows(_ find: Find, in query: RedditQuery) -> Bool {
    guard case .post(let post) = find else { return false }
    switch query.source {
    case .post: return true
    case .liked(let collection):
      guard let like = likes[post.id], collection == nil || like.lists.contains(collection!), query.kind.lists(post) else { return false }
      let text = "\(post.title) r/\(post.subreddit) u/\(post.author) \(post.flair ?? "") \(post.metadata?.prompt ?? "")".lowercased()
      return query.search.lowercased().split(separator: " ").allSatisfy { text.contains($0) }
    case .listing: return query.kind.lists(post) && !choices.hides(post) && !hides.hides(find)
    }
  }

  /// Keeps a subreddit or user among those opened lately, once it has answered.
  private func remember(_ place: String) {
    guard RedditListing.front[place] == nil, choices.recent.first != place else { return }
    choices.recent = Array(([place] + choices.recent.filter { $0.lowercased() != place.lowercased() }).prefix(8))
  }

  // MARK: Places

  /// The feeds, and one of every subreddit followed; a lone one is its own page.
  var places: [RedditFeed] {
    let own = feeds.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    return subreddits.count > 1 ? own + [RedditFeed(id: "following", name: "Following", subreddits: subreddits)] : own
  }

  func title(of query: RedditQuery) -> String {
    switch query.source {
    case .liked(let collection): return collection ?? "Liked"
    case .post: return "Post"
    case .listing: return title(of: query.listing.place)
    }
  }

  func title(of place: String) -> String {
    if place.isEmpty { return "Home" }
    if let front = RedditListing.front[place] { return front }
    if let feed = places.first(where: { $0.place.lowercased() == place.lowercased() }) { return feed.name }
    switch RedditListing.member(of: place) {
    case .subreddit: return String(place.dropFirst())
    case .user: return "u/\(place.split(separator: "/")[1])"
    case nil: return String(place.dropFirst())
    }
  }

  func url(_ path: String) -> URL? { URL(string: (redlib.isEmpty ? "https://www.reddit.com" : redlib) + path) }

  // MARK: Likes & collections

  /// The collections beside Liked, A–Z.
  var collections: [String] {
    Set(likes.values.flatMap(\.lists)).subtracting([Self.liked]).sorted { $0.localizedStandardCompare($1) == .orderedAscending }
  }

  func liked(_ post: RedditPost) -> Bool { likes[post.id] != nil }
  func collected(_ post: RedditPost, in list: String) -> Bool { likes[post.id]?.lists.contains(list) ?? false }

  /// Likes posts, or once all are liked takes them out of every collection with Undo.
  func toggleLike(_ posts: [RedditPost]) {
    guard posts.allSatisfy(liked) else { return like(posts.filter { !liked($0) }, in: nil) }
    let had = posts.compactMap { likes[$0.id] }
    change({ likes in for post in posts { likes[post.id] = nil } }) {
      for post in posts { _ = try await self.session.send(API.deleteRedditBookmarks(kind: "post", id: post.id)) }
    }
    browse.notice = Notice(
      text: posts.count == 1 ? "Removed from Liked" : "Removed \(posts.count) from Liked",
      action: ("Undo", { for old in had { for list in old.lists { self.like([old.post], in: list) } } }))
  }

  /// Puts posts in a collection, or once all are in it takes them out with Undo; they stay liked.
  func collect(_ posts: [RedditPost], in list: String) {
    guard posts.allSatisfy({ collected($0, in: list) }) else { return like(posts, in: list) }
    change({ likes in
      for post in posts {
        likes[post.id]?.lists.removeAll { $0 == list }
        if likes[post.id]?.lists.isEmpty == true { likes[post.id]?.lists = [Self.liked] }
      }
    }) {
      for post in posts { _ = try await self.session.send(API.deleteRedditBookmarks(kind: "post", id: post.id, list: list)) }
    }
    browse.notice = Notice(
      text: posts.count == 1 ? "Removed from \(list)" : "Removed \(posts.count) from \(list)",
      action: ("Undo", { self.like(posts, in: list) }))
  }

  func like(_ posts: [RedditPost], in list: String?) {
    let now = Int(Date.now.timeIntervalSince1970 * 1000)
    change({ likes in
      for post in posts {
        var like = likes[post.id] ?? Like(post: post, lists: [], savedAt: now)
        let name = list ?? Self.liked
        if !like.lists.contains(name) { like.lists.append(name) }
        if name != Self.liked { like.lists.removeAll { $0 == Self.liked } }
        likes[post.id] = like
      }
    }) {
      for post in posts {
        let prompt = post.metadata?.prompt.map(BrowsePrompt.stripped) ?? post.title
        let body = RedditSaveFormInput(post: try post.input, prompt: prompt)
        _ = try await self.session.send(API.putRedditBookmarks(kind: "post", id: post.id, list: list, body: body))
      }
    }
  }

  /// Shows a change at once, and puts it back if Studio refuses it.
  private func change(_ edit: (inout [String: Like]) -> Void, _ save: @escaping () async throws -> Void) {
    let before = likes
    edit(&likes)
    browse.refilter(.reddit)
    Task {
      if await !session.perform(save) {
        likes = before
        browse.refilter(.reddit)
      }
    }
  }

  func rename(collection: String, to name: String) async -> Bool {
    await session.perform {
      _ = try await session.send(API.putRedditCollections(name: collection, body: RedditCollectionRenameInput(name: name)))
      await readLikes()
    }
  }

  func delete(collection: String) async -> Bool {
    await session.perform {
      _ = try await session.send(API.deleteRedditCollections(name: collection))
      await readLikes()
    }
  }

  // MARK: Following

  func follows(_ member: RedditListing.Member) -> Bool {
    switch member {
    case .subreddit(let name): subreddits.contains(name.lowercased())
    case .user(let name): users.contains(name.lowercased())
    }
  }

  func toggleFollow(_ member: RedditListing.Member) {
    let before = (subreddits, users)
    let following = follows(member)
    let (kind, id): (String, String) =
      switch member {
      case .subreddit(let name): ("subreddit", name.lowercased())
      case .user(let name): ("user", name.lowercased())
      }
    func edited(_ names: [String]) -> [String] {
      following ? names.filter { $0 != id } : (names + [id]).sorted { $0.localizedStandardCompare($1) == .orderedAscending }
    }
    if kind == "subreddit" { subreddits = edited(subreddits) } else { users = edited(users) }
    Task {
      let saved = await session.perform {
        _ = try await session.send(
          following
            ? API.deleteRedditBookmarks(kind: kind, id: id) : API.putRedditBookmarks(kind: kind, id: id, body: RedditSaveFormInput()))
      }
      if !saved { (subreddits, users) = before }
    }
  }

  // MARK: Feeds

  var feedInputs: [RedditFeedInput] {
    feeds.map { RedditFeedInput(id: $0.id, name: $0.name, subreddits: $0.subreddits, user: $0.user) }
  }

  /// Keeps the feeds, shown at once and put back if Studio refuses them.
  func save(_ next: [RedditFeedInput]) {
    let before = feeds
    feeds = next.map { RedditFeed(id: $0.id, name: $0.name, subreddits: $0.subreddits ?? [], user: $0.user) }
    Task {
      let saved = await session.perform { feeds = try await session.send(API.putRedditFeeds(body: RedditFeedsFormInput(feeds: next))).items }
      if !saved { feeds = before }
    }
  }

  /// Puts a subreddit in a feed or takes it out; a feed keeps at least one.
  func toggle(_ subreddit: String, in feed: RedditFeed) {
    let name = subreddit.lowercased()
    save(
      feedInputs.map { input in
        var input = input
        guard input.id == feed.id else { return input }
        let list = input.subreddits ?? []
        input.subreddits = list.contains(name) ? list.filter { $0 != name } : list + [name]
        return input
      })
  }

  // MARK: One post

  /// A post with its comments; read once unless another order is asked for.
  func page(_ id: String, in subreddit: String?, sort: String? = nil) async throws -> RedditPostPage {
    if sort == nil, let known = posts[id] { return known }
    let page = try await session.send(API.getRedditPosts(id: id, sort: sort, subreddit: subreddit))
    if sort == nil {
      if posts.count > 60 { posts = [:] }
      posts[id] = page
    }
    return page
  }

  /// The settings a post shares: the shown picture's own file's, else what the post, its page or its author's comment says.
  func metadata(_ post: RedditPost, _ index: Int) async -> MediaAIMetadata? {
    if post.media.indices.contains(index), post.media[index].kind == "image" {
      let path = post.media[index].path
      if files[path] == nil, let answer = try? await session.send(API.getRedditMetadata(path: path)) { files[path] = .some(answer.metadata) }
      if let own = files[path] ?? nil { return own }
    }
    if let own = post.metadata { return own }
    guard let page = try? await page(post.id, in: post.subreddit) else { return nil }
    return page.post?.metadata ?? page.comments.first { $0.op == true && $0.metadata?.prompt?.isEmpty == false }?.metadata
  }

  /// A post's metadata as a draft, on the LoRAs installed here and a model that takes them.
  func draft(_ made: MediaAIMetadata?, fallback: String = "") -> Draft {
    var draft = Draft()
    draft.prompt = BrowsePrompt.stripped(made?.prompt ?? fallback)
    draft.negative = made?.negative ?? ""
    draft.seed = made?.seed.flatMap(UInt64.init)
    let library = browse.civitai.loras
    var seen: Set<String> = []
    let loras = (made?.resources ?? []).compactMap { used -> (LibraryEntry, Double)? in
      guard let lora = BrowsePrompt.lora(used.name, among: library), seen.insert(lora.id).inserted else { return nil }
      return (lora, used.weight.flatMap { $0 == 0 ? nil : $0 } ?? 1)
    }
    guard let first = loras.first?.0 else { return draft }
    let family = first.data.fields["family"]?.text
    let base = first.data.fields["base"]?.text ?? first.source?.baseModel
    if let model = browse.civitai.models.first(where: { model in
      (family != nil && model.family == family) || (base != nil && model.loraBases.contains(base!))
    }) { draft.model = model.id }
    draft.loras = loras.map { Draft.Lora(name: $0.0.id, strength: $0.1) }
    return draft
  }
}

extension RedditPost {
  var path: String { "\(subreddit.isEmpty ? "" : "/r/\(subreddit)")/comments/\(id)" }

  var input: RedditPostInput {
    get throws { try JSONDecoder().decode(RedditPostInput.self, from: JSONEncoder().encode(self)) }
  }

  init(id: String, likedAt: Int) {
    let fields: [String: JSONValue] = [
      "id": .string(id), "title": .string("Reddit Post \(id)"), "created": .number(Double(likedAt / 1000)), "media": .array([]),
    ]
    self = try! JSONDecoder().decode(Self.self, from: JSONEncoder().encode(fields))
  }
}

extension RedditFeed {
  init(id: String, name: String, subreddits: [String], user: String? = nil) {
    let input = RedditFeedInput(id: id, name: name, subreddits: subreddits, user: user)
    self = try! JSONDecoder().decode(Self.self, from: JSONEncoder().encode(input))
  }

  var place: String { user.map { "/user/\($0)/submitted" } ?? "/r/\(subreddits.joined(separator: "+"))" }
}
