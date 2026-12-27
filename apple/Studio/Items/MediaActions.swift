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

  func delete(_ ids: [Int]) async {
    await perform {
      if ids.count == 1 {
        _ = try await send(API.deleteMedia(id: ids[0]))
      } else {
        try await bulk("delete", ids)
      }
      tell(.galleryPurged(StoreIDs(ids: ids)))
    }
  }

  func rate(_ ids: [Int], _ rating: GalleryQuery.Rating) async {
    await perform { try await bulk(rating.rawValue, ids) }
  }

  func collect(_ ids: [Int], in collection: String) async {
    await perform {
      _ = try await send(
        API.postGalleryCollectionsMedia(collection: collection, body: HttpapiCollectionMediaFormInput(ids: ids)))
    }
  }

  private func bulk(_ action: String, _ ids: [Int]) async throws {
    let results = try await send(API.postMediaBulk(body: HttpapiBulkFormInput(action: action, ids: ids)))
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

/// An item's menu, in one order on every screen: opening it, making from it, rating, organising,
/// sharing, its record, and Delete.
struct ItemMenu<Opening: View, Making: View>: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router

  let item: StoreMedia
  var delete: () -> Void
  /// The screen's own rows, such as Select and Iterate's Continue From Here.
  @ViewBuilder var opening: Opening
  @ViewBuilder var making: Making

  var body: some View {
    Section { opening }
    Section {
      if item.kind != "audio" {
        Button(item.kind == "video" ? "Extend…" : "Animate…", systemImage: "film") { create(.animate(item.id)) }
        Button("Edit…", systemImage: "paintbrush") { create(.edit(item.id)) }
      }
      if item.kind == "image", !item.prompt.isEmpty {
        Button("Continue in Iterate", systemImage: "arrow.trianglehead.2.clockwise") { router.open(.trail(Trail.fresh(from: item.id))) }
      }
      Button("Recreate…", systemImage: "arrow.clockwise") { create(.recreate(item.id)) }
      if session.canUpscale(item) { UpscaleMenu(item: item) }
      making
    }
    Section {
      Button(item.liked ? "Undo Like" : "Like", systemImage: item.liked ? "hand.thumbsup.fill" : "hand.thumbsup") {
        session.rate(item, .star)
      }
      Button(item.disliked ? "Undo Dislike" : "Dislike", systemImage: item.disliked ? "hand.thumbsdown.fill" : "hand.thumbsdown") {
        session.rate(item, .hide)
      }
    }
    Section {
      Button("Add to Collection…", systemImage: "folder.badge.plus") { router.sheet = .collections([item.id]) }
      Button("Similar", systemImage: "square.on.square.dashed") {
        var query = GalleryQuery(kind: GalleryQuery.Kind(rawValue: item.kind) ?? .image)
        query.similar = [item.id]
        router.open(.gallery(query))
      }
    }
    Section {
      ShareLink(item: MediaFile(item: item, client: session.account.client), preview: SharePreview(item.label))
      DownloadButton(item: item)
    }
    Section {
      Button("Report…", systemImage: "flag") { router.sheet = .report(item.id) }
      Button("Title & Notes…", systemImage: "pencil.line") { router.sheet = .notes(item.id) }
    }
    Section {
      Button("Delete", systemImage: "trash", role: .destructive, action: delete)
    }
  }

  private func create(_ start: ComposerStart) { router.sheet = .composer(start) }
}

extension ItemMenu where Opening == EmptyView, Making == EmptyView {
  init(item: StoreMedia, delete: @escaping () -> Void) {
    self.init(item: item, delete: delete) {} making: {}
  }
}
