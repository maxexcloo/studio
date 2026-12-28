import StudioKit
import SwiftUI

/// What the app does to items, the same from every screen: shown at once, then confirmed by Studio.
extension Session {
  func rate(_ item: StoreMedia, _ rating: GalleryQuery.Rating) {
    let verdict = item.verdict == rating.rawValue ? GalleryQuery.Rating.neutral.rawValue : rating.rawValue
    change(item) { $0.verdict = verdict } sending: {
      API.putMediaVerdict(id: item.id, body: HttpapiVerdictFormInput(verdict: verdict))
    }
  }

  func describe(_ item: StoreMedia, title: String, notes: String) {
    change(item) {
      $0.title = title
      $0.notes = notes
    } sending: {
      API.patchMedia(id: item.id, body: HttpapiDetailsFormInput(notes: notes, title: title))
    }
  }

  func describe(runOf item: StoreMedia, title: String, notes: String) {
    guard let run = item.setId else { return }
    Task {
      await perform {
        _ = try await send(API.putSets(set: run, body: HttpapiSetFormInput(notes: notes, title: title)))
        show(try await send(API.getMedia(id: item.id)))
      }
    }
  }

  @discardableResult
  func delete(_ ids: [Int]) async -> Bool {
    await perform {
      if ids.count == 1 {
        _ = try await send(API.deleteMedia(id: ids[0]))
      } else {
        try await bulk("delete", ids)
      }
      tell(.galleryPurged(StoreIDs(ids: ids)))
      await Spotlight.forget(ids)
    }
  }

  func rate(_ ids: [Int], _ rating: GalleryQuery.Rating) async {
    await perform { try await bulk(rating.rawValue, ids) }
  }

  /// Rates items together, with Undo giving each the rating it had.
  func rate(together items: [StoreMedia], _ rating: GalleryQuery.Rating) async {
    let before = Dictionary(grouping: items) { GalleryQuery.Rating(rawValue: $0.verdict) ?? .neutral }.mapValues { $0.map(\.id) }
    guard await perform({ try await bulk(rating.rawValue, items.map(\.id)) }) else { return }
    let done = switch rating {
    case .star: "Liked"
    case .hide: "Disliked"
    case .neutral: "Unrated"
    }
    say(items.count == 1 ? "1 Item \(done)" : "\(items.count.formatted()) Items \(done)", undoes: "Rating") { [self] in
      Task { for (rating, ids) in before { await rate(ids, rating) } }
    }
  }

  @discardableResult
  func uncollect(_ ids: [Int], from collection: String) async -> Bool {
    await perform { _ = try await send(API.deleteGalleryCollectionsMedia(collection: collection, body: HttpapiCollectionMediaFormInput(ids: ids))) }
  }

  @discardableResult
  func collect(_ ids: [Int], in collection: String) async -> Bool {
    await perform {
      // Studio takes a hundred at a time.
      for start in stride(from: 0, to: ids.count, by: 100) {
        _ = try await send(
          API.postGalleryCollectionsMedia(
            collection: collection, body: HttpapiCollectionMediaFormInput(ids: Array(ids[start..<min(start + 100, ids.count)]))))
      }
    }
  }

  private func bulk(_ action: String, _ ids: [Int]) async throws {
    var results: [HttpapiBulkResult] = []
    for start in stride(from: 0, to: ids.count, by: 100) {
      results += try await send(
        API.postMediaBulk(body: HttpapiBulkFormInput(action: action, ids: Array(ids[start..<min(start + 100, ids.count)]))))
    }
    let failed = results.compactMap(\.error)
    if let first = failed.first {
      problem = failed.count == 1 ? first : "\(failed.count) items couldn't be changed. \(first)"
    }
  }

  private func change(
    _ item: StoreMedia, _ edit: (inout StoreMedia) -> Void, sending request: @escaping () -> StudioRequest<StoreMedia>
  ) {
    var next = item
    edit(&next)
    show(next)
    Task {
      if await !perform({ show(try await send(request())) }) { show(item) }
    }
  }

  private func show(_ item: StoreMedia) { tell(.mediaUpdated(item)) }
}

nonisolated extension StoreIDs {
  init(ids: [Int]) {
    self = try! JSONDecoder().decode(Self.self, from: JSONEncoder().encode(["ids": ids]))
  }
}

/// What can be done to an item, in the order of every action.
struct ItemMenuRows {
  /// `making` holds what is used most, and `alike`, `adding`, `copying` and `more` open from rows of their own.
  let rating, sharing, making, alike, adding, copying, more, deleting: [MenuRow]

