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

  func delete(_ ids: [Int]) async {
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

  func uncollect(_ ids: [Int], from collection: String) async {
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

/// What an item's menu holds, in the order of every action: rating, making from it, organising, sharing, its record, and Delete.
struct ItemMenuRows {
  let rating, making, organising, sharing, record, deleting: [MenuRow]

  var groups: [MenuGroup] { groups() }

  /// The whole menu, with the screen's own rows first.
  func groups(opening: [MenuRow] = []) -> [MenuGroup] {
    [opening, rating, making, organising, sharing, record, deleting].map { MenuGroup(rows: $0) }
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
    if !item.prompt.isEmpty { making.append(.button(.runAgain) { Changing(items: [item], mode: .recreate, session: session).again() }) }
    if StudioAction.iterate.suits(item, in: session) { making.append(.button(.iterate) { router.open(.trail(Trail.fresh(from: item.id))) }) }
    if session.canUpscale(item) {
      making.append(MenuRow(title: "Upscale", symbol: StudioAction.upscale.symbol, does: .open(session.upscaleMenu(for: item))))
    }
    self.making = making

    var organising: [MenuRow] = []
    if StudioAction.chat.suits(item, in: session) { organising.append(.button(.chat) { router.open(.newChat(ChatStart(pictures: [item.id]))) }) }
    organising.append(.button(.collect) { router.sheet = .collections([item.id]) })
    if StudioAction.project.suits(item, in: session) { organising.append(.button(.project) { router.sheet = .projects([item.id]) }) }
    if still { organising.append(.button("New Character…", "person.crop.circle.badge.plus") { router.sheet = .character(CharacterStart(source: item.id)) }) }
    organising.append(.button("Similar", "square.on.square.dashed") {
      var query = GalleryQuery(kind: kind)
      query.similar = [item.id]
      router.open(.gallery(query))
    })
    if among?.view != .chats, let run = item.setId, !audio, item.hidden != true {
      organising.append(.button("Review Run", "rectangle.stack") {
        let name = item.setTitle.flatMap { $0.isEmpty ? nil : $0 } ?? "Run"
        router.open(.review(GalleryQuery(kind: kind, view: .run(id: run, name: name))))
      })
    }
    if item.origin == "chat", let chat = item.originRef, !audio, item.hidden != true, session.has(plugin: "chat") {
      organising.append(.button("Review Chat", "bubble.left.and.text.bubble.right") {
        router.open(.review(GalleryQuery(kind: kind, view: .source(origin: "chat", ref: chat, name: item.originDetail ?? "Chat"))))
      })
    }
    if let open = session.openWindow { organising.append(.button(.open) { open(item.id) }) }
    self.organising = organising

    var sharing = [
      MenuRow(
        title: StudioAction.share.menuTitle, symbol: StudioAction.share.symbol, does: .share(MediaFile(item: item, client: session.account.client)))
    ]
    if session.canSave(item) { sharing.append(.button(.save) { session.save([item]) }) }
    if item.kind == "video" { sharing.append(.button("Download GIF", "photo.stack") { session.saveGif(of: item) }) }
    sharing.append(MenuRow(title: "Copy", symbol: StudioAction.copy.symbol, does: .open([MenuGroup(rows: session.copies(of: item))])))
    if session.offers(.itemLinks(item.id)) { sharing.append(.button("Share Links", "link") { router.open(.itemLinks(item.id)) }) }
    self.sharing = sharing
    record = [.button("Title & Notes…", "pencil") { router.sheet = .notes(item.id) }, .button(.report) { router.sheet = .report(item.id) }]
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
  /// The screen's own rows, such as Select and Iterate's Continue From Here.
  @ViewBuilder var opening: Opening
  @ViewBuilder var making: Making

  var body: some View {
    let rows = ItemMenuRows(item: item, session: session, delete: delete)
    Section { opening }
    MenuGroups(groups: [MenuGroup(rows: kept(rows.rating))])
    Section {
      MenuRows(rows: kept(rows.making))
      making
    }
    MenuGroups(groups: [rows.organising, rows.sharing, rows.record, rows.deleting].map { MenuGroup(rows: kept($0)) })
  }

  private func kept(_ rows: [MenuRow]) -> [MenuRow] { without.isEmpty ? rows : rows.filter { !without.contains($0.title) } }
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
