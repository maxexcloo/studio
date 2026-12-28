import Foundation
import Observation
import StudioKit

/// What the account keeps of Civitai, and what this Studio has and runs of it.
@Observable
final class CivitaiStore {
  /// A model or an image or video, which can share an ID.
  struct Key: Hashable {
    let kind: String
    let id: Int
  }

  @ObservationIgnored private unowned let browse: BrowseStore
  @ObservationIgnored let hides: HideStore
  private(set) var likes: [Key: CivitaiBookmark] = [:]
  /// The account's collections, A–Z.
  private(set) var collections: [CivitaiBookmarkList] = []
  /// Creators followed, A–Z.
  private(set) var follows: [String] = []
  private(set) var searches: [CivitaiSavedPage] = []
  private(set) var runs: [CivitaiWaitingRun] = []
  private(set) var sync: CivitaiSyncStatus?
  /// Every base model Civitai names, and those this Studio runs or has LoRAs of.
  private(set) var bases: [String] = []
  private(set) var ownBases: [String] = []
  private(set) var loras: [LibraryEntry] = []
  private(set) var models: [HttpapiModelEntry] = []
  /// Whether Studio Agent is beside Radiance to install for an administrator.
  private(set) var agent = false
  private(set) var downloads: [AgentDownload] = []
  private(set) var ready = false
  /// How often the Library was read, as what Civitai's pages say of it changes with it.
  private(set) var reads = 0
  /// The Civitai models this Studio has.
  private(set) var owned: Set<Int> = []
  @ObservationIgnored private var suited: [String: [HttpapiModelEntry]] = [:]

  @ObservationIgnored private var samples: [Int: [CivitaiItem]] = [:]
  @ObservationIgnored private var posts: [Int: [CivitaiItem]] = [:]
  @ObservationIgnored private var details: [Int: CivitaiModel] = [:]
  @ObservationIgnored private var files: [Int: CivitaiGeneration?] = [:]

  init(browse: BrowseStore) {
    self.browse = browse
    hides = HideStore(browse: browse, site: .civitai)
  }

  private var session: Session { browse.session }

  // MARK: Reading

  func refresh() async {
    guard session.has(plugin: "civitai") else { return await readLibrary() }
    async let hides: Void = hides.refresh()
    async let likes: Void = readLikes()
    async let library: Void = readLibrary()
    async let follows = session.send(API.getCivitaiFollows())
    async let searches = session.send(API.getCivitaiPages())
    async let sync = session.send(API.getCivitaiSync())
    if let list = try? await session.send(API.getCivitaiEnums()) { bases = list.baseModels }
    if let list = try? await follows { self.follows = list.items }
    if let list = try? await searches { self.searches = list.items }
    self.sync = try? await sync
    _ = await (hides, likes, library)
    await readFiles()
  }

  private func readLikes() async {
    guard let page = try? await session.send(API.getCivitaiBookmarks()) else { return }
    likes = Dictionary(page.items.map { (Key(kind: $0.kind, id: $0.id), $0) }) { first, _ in first }
    collections = page.lists.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    browse.refilter(.civitai)
  }

  private func readLibrary() async {
    async let models = session.send(API.getModels())
    var all: [LibraryEntry] = []
    var after: String?
    repeat {
      guard let page = try? await session.send(API.getLibraryItems(kind: "loras", after: after)) else { break }
      all += page.items
      after = page.nextCursor.isEmpty ? nil : page.nextCursor
    } while after != nil
    loras = all
    if let list = try? await models { self.models = list.data }
    suited = [:]
    owned = Set(all.filter { $0.installed == true }.compactMap { Self.page($0.source?.url) } + self.models.compactMap { Self.page($0.civitai) })
    ready = true
    reads += 1
    settleBases()
  }

  private func settleBases() {
    let have = Set(loras.compactMap { $0.source?.baseModel })
    ownBases = bases.filter { have.contains($0) || !takers($0).isEmpty }
  }

  private func readFiles() async {
    settleBases()
    guard session.administrator else { return }
    agent = (try? await session.send(API.getSettingsDeployment()).agent) ?? false
    guard agent else { return }
    if let files = try? await session.send(API.getLibraryFiles()) { downloads = files.downloads }
    if let list = try? await session.send(API.getCivitaiRuns()) { runs = list.items }
  }

