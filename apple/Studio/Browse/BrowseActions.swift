import StudioKit
import SwiftUI

/// What Browse opens over its screens.
enum BrowseSheet: Identifiable {
  case character(Find, index: Int)
  case clone(CivitaiItem)
  case hidden(Site)
  case feed(FeedStart)
  case feeds
  case project(ProjectForm.Start, for: [Find])
  case userComments(String)

  var id: String {
    switch self {
    case .character(let find, let index): "character \(find.id.picture(index))"
    case .clone(let item): "clone \(item.id)"
    case .hidden(let site): "hidden \(site)"
    case .feed(let start): "feed \(start.id ?? "new")"
    case .feeds: "feeds"
    case .project: "project"
    case .userComments(let name): "comments \(name)"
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
      let item = try await bring(find, index)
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
    await working(on: find) { session.router.sheet = .composer(.animate(try await bring(find, index).id)) }
  }

  func edit(_ find: Find, _ index: Int = 0) async {
    await working(on: find) { session.router.sheet = .composer(.edit(try await bring(find, index).id)) }
  }

  func reference(_ find: Find, _ index: Int = 0) async {
    await working(on: find) { session.router.sheet = .composer(.reference(try await bring(find, index).id)) }
  }

  /// Keeps a find beside what it inspired.
  private func keep(_ find: Find, _ index: Int) {
    guard imported(find, index) == nil else { return }
    Task { do { _ = try await bring(find, index) } catch { session.say(error.localizedDescription, .failed) } }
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

  func toggleLike(_ finds: [Find], quiet: Bool = false) {
    let posts = finds.compactMap { if case .post(let post) = $0 { post } else { nil } }
    posts.isEmpty ? civitai.toggleLike(finds, quiet: quiet) : reddit.toggleLike(posts, quiet: quiet)
  }

  func hides(_ site: Site) -> HideStore { site == .civitai ? civitai.hides : reddit.hides }

  /// Whether a find itself is disliked, not only who made it.
  func hidden(_ find: Find) -> Bool { hides(find.site).hides(find.hideables[0]) }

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

  /// A new project whose brief the finds' prompts write.
  func newProject(_ finds: [Find]) {
    let (session, title) = (session, String((finds.first?.title ?? "").prefix(100)))
    let prompts = finds.compactMap(\.prompt).filter { !$0.isEmpty }
    sheet = .project(
      session.catalogue.writes && !prompts.isEmpty
        ? .drafted(.plain()) { .plain("", DreamBriefInput(description: try await session.brief(like: prompts))) }
        : .drafted(.plain(title, DreamBriefInput(description: title))), for: finds)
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
