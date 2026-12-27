import StudioKit
import SwiftUI

/// What Browse opens over its screens.
enum BrowseSheet: Identifiable {
  case character(Find, index: Int)
  case clone(CivitaiItem)
  case hidden(Site)
  case collections(Find)
  case feed(FeedStart)
  case feeds
  case userComments(String)
  case review(FindQuery)

  var id: String {
    switch self {
    case .character(let find, let index): "character \(find.id.picture(index))"
    case .clone(let item): "clone \(item.id)"
    case .hidden(let site): "hidden \(site)"
    case .collections(let find): "collections \(find.id)"
    case .feed(let start): "feed \(start.id ?? "new")"
    case .feeds: "feeds"
    case .userComments(let name): "comments \(name)"
    case .review: "review"
    }
  }
}

/// The feed New Feed or Edit Feed starts from.
struct FeedStart: Hashable {
  var id: String?
  var name = ""
  var subreddits: [String] = []
}

/// Asks a name, refusing one already taken.
struct NameRequest: Identifiable {
  let id = UUID()
  let title: String
  let action: String
  var initial = ""
  var taken: [String] = []
  let run: (String) async -> Void
}

/// Asks before something goes.
struct Confirmation: Identifiable {
  let id = UUID()
  let title: String
  let message: String
  let action: String
  let run: () async -> Void
}

extension BrowseStore {
  // MARK: Making from a find

  /// Carries a find into the composer: its prompt and settings where it shares them, else the picture itself.
  func recreate(_ find: Find, _ index: Int = 0) async {
    if case .model(let model) = find {
      await working(on: find) {
        guard let first = try await civitai.samples(of: model).first else {
          throw StudioError.refused(status: 404, message: "Couldn't read that sample.")
        }
        try await compose(.media(first), 0)
      }
    } else {
      await working(on: find) { try await compose(find, index) }
    }
  }

  private func compose(_ find: Find, _ index: Int) async throws {
    if find.prompt == nil {
      let item = try await take(find, index)
      session.router.sheet = .composer(item.prompt.isEmpty ? .recreate(item.id) : .draft(kind(of: find, index), shaped(draft(item), find, index)))
      return
    }
    keep(find, index)
    session.router.sheet = .composer(.draft(kind(of: find, index), shaped(await draft(find), find, index)))
  }

  func usePrompt(_ find: Find, _ index: Int = 0) async {
    await working(on: find) {
      keep(find, index)
      session.router.sheet = .composer(.draft(kind(of: find, index), await draft(find)))
    }
  }

  /// A comment's or file's own settings in the composer.
  func usePrompt(_ made: MediaAIMetadata) { session.router.sheet = .composer(.draft(.image, reddit.draft(made))) }

  func animate(_ find: Find, _ index: Int = 0) async {
    await working(on: find) { session.router.sheet = .composer(.animate(try await take(find, index).id)) }
  }

  func edit(_ find: Find, _ index: Int = 0) async {
    await working(on: find) { session.router.sheet = .composer(.edit(try await take(find, index).id)) }
  }

  func reference(_ find: Find, _ index: Int = 0) async {
    await working(on: find) { session.router.sheet = .composer(.reference(try await take(find, index).id)) }
  }

  /// Keeps a find beside what it inspired.
  private func keep(_ find: Find, _ index: Int) {
    if imported(find, index) == nil { Task { _ = try? await take(find, index) } }
  }

  private func kind(of find: Find, _ index: Int) -> GalleryQuery.Kind {
    find.pictures.indices.contains(index) && find.pictures[index].video ? .video : .image
  }

  private func draft(_ find: Find) async -> Draft {
    switch find {
    case .media(let item): await civitai.draft(item)
    case .post(let post): reddit.draft(post.metadata)
    case .model: Draft()
    }
  }

  private func draft(_ item: StoreMedia) -> Draft {
    var draft = Draft()
    draft.prompt = BrowsePrompt.stripped(item.prompt)
    draft.negative = item.settings.negative ?? ""
    return draft
  }

  /// The draft in the find's own shape, where its model is known.
  private func shaped(_ draft: Draft, _ find: Find, _ index: Int) -> Draft {
    var draft = draft
    let pictures = find.pictures
    if pictures.indices.contains(index), let model = session.catalogue.model(draft.model) {
      let ratio = ratio(pictures[index])
      draft.size = ModelProfile.size(ModelProfile.aspect(Int(ratio * 1000), 1000), tier: nil, model.caps)
    }
    return draft
  }