  /// An item's menu: a row of symbols, what makes something of it, the rest a level down, and Delete. The screen's
  /// own rows come first, and `without` names those its bar shows already.
  func groups(opening: [MenuRow] = [], without: Set<String> = []) -> [MenuGroup] {
    func kept(_ rows: [MenuRow]) -> [MenuRow] { rows.filter { !without.contains($0.title) } }
    let below = [("More Like This", "square.on.square.dashed", alike), ("Add To", "plus", adding), ("Copy", StudioAction.copy.symbol, copying), ("More", "ellipsis", more)]
    return [
      MenuGroup(rows: opening), MenuGroup(rows: kept(rating + sharing), symbols: true), MenuGroup(rows: kept(making)),
      MenuGroup(rows: below.flatMap { title, symbol, rows in
        let rows = kept(rows)
        // One alone needs no level of its own.
        return rows.count < 2 ? rows : [MenuRow(title: title, symbol: symbol, does: .open([MenuGroup(rows: rows)]))]
      }),
      MenuGroup(rows: kept(deleting)),
    ].filter { !$0.rows.isEmpty }
  }

  /// All of it in view, for the menu bar.
  var whole: [MenuGroup] {
    [rating, making, alike, adding, sharing, [MenuRow(title: "Copy", symbol: StudioAction.copy.symbol, does: .open([MenuGroup(rows: copying)]))] + more, deleting]
      .map { MenuGroup(rows: $0) }
  }

  /// `among` is the list it shows in, whose folded tiles stand for a whole chat.
  init(item: StoreMedia, session: Session, among: GalleryQuery? = nil, delete: @escaping () -> Void) {
    let router = session.router
    let kind = GalleryQuery.Kind(rawValue: item.kind) ?? .image
    let still = item.kind == "image", audio = item.kind == "audio"
    func change(_ mode: ChangeMode) { router.sheet = .change([item.id], mode) }

    rating = (StudioAction.accept.suits(item, in: session) ? [.button(.accept) { session.dream.accept([item.id]) }] : []) + [
      Self.rate(.like, item.liked) { session.rate(item, .star) }, Self.rate(.dislike, item.disliked) { session.rate(item, .hide) },
    ]

    var making: [MenuRow] = []
    if !audio {
      making.append(.button(.edit) { change(.edit) })
      making.append(.button(.animate, item.kind == "video" ? "Extend…" : nil) { change(.animate) })
    }
    making.append(.button(.recreate) { change(.recreate) })
    if session.canUpscale(item) {
      making.append(MenuRow(title: "Upscale", symbol: StudioAction.upscale.symbol, does: .open(session.upscaleMenu(for: item))))
    }
    self.making = making

    var alike: [MenuRow] = []
    if !item.prompt.isEmpty { alike.append(.button(.runAgain) { Changing(items: [item], mode: .recreate, session: session).again() }) }
    if StudioAction.iterate.suits(item, in: session) { alike.append(.button(.iterate) { router.open(.trail(Trail.fresh(from: item.id))) }) }
    alike.append(.button("Similar", "square.on.square.dashed") {
      var query = GalleryQuery(kind: kind)
      query.similar = [item.id]
      router.open(.gallery(query))
    })
    if among?.view != .chats, let run = item.setId, !audio, item.hidden != true {
      alike.append(.button("Review Run", "rectangle.stack") {
        let name = item.setTitle.flatMap { $0.isEmpty ? nil : $0 } ?? "Run"
        router.open(.review(GalleryQuery(kind: kind, view: .run(id: run, name: name))))
      })
    }
    if item.origin == "chat", let chat = item.originRef, !audio, item.hidden != true, session.has(plugin: "chat") {
      alike.append(.button("Review Chat", "bubble.left.and.text.bubble.right") {
        router.open(.review(GalleryQuery(kind: kind, view: .source(origin: "chat", ref: chat, name: item.originDetail ?? "Chat"))))
      })
    }
    self.alike = alike

    var adding: [MenuRow] = []
    if StudioAction.chat.suits(item, in: session) { adding.append(.button(.chat) { router.open(.newChat(ChatStart(pictures: [item.id]))) }) }
    adding.append(.button(.collect) { router.sheet = .collections([item.id]) })
    if StudioAction.project.suits(item, in: session) { adding.append(.button(.project) { router.sheet = .projects([item.id]) }) }
    if still { adding.append(.button("New Character…", "person.crop.circle.badge.plus") { router.sheet = .character(CharacterStart(source: item.id)) }) }
    self.adding = adding

    sharing =
      [MenuRow(title: StudioAction.share.menuTitle, symbol: StudioAction.share.symbol, does: .share(MediaFile(item: item, client: session.account.client)))]
      + (session.canSave(item) ? [.button(.save) { session.save([item]) }] : [])
    copying = session.copies(of: item)
    var more: [MenuRow] = [.button("Title & Notes…", "pencil") { router.sheet = .notes(item.id) }]
    if item.kind == "video" { more.append(.button("Download GIF", "photo.stack") { session.saveGif(of: item) }) }
    if session.offers(.itemLinks(item.id)) { more.append(.button("Share Links", "link") { router.open(.itemLinks(item.id)) }) }
    if let open = session.openWindow { more.append(.button(.open) { open(item.id) }) }
    more.append(.button(.report) { router.sheet = .report(item.id) })
    self.more = more
    deleting = [.button(.delete, nil, delete)]
  }