  func receive(_ event: StudioEvent) {
    switch event {
    case .civitaiBookmarkChanged: Task { await readLikes() }
    case .civitaiHidesChanged: Task { await hides.refresh() }
    case .civitaiFollowsChanged: Task { if let list = try? await session.send(API.getCivitaiFollows()) { follows = list.items } }
    case .civitaiPagesChanged: Task { if let list = try? await session.send(API.getCivitaiPages()) { searches = list.items } }
    case .civitaiSyncChanged: Task { sync = try? await session.send(API.getCivitaiSync()) }
    case .civitaiRunsChanged: Task { if agent, let list = try? await session.send(API.getCivitaiRuns()) { runs = list.items } }
    case .libraryDownload(let change): show(change)
    case .libraryItemSaved, .libraryItemDeleted, .libraryAdapterChanged, .libraryFleetChanged:
      details = [:]
      Task { await readLibrary() }
    default: break
    }
  }

  private func show(_ change: LibraryTitledDownload) {
    guard let data = try? JSONEncoder().encode(change), let download = try? JSONDecoder().decode(AgentDownload.self, from: data) else { return }
    show(download)
  }

  private func show(_ download: AgentDownload) {
    if let index = downloads.firstIndex(where: { $0.id == download.id }) { downloads[index] = download } else { downloads.insert(download, at: 0) }
  }

  // MARK: Listings

  func pages(of query: CivitaiQuery) -> () async throws -> FindPage {
    if case .following = query.source { return following(query) }
    if case .liked = query.source { return likedPages(query) }
    if case .ids(let ids) = query.source {
      return { [unowned self] in FindPage(items: try await media(ids).map(Find.media), last: true) }
    }
    if query.installed, !query.media { return installedPages(query) }
    var cursor: String?
    var number = 1
    return { [unowned self] in
      let page = cursor == nil && number > 1 ? String(number) : nil
      let answer = try await read(query, cursor: cursor, page: page)
      cursor = answer.next.isEmpty ? nil : answer.next
      number += 1
      return FindPage(items: answer.items, last: !answer.more)
    }
  }

  private func read(
    _ query: CivitaiQuery, cursor: String? = nil, page: String? = nil, username: String? = nil
  ) async throws -> (items: [Find], more: Bool, next: String) {
    func some(_ text: String) -> String? { text.isEmpty ? nil : text }
    let bases = query.scoped ? [] : query.bases
    let rating = query.ratings.isEmpty ? nil : String(query.ratings.reduce(0, +))
    let username = username ?? some(query.creator)
    if query.media {
      let answer = try await session.send(
        API.getCivitaiMedia(
          baseModel: bases, cursor: cursor, kind: query.tab == .videos ? "video" : "image", modelId: query.model.map { String($0.id) },
          page: page, period: query.period.rawValue, postId: query.post.map { String($0.id) }, rating: rating, sort: query.sort,
          tag: query.mediaTag?.name, tagId: query.mediaTag.map { String($0.id) }, username: username,
          versionId: query.version.map { String($0.id) }))
      return (answer.items.map(Find.media), answer.hasNext, answer.nextCursor)
    }
    let answer = try await session.send(
      API.getCivitaiModels(
        baseModel: bases, cursor: cursor, kind: query.types, page: page, period: query.period.rawValue, q: some(query.search),
        rating: rating, sort: query.sort, tag: some(query.tag), username: username))
    return (answer.items.map(Find.model), answer.hasNext, answer.nextCursor)
  }

  /// One creator's listing as far as it is read: what is still to show, and where it reads on from.
  private struct Lane {
    let creator: String
    var held: [Find] = []
    var read = 0
    var cursor: String?
    var more = true
  }

