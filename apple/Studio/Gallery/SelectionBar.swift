import StudioKit
import SwiftUI

/// What can be done to the items chosen, in the order every screen shows an item's actions.
struct SelectionBar: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  let list: MediaList
  @Binding var selection: Set<Int>?
  let delete: ([Int]) -> Void
  @State private var zipping = false

  private var ids: [Int] { (selection ?? []).sorted(by: >) }
  private var items: [StoreMedia] { ids.compactMap(list.item) }

  var body: some View {
    let items = items
    let ids = ids
    // What works on the items rather than their IDs waits until they are all loaded.
    let loaded = !items.isEmpty && items.count == ids.count
    let liked = loaded && items.allSatisfy(\.liked)
    let disliked = loaded && items.allSatisfy(\.disliked)
    ActionBar {
      Button("Like", systemImage: liked ? "hand.thumbsup.fill" : "hand.thumbsup") { rate(liked ? .neutral : .star) }
      Button("Dislike", systemImage: disliked ? "hand.thumbsdown.fill" : "hand.thumbsdown") { rate(disliked ? .neutral : .hide) }
      if list.query.kind != .audio {
        Button("Edit", systemImage: "paintbrush") { router.sheet = .change(ids, .edit) }.disabled(ids.isEmpty)
        Button(list.query.kind == .video ? "Extend" : "Animate", systemImage: "film") { router.sheet = .change(ids, .animate) }
          .disabled(ids.isEmpty)
      }
      Button("Recreate", systemImage: "arrow.clockwise") { router.sheet = .change(ids, .recreate) }.disabled(ids.isEmpty)
      let engines = items.first.map(session.upscalers) ?? []
      if list.query.kind != .audio, !engines.isEmpty {
        Menu("Upscale", systemImage: "arrow.up.left.and.arrow.down.right") {
          ForEach(engines, id: \.id) { engine in Button(engine.name) { upscale(ids, with: engine) } }
          let sizes = sizes(for: items, by: engines)
          if !sizes.isEmpty {
            Picker("Size", selection: Binding { UpscaleSize(session.catalogue.preferences?.upscaleSize) } set: { size in
              session.catalogue.save(StorePreferencesInput(upscaleSize: size.key))
            }) {
              ForEach(sizes, id: \.self) { Text($0.title) }
            }
            .pickerStyle(.inline)
          }
        }
        .disabled(ids.isEmpty)
      }
      if list.query.kind == .image, session.offers(.comparisons) {
        Button("Compare", systemImage: "rectangle.split.2x1") { compare(ids) }.disabled(!loaded || ids.count < 2)
      }
      if list.query.kind != .audio, session.has(plugin: "chat") {
        Button("Chat", systemImage: "bubble.left.and.bubble.right") {
          selection = nil
          router.open(.newChat(ChatStart(pictures: ids)))
        }
        .disabled(ids.isEmpty || ids.count > 100)
      }
      if list.query.kind == .image, session.catalogue.writes {
        Button("Moodboard", systemImage: "rectangle.3.group") { router.sheet = .moodboard(ids) }.disabled(!Moodboard.sizes.contains(ids.count))
      }
      if list.query.kind == .video {
        Button("Join", systemImage: "film.stack") { router.sheet = .join(ids.reversed()) }.disabled(!(2...JoinClips.most).contains(ids.count))
      }
      Button("Collect", systemImage: "folder.badge.plus") { router.sheet = .collections(ids) }.disabled(ids.isEmpty)
      if list.query.kind != .audio, session.has(plugin: "dream") {
        Button("Project", systemImage: "moon.stars") { router.sheet = .projects(ids) }.disabled(ids.isEmpty)
          .accessibilityLabel("Add to Dream Project")
      }
      if let collection = list.query.view.collection {
        Button("Remove", systemImage: "folder.badge.minus") { remove(ids, from: collection) }.disabled(ids.isEmpty)
      }
      ShareLink(items: items.map { MediaFile(item: $0, client: session.account.client) }) { SharePreview($0.name) }
        .disabled(!loaded)
      if items.isEmpty || items.contains(where: session.canSave) {
        Button("Save", systemImage: "square.and.arrow.down") { save(ids) }.disabled(ids.isEmpty)
      }
      Button("ZIP", systemImage: "doc.zipper") { zip(ids) }.disabled(ids.count < 2 || zipping)
        .accessibilityLabel("Download as ZIP").help("Download as ZIP")
      Button("Delete", systemImage: "trash", role: .destructive) { delete(ids) }.disabled(ids.isEmpty)
    }
  }

  private func rate(_ rating: GalleryQuery.Rating) {
    let ids = ids
    Task {
      // Undo needs the ratings the items had, which reading thousands for would hold up.
      let missing = ids.count { list.item($0) == nil }
      if missing <= 500, let items = try? await read(ids), items.count == ids.count {
        await session.rate(together: items, rating)
      } else {
        await session.rate(ids, rating)
      }
    }
  }

  /// The items chosen, asking Studio for those the list hasn't loaded.
  private func read(_ ids: [Int]) async throws -> [StoreMedia] {
    var found = Dictionary(uniqueKeysWithValues: ids.compactMap(list.item).map { ($0.id, $0) })
    let missing = ids.filter { found[$0] == nil }
    for start in stride(from: 0, to: missing.count, by: 100) {
      let some = missing[start..<min(start + 100, missing.count)].map(String.init)
      for item in try await session.send(API.getMedia(id: some, limit: "100")).items { found[item.id] = item }
    }
    return ids.compactMap { found[$0] }
  }

  private func zip(_ ids: [Int]) {
    zipping = true
    Task {
      await session.download(archives: await list.archives(of: ids))
      zipping = false
    }
  }

  private func save(_ ids: [Int]) {
    Task { await session.perform { session.save(try await read(ids)) } }
  }

  /// The sizes the upscaler last chosen makes of the smallest item, which has the most to grow into.
  private func sizes(for items: [StoreMedia], by engines: [QueueUpscaleEngine]) -> [UpscaleSize] {
    guard let smallest = items.min(by: { $0.width * $0.height < $1.width * $1.height }) else { return [] }
    return (engines.first { $0.id == session.catalogue.preferences?.upscaleEngine } ?? engines.first)?.sizes(for: smallest).map(\.size) ?? []
  }

  private func upscale(_ ids: [Int], with engine: QueueUpscaleEngine) {
    let size = UpscaleSize(session.catalogue.preferences?.upscaleSize)
    selection = nil
    Task {
      await session.perform {
        for item in try await read(ids) { await session.upscale(item, with: engine, to: size) }
      }
    }
  }

  private func compare(_ ids: [Int]) {
    Task {
      await session.perform {
        let made = try await session.send(API.postCompareComparisons(body: CompareRunInputInput(mediaIds: ids, prompt: "")))
        selection = nil
        router.open(.comparison(made.id))
      }
    }
  }

  private func remove(_ ids: [Int], from collection: String) {
    Task {
      let removed = await session.perform {
        for start in stride(from: 0, to: ids.count, by: 100) {
          _ = try await session.send(
            API.deleteGalleryCollectionsMedia(
              collection: collection, body: HttpapiCollectionMediaFormInput(ids: Array(ids[start..<min(start + 100, ids.count)]))))
        }
        list.remove(Set(ids))
        selection = []
      }
      guard removed else { return }
      let (session, list) = (session, list)
      session.say("Removed From Collection") {
        Task {
          await session.collect(ids, in: collection)
          await list.reload()
        }
      }
    }
  }
}