  // MARK: Likes, hides & follows, on either site

  func liked(_ find: Find) -> Bool {
    if case .post(let post) = find { reddit.liked(post) } else { civitai.liked(find) }
  }

  func toggleLike(_ finds: [Find]) {
    let posts = finds.compactMap { if case .post(let post) = $0 { post } else { nil } }
    posts.isEmpty ? civitai.toggleLike(finds) : reddit.toggleLike(posts)
  }

  func hides(_ site: Site) -> HideStore { site == .civitai ? civitai.hides : reddit.hides }

  func toggleHidden(_ finds: [Find]) {
    guard let site = finds.first?.site else { return }
    hides(site).toggle(finds.map { $0.hideables[0] })
  }

  /// The names of the account's collections on a find's site, with whether each holds all of some finds.
  func collections(_ finds: [Find]) -> [(name: String, on: Bool, toggle: () -> Void)] {
    let posts = finds.compactMap { if case .post(let post) = $0 { post } else { nil } }
    if posts.isEmpty {
      return civitai.collections.map { list in
        (list.name, finds.allSatisfy { self.civitai.collected($0, in: list.id) }, { self.civitai.collect(finds, in: list) })
      }
    }
    return reddit.collections.map { name in
      (name, posts.allSatisfy { self.reddit.collected($0, in: name) }, { self.reddit.collect(posts, in: name) })
    }
  }

  func newCollection(_ finds: [Find], site: Site) {
    let taken = site == .civitai ? civitai.collections.map(\.name) : reddit.collections + [RedditStore.liked]
    naming = NameRequest(title: "New Collection", action: "Create", taken: taken) { name in
      if site == .civitai {
        await self.civitai.collect(finds, inNew: name)
      } else {
        self.reddit.like(finds.compactMap { if case .post(let post) = $0 { post } else { nil } }, in: name)
      }
    }
  }

  func newProject(_ finds: [Find]) {
    naming = NameRequest(title: "New Project", action: "Create", initial: String((finds.first?.title ?? "").prefix(100)), taken: projects.map(\.name)) {
      await self.add(finds, toNew: $0)
    }
  }

  /// A find's page on its own site.
  func page(_ find: Find) -> URL? {
    switch find {
    case .model(let model): CivitaiTerms.page(model.source ?? "https://civitai.com/models/\(model.id)", mature: model.nsfw)
    case .media(let item): CivitaiTerms.page(item.source, mature: CivitaiTerms.level(item.nsfwLevel) >= 4)
    case .post(let post): reddit.url(post.path)
    }
  }

  // MARK: Opening

  func open(_ find: Find, among query: FindQuery) {
    switch find {
    case .model(let model): session.router.open(.find(.model(model.id, version: nil)))
    case .media: session.router.open(.find(.viewer(query, find.id, index: 0)))
    case .post(let post):
      session.router.open(.find(post.media.isEmpty ? .post(id: post.id, subreddit: post.subreddit) : .viewer(query, find.id, index: 0)))
    }
  }

  func open(_ query: FindQuery) { session.router.open(.find(.list(query))) }

  /// More from who made a find, of its own kind.
  func more(from creator: String, like find: Find) {
    switch find {
    case .model: open(.civitai(CivitaiQuery().only(.models) { $0.creator = creator }))
    case .media(let item): open(.civitai(CivitaiQuery().only(item.video ? .videos : .images) { $0.creator = creator }))
    case .post: open(.reddit(reddit.choices.query(RedditListing.Member.user(creator).path)))
    }
  }
}

/// A find's menu, in one order on both sites: opening, making from it, rating, keeping it, then where it is from.
struct FindMenu: View {
  @Environment(Session.self) private var session
  let find: Find
  var index = 0
  var select: (() -> Void)?

  private var browse: BrowseStore { session.browse }
  private var pictures: [FindPicture] { find.pictures }
  private var picture: FindPicture? { pictures.indices.contains(index) ? pictures[index] : nil }