  private static func rate(_ action: StudioAction, _ on: Bool, _ run: @escaping () -> Void) -> MenuRow {
    MenuRow(title: on ? "Undo \(action.title)" : action.title, symbol: on ? action.symbol + ".fill" : action.symbol, action: action, does: .run(run))
  }
}

/// An item's menu in SwiftUI.
struct ItemMenu<Opening: View, Making: View>: View {
  @Environment(Session.self) private var session

  let item: StoreMedia
  var delete: () -> Void
  /// The titles of rows the screen leaves out.
  var without: Set<String> = []
  /// The screen's own rows, before the item's and after them.
  @ViewBuilder var opening: Opening
  @ViewBuilder var making: Making

  var body: some View {
    Section { opening }
    MenuGroups(groups: ItemMenuRows(item: item, session: session, delete: delete).groups(without: without))
    Section { making }
  }
}

extension ItemMenu where Opening == EmptyView, Making == EmptyView {
  init(item: StoreMedia, delete: @escaping () -> Void) {
    self.init(item: item, delete: delete) {} making: {}
  }
}

/// What of an item goes to the clipboard.
extension Session {
  func copies(of item: StoreMedia) -> [MenuRow] {
    var rows: [MenuRow] = []
    if item.kind == "image" { rows.append(.button("Copy Image", "photo") { self.copyImage(item) }) }
    func text(_ name: String, _ symbol: String, _ value: String?) {
      guard let value, !value.isEmpty else { return }
      rows.append(.button("Copy \(name)", symbol) {
        self.copy(name, value)
      })
    }
    text("Prompt", "text.quote", item.prompt)
    text("Negative Prompt", "text.badge.minus", item.settings.negative)
    text("Title", "textformat", item.title)
    text("Notes", "note.text", item.notes)
    rows.append(.button("Copy Details", "doc.text") {
      Task {
        // The item's own read adds its file size and timing, which a list's copy lacks.
        let whole = (try? await self.send(API.getMedia(id: item.id))) ?? item
        self.copy("Details", ItemFacts(item: whole).text(administrator: self.administrator))
      }
    })
    if offers(.itemLinks(item.id)) {
      rows.append(.button(.copyLink) {
        Task {
          await self.perform { self.copy("Link", try await self.send(API.postSharesMedia(id: item.id)).url) }
        }
      })
    }
    return rows
  }

  /// Copies the items' files, as Copy does in Photos and Finder.
  func copy(_ items: [StoreMedia]) {
    let files = items.map { MediaFile(item: $0, client: account.client) }
    guard !files.isEmpty else { return }
    let said = files.count == 1 ? "Item Copied" : "\(files.count) Items Copied"
    #if os(iOS)
      // Each file is fetched once it is pasted.
      UIPasteboard.general.itemProviders = files.map(\.provider)
      say(said)
    #else
      Task {
        await perform {
          var urls: [URL] = []
          for file in files { urls.append(try await file.fetch()) }
          NSPasteboard.general.clearContents()
          NSPasteboard.general.writeObjects(urls as [NSURL])
          say(said)
        }
      }
    #endif
  }

  private func copyImage(_ item: StoreMedia) {
    Task {
      await perform {
        let file = MediaFile(item: item, client: account.client)
        let url = try await file.fetch()
        defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
        let data = try Data(contentsOf: url)
        #if os(iOS)
          UIPasteboard.general.setData(data, forPasteboardType: file.type.identifier)
        #else
          NSPasteboard.general.clearContents()
          guard let image = NSImage(data: data) else { throw Refusal("Couldn't copy the image.") }
          NSPasteboard.general.writeObjects([image])
        #endif
        say("Image Copied")
      }
    }
  }
}
