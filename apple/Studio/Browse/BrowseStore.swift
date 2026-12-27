import Foundation
import Observation
import StudioKit
import SwiftUI

/// What Browse says happened, with a way back or on.
struct Notice: Identifiable, Equatable {
  let id = UUID()
  let text: String
  var working = false
  var action: (title: String, run: () -> Void)?

  static func == (a: Self, b: Self) -> Bool { a.id == b.id }
}

/// Everything Browse keeps for an account: its listings as they were left, and what it liked, hid and followed.
@Observable
final class BrowseStore {
  @ObservationIgnored unowned let session: Session
  @ObservationIgnored private(set) lazy var civitai = CivitaiStore(browse: self)
  @ObservationIgnored private(set) lazy var reddit = RedditStore(browse: self)

  var notice: Notice?
  var sheet: BrowseSheet?
  var naming: NameRequest?
  var confirming: Confirmation?
  /// Dream's projects, A–Z.
  private(set) var projects: [DreamProject] = []
  /// The gallery's copies of pictures imported since their listing was read.
  private(set) var imports: [String: Int] = [:]
  private(set) var busy: Set<Find.ID> = []

  @ObservationIgnored private var shapes: [String: Double] = [:]
  @ObservationIgnored private var excerpts: [String: String] = [:]
  @ObservationIgnored private var lists: [FindQuery: FindList] = [:]
  @ObservationIgnored private var recent: [FindQuery] = []
  @ObservationIgnored private var started: Set<Site> = []
  @ObservationIgnored private var readsProjects = false

  init(session: Session) {
    self.session = session
    _ = session.listen { [weak self] in self?.receive($0) }
  }

  /// Reads what the account keeps of a site, once.
  func start(_ site: Site) {
    // Either site's prompts name the LoRAs and models Civitai's store reads.
    if site == .reddit { start(.civitai) }
    guard started.insert(site).inserted else { return }
    Task { await site == .civitai ? civitai.refresh() : reddit.refresh() }
    if !readsProjects, session.has(plugin: "dream") {
      readsProjects = true
      Task { await readProjects() }
    }
  }

  // MARK: Listings

  /// The listing a query names, kept while it is among the last used so going back finds it as it was.
  func list(_ query: FindQuery) -> FindList {
    recent.removeAll { $0 == query }
    recent.append(query)
    if let list = lists[query] { return list }
    while recent.count > 16 {
      if let old = lists.removeValue(forKey: recent.removeFirst()) { old.close() }
    }
    let list = FindList(query: query, store: self)
    lists[query] = list
    return list
  }

  func pages(of query: FindQuery) -> () async throws -> FindPage {
    switch query {
    case .civitai(let query): civitai.pages(of: query)
    case .reddit(let query): reddit.pages(of: query)
    }
  }

  func shows(_ find: Find, in query: FindQuery) -> Bool {
    switch query {
    case .civitai(let query): civitai.shows(find, in: query)
    case .reddit(let query): reddit.shows(find, in: query)
    }
  }

  func refilter(_ site: Site) { for (query, list) in lists where query.site == site { list.refilter() } }

  // MARK: Shapes

  /// A picture's width over height, a portrait's until it is known.
  func ratio(_ picture: FindPicture) -> Double { picture.ratio ?? shapes[picture.thumbnail] ?? 0.8 }

  /// The first words of a post without a picture, read before its tile shows.
  func excerpt(_ post: RedditPost) -> String? { excerpts[post.id] }

  /// Learns the shape of a find's first picture where its site doesn't say, giving up after a while.
  func measure(_ find: Find) async {
    if case .post(let post) = find, post.media.isEmpty, let text = post.text { excerpts[post.id] = await PlainHTML.excerpt(text) }
    guard let picture = find.pictures.first, picture.ratio == nil, shapes[picture.thumbnail] == nil else { return }
    let images = session.account.images
    let request = ImageRequest(address: picture.thumbnail, pixels: CGSize(width: 256, height: 256))
    let ratio = await withTaskGroup(of: Double?.self) { group in
      group.addTask { (try? await images.image(request)).map { Double($0.width) / Double($0.height) } }
      group.addTask {
        try? await Task.sleep(for: .seconds(4))
        return nil
      }
      defer { group.cancelAll() }
      return await group.next() ?? nil
    }
    // One too slow keeps the stand-in shape, so it won't move once it does arrive.
    if !Task.isCancelled { shapes[picture.thumbnail] = ratio ?? 0.8 }
  }