  /// Every creator's listing in one order, as Civitai lists one at a time. The best of their next items is only known
  /// once each has one, so it reads on for the creators who have run out, four at once, and stops asking after a few rounds.
  private func following(_ query: CivitaiQuery) -> () async throws -> FindPage {
    var lanes = follows.map { Lane(creator: $0) }
    return { [unowned self] in
      var items: [Find] = []
      for round in 0... {
        let out = lanes.indices.filter { lanes[$0].held.isEmpty && lanes[$0].more }
        if !out.isEmpty, items.count >= 40 || round == 5 { break }
        for start in stride(from: 0, to: out.count, by: 4) {
          let four = out[start..<min(start + 4, out.count)].map { ($0, lanes[$0]) }
          let pages = try await withThrowingTaskGroup(of: (Int, (items: [Find], more: Bool, next: String)).self) { group in
            for (index, lane) in four {
              let page = lane.cursor == nil && lane.read > 0 ? String(lane.read + 1) : nil
              group.addTask { (index, try await self.read(query, cursor: lane.cursor, page: page, username: lane.creator)) }
            }
            return try await group.reduce(into: []) { $0.append($1) }
          }
          for (index, page) in pages {
            (lanes[index].held, lanes[index].more, lanes[index].cursor) = (page.items, page.more, page.next.isEmpty ? nil : page.next)
            lanes[index].read += 1
          }
        }
        if lanes.contains(where: { $0.held.isEmpty && $0.more }) { continue }
        while !lanes.contains(where: { $0.held.isEmpty && $0.more }),
          let best = lanes.indices.filter({ !lanes[$0].held.isEmpty }).max(by: { lanes[$0].held[0].rank(query.sort) < lanes[$1].held[0].rank(query.sort) })
        {
          items.append(lanes[best].held.removeFirst())
        }
        if !lanes.contains(where: \.more) { break }
      }
      return FindPage(items: items, last: !lanes.contains { $0.more || !$0.held.isEmpty })
    }
  }

  /// This Studio's own models, read by ID.
  private func installedPages(_ query: CivitaiQuery) -> () async throws -> FindPage {
    { [unowned self] in
      if !ready { await readLibrary() }
      let ids = Array(owned.prefix(100))
      guard !ids.isEmpty else { return FindPage(items: [], last: true) }
      let rating = query.ratings.isEmpty ? nil : String(query.ratings.reduce(0, +))
      let page = try await session.send(
        API.getCivitaiModels(baseModel: query.scoped ? [] : query.bases, ids: ids.map(String.init), kind: query.types, rating: rating))
      return FindPage(items: page.items.map(Find.model).sorted { $0.rank(query.sort) > $1.rank(query.sort) }, last: true)
    }
  }

  /// The most IDs one request takes.
  private static let batch = 200