  var body: some View {
    Section {
      if let select { Button("Select", systemImage: "checkmark.circle", action: select) }
      making
    }
    if case .model(let model) = find { more(model) }
    Section {
      Menu("Like", systemImage: "hand.thumbsup") { FindLikes(finds: [find]) }
      Menu("Dislike", systemImage: "hand.thumbsdown") { FindDislikes(find: find) }
    }
    Section { FindKeeping(find: find, index: index) }
    Section { FindSource(find: find) }
  }

  @ViewBuilder private var making: some View {
    if case .model(let model) = find { ModelInstall(model: model) }
    if picture != nil {
      if picture?.video == false, !isModel { button("Animate…", "film", browse.animate) }
      if !isModel { button("Edit…", "paintbrush", browse.edit) }
      button("Recreate…", "arrow.clockwise", browse.recreate)
      if picture?.video == false, !isModel { button("Use as Reference…", "photo.badge.plus", browse.reference) }
      if find.prompt != nil { button("Use Prompt", "text.quote", browse.usePrompt) }
    }
  }

  private var isModel: Bool { if case .model = find { true } else { false } }

  private func button(_ title: String, _ symbol: String, _ run: @escaping (Find, Int) async -> Void) -> some View {
    Button(title, systemImage: symbol) { Task { await run(find, index) } }
  }

  private func more(_ model: CivitaiModel) -> some View {
    Section {
      ForEach([CivitaiQuery.Tab.images, .videos]) { tab in
        Button("More \(tab.title)", systemImage: tab.symbol) {
          browse.open(.civitai(CivitaiQuery().only(tab) { $0.model = .init(id: model.id, name: model.name) }))
        }
      }
    }
  }
}

/// Installing or updating a model's newest version that runs here, or where it is in Library.
private struct ModelInstall: View {
  @Environment(Session.self) private var session
  let model: CivitaiModel

  var body: some View {
    let civitai = session.browse.civitai
    if let version = civitai.version(of: model, asked: nil) {
      let old = civitai.older(than: version, of: model)
      if old == nil, let own = civitai.lora(version.libraryId) ?? civitai.installed(model.id) {
        if session.administrator {
          Button("Show in Library", systemImage: "books.vertical") { session.router.open(.libraryItem(kind: "loras", id: own.id)) }
        }
      } else if civitai.canInstall(version, of: model), civitai.installing(version.id) == nil {
        Button(old == nil ? "Install" : "Update", systemImage: "arrow.down.circle") {
          Task { await civitai.install(version.id, replacing: old?.libraryId) }
        }
      }
    }
  }
}

/// Liked, each collection, a new one, then who and where to follow.
struct FindLikes: View {
  @Environment(Session.self) private var session
  let finds: [Find]

  var body: some View {
    let browse = session.browse
    Toggle("Liked", isOn: Binding { finds.allSatisfy(browse.liked) } set: { _ in browse.toggleLike(finds) })
    ForEach(browse.collections(finds), id: \.name) { list in
      Toggle(list.name, isOn: Binding { list.on } set: { _ in list.toggle() })
    }
    Button("New Collection…", systemImage: "plus") { browse.newCollection(finds, site: finds[0].site) }
    if finds.count == 1 { Section { FindFollows(find: finds[0]) } }
  }
}

struct FindFollows: View {
  @Environment(Session.self) private var session
  let find: Find

  var body: some View {
    let browse = session.browse
    if find.site == .civitai, let creator = find.creator {
      row(creator, browse.civitai.follows(creator)) { browse.civitai.toggleFollow(creator) }
    } else if find.site == .reddit {
      if let subreddit = find.subreddit { member(.subreddit(subreddit)) }
      if let creator = find.creator { member(.user(creator)) }
    }
  }

  private func member(_ member: RedditListing.Member) -> some View {
    row(member.label, session.browse.reddit.follows(member)) { session.browse.reddit.toggleFollow(member) }
  }

  private func row(_ name: String, _ following: Bool, _ toggle: @escaping () -> Void) -> some View {
    Button("\(following ? "Unfollow" : "Follow") \(name)", systemImage: following ? "person.badge.minus" : "person.badge.plus", action: toggle)
  }
}

/// Hiding a find, then who made it or its subreddit.
struct FindDislikes: View {
  @Environment(Session.self) private var session
  let find: Find
  /// Leaves out the find itself, where another button hides it.
  var others = false