  /// A find with the prompt and settings its picture's own file or its post's page shares.
  func filled(_ find: Find, _ index: Int) async -> Find {
    switch find {
    case .model: return find
    case .media(let item): return .media(await civitai.filled(item))
    case .post(var post):
      post.metadata = await reddit.metadata(post, index) ?? post.metadata
      return .post(post)
    }
  }

  // MARK: Importing

  func imported(_ find: Find, _ index: Int = 0) -> Int? {
    let pictures = find.pictures
    guard pictures.indices.contains(index) else { return nil }
    return imports[find.id.picture(index)] ?? pictures[index].imported
  }

  func allImported(_ find: Find) -> Bool {
    let pictures = find.pictures
    return !pictures.isEmpty && pictures.indices.allSatisfy { imported(find, $0) != nil }
  }

  /// One picture or clip in the gallery, brought in only once.
  func take(_ find: Find, _ index: Int = 0) async throws -> StoreMedia {
    let item: StoreMedia
    switch find {
    case .media(let media): item = try await session.send(API.postCivitaiMediaImport(id: media.id))
    case .post(let post):
      item = try await session.send(API.postRedditPostsImport(id: post.id, body: RedditImportFormInput(index: index, subreddit: post.subreddit)))
    case .model(let model):
      guard let first = try await civitai.samples(of: model).first else { throw StudioError.refused(status: 404, message: "Couldn't read that sample.") }
      return try await session.send(API.postCivitaiMediaImport(id: first.id))
    }
    imports[find.id.picture(index)] = item.id
    return item
  }

  /// Runs an import that a person waits for, marking its tile.
  func working(on find: Find, _ work: () async throws -> Void) async {
    guard busy.insert(find.id).inserted else { return }
    defer { busy.remove(find.id) }
    do {
      try await work()
    } catch is CancellationError {
    } catch {
      notice = Notice(text: error.localizedDescription)
    }
  }

  func importOne(_ find: Find, _ index: Int = 0) async {
    await working(on: find) {
      notice = Notice(text: "Importing…", working: true)
      done("1", [try await take(find, index)])
    }
  }

  /// Imports things three at a time, counting them off, and returns those that failed for another try.
  @discardableResult
  func importEach(_ things: [(find: Find, index: Int)], noun: String = "item") async -> [(find: Find, index: Int)] {
    guard !things.isEmpty else { return [] }
    let total = things.count
    var items: [Int: StoreMedia] = [:]
    var failed: [Int] = []
    notice = Notice(text: "Importing \(Self.count(total, noun))…", working: true)
    await withTaskGroup(of: (Int, StoreMedia?).self) { group in
      var left = things.indices.makeIterator()
      func start() {
        guard let next = left.next() else { return }
        group.addTask { (next, try? await self.take(things[next].find, things[next].index)) }
      }
      for _ in 0..<3 { start() }
      for await (index, item) in group {
        if let item { items[index] = item } else { failed.append(index) }
        let finished = items.count + failed.count
        if finished < total { notice = Notice(text: "Imported \(finished) of \(Self.count(total, noun))…", working: true) }
        start()
      }
    }
    if failed.isEmpty {
      done("\(total)", items.sorted { $0.key < $1.key }.map(\.value), run: things.first?.find.title)
    } else {
      notice = Notice(text: "\(Self.count(failed.count, noun)) didn't import. Try again.")
    }
    return failed.sorted().map { things[$0] }
  }

  func importAll(_ find: Find) async {
    await working(on: find) { await importEach(try await parts(of: find)) }
  }