  private func likedPages(_ query: CivitaiQuery) -> () async throws -> FindPage {
    var ids: [Int]?
    return { [unowned self] in
      if ids == nil {
        if likes.isEmpty { await readLikes() }
        ids = liked(query).map { if case .model(let id) = $0 { id } else if case .media(let id) = $0 { id } else { 0 } }
      }
      // An order Civitai knows, not Studio, needs every one at hand.
      let dated = query.likedSort == .newest || query.likedSort == .oldest
      var finds: [Find] = []
      var asked = 0
      repeat {
        let batch = Array(ids!.prefix(Self.batch))
        ids!.removeFirst(batch.count)
        guard !batch.isEmpty else { break }
        asked += batch.count
        finds += query.media ? try await media(batch).map(Find.media) : try await session.send(API.getCivitaiModels(ids: batch.map(String.init))).items.map(Find.model)
      } while !dated && !ids!.isEmpty
      let missing = asked - finds.count
      switch query.likedSort {
      case .newest, .oldest: break
      case .popular: finds.sort { ($0.likes ?? 0) > ($1.likes ?? 0) }
      case .popularReverse: finds.sort { ($0.likes ?? 0) < ($1.likes ?? 0) }
      case .name: finds.sort { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
      case .nameReverse: finds.sort { $0.title.localizedStandardCompare($1.title) == .orderedDescending }
      }
      return FindPage(items: finds, last: ids!.isEmpty, missing: missing)
    }
  }

  /// What the account liked of a listing's kind, in the order it was.
  func liked(_ query: CivitaiQuery) -> [Find.ID] {
    let collection: Int? = if case .liked(let id) = query.source { id } else { nil }
    let kind = query.media ? "media" : "model"
    return likes.values
      .filter { $0.kind == kind && (collection == nil || $0.lists.contains(collection!)) }
      .sorted { query.likedSort == .oldest ? $0.savedAt < $1.savedAt : $0.savedAt > $1.savedAt }
      .map { query.media ? .media($0.id) : .model($0.id) }
  }

  func media(_ ids: [Int]) async throws -> [CivitaiItem] {
    let page = try await session.send(API.getCivitaiMedia(ids: ids.map(String.init), limit: String(ids.count)))
    let order = Dictionary(ids.enumerated().map { ($1, $0) }) { first, _ in first }
    return page.items.sorted { order[$0.id] ?? 0 < order[$1.id] ?? 0 }
  }

  /// Whether a listing shows something, once it is narrowed here.
  func shows(_ find: Find, in query: CivitaiQuery) -> Bool {
    if case .ids = query.source { return true }
    let words = query.search.lowercased().split(separator: " ")
    if case .liked(let collection) = query.source {
      guard let like = likes[find.key], collection == nil || like.lists.contains(collection!) else { return false }
      if case .media(let item) = find, (item.kind == "video") != (query.tab == .videos) { return false }
      return matches(find, words)
    }
    if hides.hides(find) { return false }
    switch find {
    case .model(let model): return !(query.hidesOwned && has(model.id))
    case .media(let item):
      if query.hidesOwned, item.mediaId != nil { return false }
      if query.prompted, find.prompt == nil { return false }
      if query.tab == .videos, !query.lengths.isEmpty {
        guard let seconds = item.duration, seconds > 0, query.lengths.contains(.init(seconds: seconds)) else { return false }
      }
      return matches(find, words)
    case .post: return false
    }
  }

  /// Civitai searches models itself; what else is searched, by every word, is what has been read.
  private func matches(_ find: Find, _ words: [Substring]) -> Bool {
    guard !words.isEmpty else { return true }
    let text =
      switch find {
      case .model(let model): [model.name, model.creator?.username ?? "", model.modelVersions.first?.baseModel ?? ""] + model.tags
      case .media(let item): [item.generation?.prompt ?? "", item.username, item.baseModel ?? ""] + item.tags.map(\.name)
      case .post: [String]()
      }
    let all = text.joined(separator: " ").lowercased()
    return words.allSatisfy { all.contains($0) }
  }

  // MARK: One thing

  func model(_ id: Int, fresh: Bool = false) async throws -> CivitaiModel {
    if !fresh, let known = details[id] { return known }
    let model = try await session.send(API.getCivitaiModels(id: id))
    details[id] = model
    return model
  }

  /// A version's samples as Civitai lists them, with their prompts and settings.
  func samples(of version: CivitaiModelVersion) async throws -> [CivitaiItem] {
    if let known = samples[version.id] { return known }
    let ids = version.images.map(\.id).filter { $0 > 0 }
    let items = ids.isEmpty ? [] : try await media(ids)
    samples[version.id] = items
    return items
  }

  /// A model's newest version's samples; its listing carries only the first.
  func samples(of model: CivitaiModel) async throws -> [CivitaiItem] {
    guard let version = try await self.model(model.id).modelVersions.first else { return [] }
    return try await samples(of: version)
  }

  func post(_ id: Int) async throws -> [CivitaiItem] {
    if let known = posts[id] { return known }
    let items = try await session.send(API.getCivitaiMedia(postId: String(id))).items
    posts[id] = items
    return items
  }

  // MARK: Likes & collections

  func liked(_ find: Find) -> Bool { likes[find.key] != nil }
  func collected(_ find: Find, in list: Int) -> Bool { likes[find.key]?.lists.contains(list) ?? false }

  private func edit(_ find: Find, lists: [Int]? = nil, note: String? = nil) -> CivitaiBookmarkEditInput {
    CivitaiBookmarkEditInput(id: find.key.id, kind: find.key.kind, lists: lists, note: note, prompt: find.prompt.map(BrowsePrompt.stripped))
  }

  /// Likes things, or once all are liked takes them out of every collection with Undo.
  func toggleLike(_ finds: [Find], quiet: Bool = false) {
    guard finds.allSatisfy(liked) else {
      let new = finds.filter { !liked($0) }
      return change(CivitaiBookmarkChangeInput(items: new.map { edit($0) }))
    }
    let had = finds.compactMap { find in likes[find.key].map { edit(find, lists: $0.lists, note: $0.note) } }
    change(CivitaiBookmarkChangeInput(items: finds.map { edit($0) }, remove: true))
    if quiet { return }
    session.say(finds.count == 1 ? "Removed from Liked" : "Removed \(finds.count) from Liked", undoes: "Unlike") { self.change(CivitaiBookmarkChangeInput(items: had)) }
  }

  /// Puts things in a collection, or once all are in it takes them out with Undo; they stay liked.
  func collect(_ finds: [Find], in list: CivitaiBookmarkList) {
    let items = finds.map { edit($0) }
    guard finds.allSatisfy({ collected($0, in: list.id) }) else { return change(CivitaiBookmarkChangeInput(add: list.id, items: items)) }
    change(CivitaiBookmarkChangeInput(from: list.id, items: items))
    session.say(finds.count == 1 ? "Removed from \(list.name)" : "Removed \(finds.count) from \(list.name)", undoes: "Remove From Collection") { self.change(CivitaiBookmarkChangeInput(add: list.id, items: items)) }
  }

  func note(_ note: String, on find: Find) { change(CivitaiBookmarkChangeInput(items: [edit(find, note: note)])) }

  func collect(_ finds: [Find], inNew name: String) async {
    await session.perform {
      let list = try await session.send(API.postCivitaiLists(body: CivitaiListFormInput(name: name)))
      collections.append(list)
      if !finds.isEmpty { change(CivitaiBookmarkChangeInput(add: list.id, items: finds.map { edit($0) })) }
    }
  }

  func rename(_ list: CivitaiBookmarkList, to name: String) async {
    await session.perform {
      let renamed = try await session.send(API.putCivitaiLists(id: list.id, body: CivitaiListRenameInput(name: name)))
      if let index = collections.firstIndex(where: { $0.id == list.id }) { collections[index] = renamed }
    }
  }

  func delete(_ list: CivitaiBookmarkList) async -> Bool {
    await session.perform {
      _ = try await session.send(API.deleteCivitaiLists(id: list.id))
      collections.removeAll { $0.id == list.id }
    }
  }

  /// Shows a change at once, and puts it back if Studio refuses it.
  private func change(_ change: CivitaiBookmarkChangeInput) {
    let before = likes
    let now = Int(Date.now.timeIntervalSince1970 * 1000)
    for item in change.items ?? [] {
      let key = Key(kind: item.kind, id: item.id)
      if change.remove == true {
        likes[key] = nil
        continue
      }
      var like = likes[key] ?? CivitaiBookmark(id: item.id, kind: item.kind, savedAt: now)
      if let lists = item.lists { like.lists = lists }
      if let note = item.note { like.note = note }
      if let from = change.from { like.lists.removeAll { $0 == from } }
      if let add = change.add, !like.lists.contains(add) { like.lists.append(add) }
      likes[key] = like
    }
    browse.refilter(.civitai)
    Task {
      if await !session.perform({ _ = try await session.send(API.postCivitaiBookmarks(body: change)) }) {
        likes = before
        browse.refilter(.civitai)
      }
    }
  }

  // MARK: Following & saved searches

  func follows(_ creator: String) -> Bool { follows.contains { $0.caseInsensitiveCompare(creator) == .orderedSame } }

  func toggleFollow(_ creator: String) {
    let before = follows
    let following = follows(creator)
    follows = following
      ? before.filter { $0.caseInsensitiveCompare(creator) != .orderedSame }
      : (before + [creator]).sorted { $0.localizedStandardCompare($1) == .orderedAscending }
    Task {
      let saved = await session.perform {
        follows = try await session.send(following ? API.deleteCivitaiFollows(username: creator) : API.putCivitaiFollows(username: creator)).items
      }
      if !saved { follows = before }
    }
  }

  /// Keeps a listing as a saved search, or renames one.
  func save(search path: String, named name: String, id: String = UUID().uuidString.lowercased()) async {
    await session.perform {
      searches = try await session.send(API.putCivitaiPages(id: id, body: CivitaiPageFormInput(name: name, path: path))).items
    }
  }

  func delete(_ search: CivitaiSavedPage) async {
    let before = searches
    searches.removeAll { $0.id == search.id }
    if await !session.perform({ _ = try await session.send(API.deleteCivitaiPages(id: search.id)) }) { searches = before }
  }

  // MARK: What runs here

  private static func page(_ url: String?) -> Int? { url?.firstMatch(of: /\/models\/(\d+)/).flatMap { Int($0.1) } }

  /// Studio's models that run a LoRA made for a base model, worked out once for each base.
  func takers(_ base: String) -> [HttpapiModelEntry] {
    let models = models
    if let known = suited[base] { return known }
    let found = models.filter { model in model.loraBases.contains { CivitaiBase.suits(base, $0) } }
    suited[base] = found
    return found
  }

  /// Whether a LoRA for one of these bases runs here; nothing for what isn't a LoRA.
  func works(_ type: String, _ bases: [String]) -> Bool? {
    guard CivitaiTerms.installable(type), models.contains(where: { !$0.loraBases.isEmpty }) else { return nil }
    return bases.contains { !takers($0).isEmpty }
  }

  /// The model Radiance serves from a Civitai model's page.
  func serving(_ model: Int) -> HttpapiModelEntry? { models.first { Self.page($0.civitai) == model } }

  /// An installed LoRA by its Library record.
  func lora(_ id: String?) -> LibraryEntry? { id.flatMap { id in loras.first { $0.id == id && $0.installed == true } } }

  /// The installed LoRA that came from a Civitai model's page, whichever version it is.
  func installed(_ model: Int) -> LibraryEntry? { loras.first { $0.installed == true && Self.page($0.source?.url) == model } }

  func has(_ model: Int) -> Bool { owned.contains(model) }

  /// The version a model opens on: the newest this Studio runs, else the newest anyone may download.
  func version(of model: CivitaiModel, asked: Int?) -> CivitaiModelVersion? {
    let versions = model.modelVersions
    return versions.first { $0.id == asked } ?? versions.first { $0.earlyAccess != true && !takers($0.baseModel).isEmpty }
      ?? versions.first { $0.earlyAccess != true } ?? versions.first
  }

  // MARK: Installing

  var installs: Bool { session.administrator && agent }

  func download(_ version: Int) -> AgentDownload? {
    downloads.first { $0.url.firstMatch(of: /\/api\/download\/models\/(\d+)/).flatMap { Int($0.1) } == version }
  }

  /// How far a version's install has got while it is under way.
  func installing(_ version: Int?) -> String? {
    guard let version, let download = download(version), download.state == "queued" || download.state == "downloading" else { return nil }
    guard download.state == "downloading", let total = download.total, total > 0 else { return "Installing…" }
    return "Installing \((Double(download.received) / Double(total)).formatted(.percent.precision(.fractionLength(0))))"
  }

  /// The installed version of the same base model, which an update replaces.
  func older(than version: CivitaiModelVersion, of model: CivitaiModel) -> CivitaiModelVersion? {
    model.modelVersions.first { $0.id != version.id && $0.baseModel == version.baseModel && lora($0.libraryId) != nil }
  }

  func canInstall(_ version: CivitaiModelVersion, of model: CivitaiModel) -> Bool {
    installs && CivitaiTerms.installable(model.type) && version.earlyAccess != true && lora(version.libraryId) == nil
  }

  func install(_ version: Int, replacing record: String? = nil) async {
    await session.perform { show(try await session.send(API.postCivitaiModelVersionsInstall(id: version, replaces: record))) }
  }

  /// The name a project uses a model by, installing its LoRA first where the account may.
  func name(of model: CivitaiModel, installs wanted: Bool) async throws -> String? {
    guard CivitaiTerms.installable(model.type) else { return serving(model.id)?.id }
    if let own = installed(model.id) { return own.id }
    guard wanted, installs, let version = version(of: try await self.model(model.id), asked: nil), version.earlyAccess != true else { return nil }
    let download = try await session.send(API.postCivitaiModelVersionsInstall(id: version.id))
    show(download)
    return (download.name as NSString).deletingPathExtension
  }

  func cancel(_ run: CivitaiWaitingRun) async {
    await session.perform { runs = try await session.send(API.deleteCivitaiRuns(id: run.id)).items }
  }

  func waited(_ list: CivitaiRunList) { runs = list.items }

  // MARK: What made an item

  /// An image with what its own file says of how it was made, where its post says nothing.
  func filled(_ item: CivitaiItem) async -> CivitaiItem {
    guard !item.video, item.generation?.prompt?.isEmpty != false else { return item }
    if files[item.id] == nil, let answer = try? await session.send(API.getCivitaiMediaMetadata(id: item.id)) {
      files[item.id] = .some(answer.metadata.flatMap { CivitaiGeneration(item.generation, file: $0) })
    }
    var item = item
    if let made = files[item.id] ?? nil { item.generation = made }
    return item
  }

  /// The models an item used, by Civitai's version or a file's hash.
  func resources(of item: CivitaiItem) async throws -> [CivitaiUsedResource] {
    let used = item.generation?.resources ?? []
    let versions = used.compactMap(\.versionId).filter { $0 > 0 }.map(String.init)
    let hashes = used.filter { ($0.versionId ?? 0) == 0 }.compactMap(\.hash)
    guard !versions.isEmpty || !hashes.isEmpty else { return [] }
    return try await session.send(API.getCivitaiResources(hash: hashes, version: versions)).items
  }

  /// An item's prompt as a draft, on its model and LoRAs where this Studio has them.
  func draft(_ item: CivitaiItem) async -> Draft {
    let made = item.generation
    var draft = Draft()
    draft.prompt = BrowsePrompt.stripped(made?.prompt ?? "")
    draft.negative = made?.negative ?? ""
    draft.seed = made?.seed.flatMap(UInt64.init)
    let used = (try? await resources(of: item)) ?? []
    let loras = ClonePlan.loras(made, named: used, library: loras).filter { $0.installed != nil }
    let model =
      used.lazy.compactMap { self.serving($0.modelId)?.id }.first ?? loras.first.flatMap { takers($0.base).first?.id }
      ?? item.baseModel.flatMap { takers($0).first?.id }
    guard let model else { return draft }
    draft.model = model
    draft.loras = loras.filter { lora in lora.base.isEmpty || takers(lora.base).contains { $0.id == model } }
      .map { Draft.Lora(name: $0.installed!, strength: $0.strength) }
    return draft
  }
}

extension Find {
  /// How Civitai's likes name it.
  var key: CivitaiStore.Key {
    switch self {
    case .model(let model): .init(kind: "model", id: model.id)
    case .media(let item): .init(kind: "media", id: item.id)
    case .post: .init(kind: "post", id: 0)
    }
  }