  var body: some View {
    let hides = session.browse.hides(find.site)
    ForEach(find.hideables.filter { !others || $0.role != .item }, id: \.self) { thing in
      let hidden = hides.hides(thing)
      Button("\(hidden ? "Show" : "Hide") \(thing.role == .item ? "This" : thing.name)", systemImage: hidden ? "eye" : "eye.slash") {
        hides.toggle([thing])
      }
    }
  }
}

/// Keeping a find: its subreddit in a feed, itself in a project, on a character or in the gallery.
struct FindKeeping: View {
  @Environment(Session.self) private var session
  let find: Find
  var index = 0

  var body: some View {
    let browse = session.browse
    if let subreddit = find.subreddit {
      Menu("Add Subreddit to Feed", systemImage: "text.badge.plus") { FeedToggles(subreddit: subreddit) }
    }
    if find.pictures.indices.contains(index), !find.pictures[index].video {
      if case .model = find {} else {
        Button("Add to Character…", systemImage: "person.crop.square") { browse.sheet = .character(find, index: index) }
      }
    }
    if session.has(plugin: "dream"), !(find.pictures.isEmpty && find.site == .reddit) { ProjectMenu(finds: [find]) }
    imports(browse)
  }

  @ViewBuilder private func imports(_ browse: BrowseStore) -> some View {
    let pictures = find.pictures
    if !pictures.isEmpty {
      if let id = browse.imported(find, index) {
        Button("Show in Gallery", systemImage: "photo.on.rectangle") { session.router.open(.item(ItemRoute(id: id))) }
      } else {
        Button("Import", systemImage: "square.and.arrow.down") { Task { await browse.importOne(find, index) } }
      }
      if several {
        if browse.allImported(find), pictures.count > 1 {
          Button("Show Run", systemImage: "square.stack") { Task { await browse.showRun(of: find) } }
        } else {
          Button("Import All", systemImage: "square.and.arrow.down.on.square") { Task { await browse.importAll(find) } }
        }
      }
    }
  }

  private var several: Bool {
    switch find {
    case .model: true
    case .media(let item): item.postId != nil
    case .post(let post): post.media.count > 1
    }
  }
}

/// Dream's projects, A–Z, to add finds to.
struct ProjectMenu: View {
  @Environment(Session.self) private var session
  let finds: [Find]

  var body: some View {
    let browse = session.browse
    Menu("Add to Project", systemImage: "folder.badge.plus") {
      ForEach(browse.projects, id: \.id) { project in
        Button(project.name) { Task { await browse.add(finds, to: project) } }
      }
      Section { Button("New Project…", systemImage: "plus") { browse.newProject(finds) } }
    }
  }
}

/// The feeds a subreddit is in, each turned on or off, and a new one.
struct FeedToggles: View {
  @Environment(Session.self) private var session
  let subreddit: String

  var body: some View {
    let browse = session.browse
    let name = subreddit.lowercased()
    ForEach(browse.reddit.feeds.filter { $0.user == nil }.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }, id: \.id) { feed in
      let on = feed.subreddits.contains(name)
      Toggle(feed.name, isOn: Binding { on } set: { _ in browse.reddit.toggle(name, in: feed) })
        // Delete Feed takes away the last.
        .disabled(on && feed.subreddits.count == 1)
    }
    Section { Button("New Feed…", systemImage: "plus") { browse.sheet = .feed(FeedStart(subreddits: [name])) } }
  }
}

/// Where a find leads: more like it, the post it came in, then its page on its site.
struct FindSource: View {
  @Environment(Session.self) private var session
  let find: Find

  var body: some View {
    let browse = session.browse
    if let subreddit = find.subreddit {
      Button("More from r/\(subreddit)", systemImage: "number") { browse.open(.reddit(browse.reddit.choices.query("/r/\(subreddit)"))) }
    }
    if let creator = find.creator {
      Button("More from \(find.site == .reddit ? "u/" : "")\(creator)", systemImage: "person") { browse.more(from: creator, like: find) }
    }
    if case .media(let item) = find, let post = item.postId {
      Button("Whole Post", systemImage: "square.on.square") {
        browse.open(.civitai(CivitaiQuery().only(item.video ? .videos : .images) {
          $0.post = .init(id: post, name: item.username.isEmpty ? "Post" : "\(item.username)'s Post")
        }))
      }
    }
    if let page = browse.page(find) { Link(destination: page) { Label("Open on \(find.site.title)", systemImage: "arrow.up.right.square") } }
  }
}
