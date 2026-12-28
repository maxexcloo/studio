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
    say(items.count == 1 ? "1 Item \(done)" : "\(items.count.formatted()) Items \(done)") { [self] in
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

/// What an item's menu holds, in one order on every screen: making from it, rating, organising, sharing,
/// its record, and Delete.
struct ItemMenuRows {
  let making, organising, sharing, record, deleting: [MenuRow]
  private(set) var rating: [MenuRow]

  var groups: [MenuGroup] { [making, rating, organising, sharing, record, deleting].map { MenuGroup(rows: $0) } }

  /// `among` is the list it shows in, whose folded tiles stand for a whole chat.
  init(item: StoreMedia, session: Session, among: GalleryQuery? = nil, delete: @escaping () -> Void) {
    let router = session.router
    func change(_ mode: ChangeMode) { router.sheet = .change([item.id], mode) }
    var making: [MenuRow] = []
    if item.kind != "audio" {
      making.append(.button(item.kind == "video" ? "Extend…" : "Animate…", "film") { change(.animate) })
      making.append(.button("Edit…", "paintbrush") { change(.edit) })
    }
    if item.kind == "image", !item.prompt.isEmpty {
      making.append(.button("Continue in Iterate", "arrow.trianglehead.2.clockwise") { router.open(.trail(Trail.fresh(from: item.id))) })
    }
    making.append(.button("Recreate…", "arrow.clockwise") { change(.recreate) })
    if !item.prompt.isEmpty {
      making.append(.button("Run Again", "shuffle") { Changing(items: [item], mode: .recreate, session: session).again() })
    }
    if session.canUpscale(item) {
      making.append(MenuRow(title: "Upscale", symbol: "arrow.up.left.and.arrow.down.right", does: .open(session.upscaleMenu(for: item))))
    }
    if item.kind != "audio", session.offers(.chats) {
      making.append(.button("Chat About This", "bubble.left") { router.open(.newChat(ChatStart(pictures: [item.id]))) })
    }
    self.making = making
    rating = [
      .button(item.liked ? "Undo Like" : "Like", item.liked ? "hand.thumbsup.fill" : "hand.thumbsup") { session.rate(item, .star) },
      .button(item.disliked ? "Undo Dislike" : "Dislike", item.disliked ? "hand.thumbsdown.fill" : "hand.thumbsdown") {
        session.rate(item, .hide)
      },
    ]
    var organising: [MenuRow] = session.openWindow.map { open in [.button("Open in New Window", "macwindow.badge.plus") { open(item.id) }] } ?? []
    organising += [
      .button("Add to Collection…", "folder.badge.plus") { router.sheet = .collections([item.id]) },
      .button("Similar", "square.on.square.dashed") {
        var query = GalleryQuery(kind: GalleryQuery.Kind(rawValue: item.kind) ?? .image)
        query.similar = [item.id]
        router.open(.gallery(query))
      },
    ]
    if among?.view != .chats, let run = item.setId, item.kind != "audio", item.hidden != true {
      organising.append(.button("Review Run", "rectangle.stack") {
        var query = GalleryQuery(kind: GalleryQuery.Kind(rawValue: item.kind) ?? .image)
        query.view = .run(id: run, name: item.setTitle.flatMap { $0.isEmpty ? nil : $0 } ?? "Run")
        router.open(.review(query))
      })
    }
    if item.origin == "chat", let chat = item.originRef, item.kind != "audio", item.hidden != true, session.has(plugin: "chat") {
      organising.append(.button("Review Chat", "bubble.left.and.text.bubble.right") {
        let kind = GalleryQuery.Kind(rawValue: item.kind) ?? .image
        router.open(.review(GalleryQuery(kind: kind, view: .source(origin: "chat", ref: chat, name: item.originDetail ?? "Chat"))))
      })
    }
    if item.kind == "image" {
      organising.append(.button("New Character…", "person.crop.circle.badge.plus") { router.sheet = .character(CharacterStart(source: item.id)) })
    }
    if ItemAction.accept.suits(item, in: session) {
      rating.insert(.button("Accept", "checkmark") { session.dream.accept([item.id]) }, at: 0)
    }
    if session.has(plugin: "dream"), item.kind != "audio" {
      organising.insert(.button("Add to Dream Project…", "moon.stars") { router.sheet = .projects([item.id]) }, at: organising.firstIndex { $0.title == "Similar" } ?? 0)
    }
    self.organising = organising
    var sharing = [
      MenuRow(title: "Share…", symbol: "square.and.arrow.up", does: .share(MediaFile(item: item, client: session.account.client)))
    ]
    if session.canSave(item) { sharing.append(.button(Session.saveTitle, "square.and.arrow.down") { session.save([item]) }) }
    if item.kind == "video" { sharing.append(.button("Download GIF", "photo.stack") { session.saveGif(of: item) }) }
    sharing.append(MenuRow(title: "Copy", symbol: "doc.on.doc", does: .open([MenuGroup(rows: session.copies(of: item))])))
    if session.offers(.itemLinks(item.id)) { sharing.append(.button("Share Links", "link") { router.open(.itemLinks(item.id)) }) }
    self.sharing = sharing
    record = [
      .button("Report…", "flag") { router.sheet = .report(item.id) },
      .button("Title & Notes…", "pencil.line") { router.sheet = .notes(item.id) },
    ]
    deleting = [.button("Delete", "trash", destructive: true, delete)]
  }

  /// The whole menu, with the screen's own rows first.
  func groups(opening: [MenuRow] = []) -> [MenuGroup] {
    [opening, making, rating, organising, sharing, record, deleting].map { MenuGroup(rows: $0) }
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
    Section {
      MenuRows(rows: kept(rows.making))
      making
    }
    MenuGroups(groups: rows.groups.dropFirst().map { MenuGroup(rows: kept($0.rows)) })
  }
}

extension ItemMenu {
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
        Pasteboard.copy(value)
        self.mention("\(name) Copied")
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
        Pasteboard.copy(ItemFacts(item: whole).text(administrator: self.administrator))
        self.mention("Details Copied")
      }
    })
    if offers(.itemLinks(item.id)) {
      rows.append(.button("Copy Link", "link") {
        Task {
          await self.perform {
            Pasteboard.copy(try await self.send(API.postSharesMedia(id: item.id)).url)
            self.mention("Link Copied")
          }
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
      mention(said)
    #else
      Task {
        await perform {
          var urls: [URL] = []
          for file in files { urls.append(try await file.fetch()) }
          NSPasteboard.general.clearContents()
          NSPasteboard.general.writeObjects(urls as [NSURL])
          mention(said)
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
        mention("Image Copied")
      }
    }
  }
}