  /// When it was made, as Civitai writes it.
  fileprivate var made: String {
    switch self {
    case .model(let model): model.modelVersions.first?.publishedAt ?? ""
    case .media(let item): item.createdAt ?? ""
    case .post: ""
    }
  }
}

extension CivitaiBookmark {
  init(id: Int, kind: String, savedAt: Int) {
    let fields: [String: JSONValue] = ["id": .number(Double(id)), "kind": .string(kind), "savedAt": .number(Double(savedAt)), "lists": .array([])]
    self = try! JSONDecoder().decode(Self.self, from: JSONEncoder().encode(fields))
  }
}

extension Find {
  /// The figure one of Civitai's sorts goes by, the highest first.
  fileprivate func rank(_ sort: String) -> Double {
    let at: Double =
      switch self {
      case .model(let model): model.publishedAt.flatMap(CivitaiTerms.date)?.timeIntervalSince1970 ?? 0
      case .media(let item): CivitaiTerms.date(item.createdAt)?.timeIntervalSince1970 ?? 0
      case .post: 0
      }
    switch sort {
    case CivitaiQuery.newest: return at
    case CivitaiQuery.oldest: return -at
    case "Most Downloaded": if case .model(let model) = self { return Double(model.stats?.downloadCount ?? 0) } else { return 0 }
    case "Most Comments": return Double(comments ?? 0)
    case "Most Reactions":
      guard case .media(let item) = self, let stats = item.stats else { return 0 }
      return Double(stats.likeCount + stats.heartCount + stats.laughCount + stats.cryCount)
    default: return Double(likes ?? 0)
    }
  }
}