  /// Everything a find came with: a post's pictures, or its version's samples for a model.
  func parts(of find: Find) async throws -> [(find: Find, index: Int)] {
    switch find {
    case .post(let post): return post.media.indices.map { (find, $0) }
    case .model(let model): return try await civitai.samples(of: model).map { (.media($0), 0) }
    case .media(let item):
      guard let post = item.postId else { return [(find, 0)] }
      return try await civitai.post(post).map { (.media($0), 0) }
    }
  }

  private func done(_ what: String, _ items: [StoreMedia], run: String? = nil) {
    guard let last = items.last else { return }
    let videos = items.allSatisfy { $0.kind == "video" }
    // A model's samples may come from several posts, and so runs.
    let together = items.count > 1 && last.setId != nil && items.allSatisfy { $0.setId == last.setId }
    notice = Notice(
      text: "Imported \(what) to \(videos ? "Videos" : "Images")",
      action: together
        ? ("Show Run", { self.showRun(last, named: run ?? "Run") })
        : ("View", { self.session.router.open(.item(ItemRoute(id: last.id, ids: items.map(\.id)))) }))
  }

  func showRun(_ item: StoreMedia, named name: String) {
    guard let set = item.setId else { return session.router.open(.item(ItemRoute(id: item.id))) }
    var query = GalleryQuery()
    query.kind = item.kind == "video" ? .video : .image
    query.view = .run(id: set, name: name)
    session.router.open(.gallery(query))
  }

  func showRun(of find: Find) async {
    guard let id = imported(find) else { return }
    await session.perform { showRun(try await session.send(API.getMedia(id: id)), named: find.title) }
  }

  // MARK: Dream's projects

  private func readProjects() async {
    guard let list = try? await session.send(API.getDreamProjects()) else { return }
    projects = list.projects.filter { !$0.archived }.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
  }

  /// Adds finds to a project, each picture imported and LoRA installed as it is added.
  func add(_ finds: [Find], to project: DreamProject) async {
    notice = Notice(text: "Adding…", working: true)
    do {
      for find in finds {
        let source = try await source(find, installs: !project.tryOff)
        try await _ = session.send(API.postDreamProjectsSources(id: project.id, body: source))
      }
      notice = Notice(
        text: "Added to \(project.name)", action: ("Open", { self.session.router.leave(for: .dreamProject(project.id)) }))
    } catch {
      notice = Notice(text: error.localizedDescription)
    }
  }

  func add(_ finds: [Find], toNew name: String) async {
    let title = finds.first?.title ?? name
    await session.perform {
      let input = DreamProjectInputInput(
        brief: DreamBriefInput(description: title.isEmpty ? name : title), constraints: DreamConstraintsInput(), enabled: true, name: name)
      await add(finds, to: try await session.send(API.postDreamProjects(body: input)))
    }
  }

  private func source(_ find: Find, installs: Bool) async throws -> DreamSourceInputInput {
    switch find {
    case .media(let item):
      return DreamSourceInputInput(
        kind: item.kind, link: item.source, media: [try await take(find).id], site: "civitai", title: find.title)
    case .post(let post):
      var media: [Int] = []
      for index in post.media.indices { media.append(try await take(find, index).id) }
      return DreamSourceInputInput(
        kind: "post", link: "https://www.reddit.com\(post.path)", media: media, site: "reddit", title: post.title)
    case .model(let model):
      let lora = CivitaiTerms.installable(model.type)
      return DreamSourceInputInput(
        kind: lora ? "lora" : "model", link: "https://civitai.com/models/\(model.id)",
        name: try await civitai.name(of: model, installs: installs), picture: find.pictures.first?.thumbnail, site: "civitai", title: model.name)
    }
  }

  // MARK: Following Studio

  private func receive(_ event: StudioEvent) {
    switch event {
    case .dreamProject where readsProjects: Task { await readProjects() }
    case .reset, .accountChanged, .groupChanged:
      if readsProjects { Task { await readProjects() } }
      if started.contains(.civitai) { Task { await civitai.refresh() } }
      if started.contains(.reddit) { Task { await reddit.refresh() } }
    default:
      if started.contains(.civitai) { civitai.receive(event) }
      if started.contains(.reddit) { reddit.receive(event) }
    }
  }

  static func count(_ count: Int, _ noun: String) -> String { "\(count.formatted()) \(noun)\(count == 1 ? "" : "s")" }
}

/// What the account hid from a site, kept out of its listings.
@Observable
final class HideStore {
  private(set) var items: [PluginHidden] = []
  @ObservationIgnored private var index: Set<String> = []
  @ObservationIgnored private unowned let browse: BrowseStore
  @ObservationIgnored let site: Site

  init(browse: BrowseStore, site: Site) {
    self.browse = browse
    self.site = site
  }

  func hides(_ thing: Hideable) -> Bool {
    _ = items
    return index.contains(thing.index)
  }

  func hides(_ find: Find) -> Bool { !index.isEmpty && find.hideables.contains { index.contains($0.index) } }

  func refresh() async {
    let request = site == .civitai ? API.getCivitaiHides() : API.getRedditHides()
    if let list = try? await browse.session.send(request) { set(list.items) }
  }

  private func set(_ next: [PluginHidden]) {
    items = next
    index = Set(next.map { Hideable.index($0.kind, $0.key) })
    browse.refilter(site)
  }

  /// Keeps things out of the listings at once, offering Undo unless `quiet`.
  func hide(_ things: [Hideable], quiet: Bool = false) {
    let before = items
    let now = Int(Date.now.timeIntervalSince1970 * 1000)
    let new = things.map { PluginHidden(kind: $0.kind, key: $0.key, name: $0.name, thumbnail: $0.thumbnail, hiddenAt: now) }
    let named = Set(things.map(\.index))
    set(new + before.filter { !named.contains(Hideable.index($0.kind, $0.key)) })
    Task {
      let saved = await browse.session.perform {
        for thing in things {
          let body = PluginHideFormInput(name: thing.name, prompt: thing.prompt, thumbnail: thing.thumbnail)
          _ = try await browse.session.send(
            site == .civitai
              ? API.putCivitaiHides(kind: thing.kind, key: thing.key, body: body)
              : API.putRedditHides(kind: thing.kind, key: thing.key, body: body))
        }
      }
      guard saved else { return set(before) }
      if !quiet {
        browse.notice = Notice(
          text: "Hid \(things.count == 1 ? things[0].name : BrowseStore.count(things.count, "item"))", action: ("Undo", { self.show(things) }))
      }
    }
  }

  func show(_ things: [Hideable]) {
    let before = items
    let named = Set(things.map(\.index))
    set(before.filter { !named.contains(Hideable.index($0.kind, $0.key)) })
    Task {
      let saved = await browse.session.perform {
        for thing in things {
          _ = try await browse.session.send(
            site == .civitai
              ? API.deleteCivitaiHides(kind: thing.kind, key: thing.key) : API.deleteRedditHides(kind: thing.kind, key: thing.key))
        }
      }
      if !saved { set(before) }
    }
  }

  func toggle(_ things: [Hideable]) {
    let shown = things.filter { !hides($0) }
    shown.isEmpty ? show(things) : hide(shown)
  }
}

extension PluginHidden {
  init(kind: String, key: String, name: String, thumbnail: String?, hiddenAt: Int) {
    let fields: [String: JSONValue] = [
      "kind": .string(kind), "key": .string(key), "name": .string(name), "hiddenAt": .number(Double(hiddenAt)),
      "thumbnail": thumbnail.map(JSONValue.string) ?? .null,
    ]
    self = try! JSONDecoder().decode(Self.self, from: JSONEncoder().encode(fields))
  }

  var hideable: Hideable { Hideable(role: .item, kind: kind, key: key, name: name, thumbnail: thumbnail) }
}

extension Session {
  /// Whether Browse has a site to list here.
  var sites: [Site] { Site.allCases.filter { has(plugin: $0.rawValue) } }
}
