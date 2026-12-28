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
        Button(.edit) { router.sheet = .change(ids, .edit) }.disabled(ids.isEmpty)
        Button(list.query.kind == .video ? "Extend" : "Animate", systemImage: "film") { router.sheet = .change(ids, .animate) }
          .disabled(ids.isEmpty)
      }
      Button(.recreate) { router.sheet = .change(ids, .recreate) }.disabled(ids.isEmpty)
      let engines = items.first.map(session.upscalers) ?? []
      if list.query.kind != .audio, !engines.isEmpty {
        Menu(.upscale) {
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
        Button(.compare) { compare(ids) }.disabled(!loaded || ids.count < 2)
      }
      if list.query.kind != .audio, session.has(plugin: "chat") {
        Button(.chat) {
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
      Button(.collect) { router.sheet = .collections(ids) }.disabled(ids.isEmpty)
      if list.query.kind != .audio, session.has(plugin: "dream") {
        Button(.project) { router.sheet = .projects(ids) }.disabled(ids.isEmpty)
          .accessibilityLabel("Add to Dream Project")
      }
      if let collection = list.query.view.collection {
        Button("Remove", systemImage: "folder.badge.minus") { remove(ids, from: collection) }.disabled(ids.isEmpty)
      }
      if items.isEmpty || items.contains(where: session.canSave) {
        Button(.save) { save(ids) }.disabled(ids.isEmpty)
      }
      Button("ZIP", systemImage: "doc.zipper") { zip(ids) }.disabled(ids.count < 2 || zipping)
        .accessibilityLabel("Download as ZIP").help("Download as ZIP")
    } share: {
      ShareLink(items: items.map { MediaFile(item: $0, client: session.account.client) }) { SharePreview($0.name) }.disabled(!loaded)
    } delete: {
      Button(.delete, asks: true) { delete(ids) }.disabled(ids.isEmpty)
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
      session.finished(with: ids)
    }
  }

  private func save(_ ids: [Int]) {
    Task {
      await session.perform { session.save(try await read(ids)) }
      session.finished(with: ids)
    }
  }

  /// The sizes the upscaler last chosen makes of the smallest item, which has the most to grow into.
  private func sizes(for items: [StoreMedia], by engines: [QueueUpscaleEngine]) -> [UpscaleSize] {
    guard let smallest = items.min(by: { $0.width * $0.height < $1.width * $1.height }) else { return [] }
    return (engines.first { $0.id == session.catalogue.preferences?.upscaleEngine } ?? engines.first)?.sizes(for: smallest).map(\.size) ?? []
  }

  private func upscale(_ ids: [Int], with engine: QueueUpscaleEngine) {
    let size = UpscaleSize(session.catalogue.preferences?.upscaleSize)
    Task { await session.perform { await session.upscale(try await read(ids), with: engine, to: size) } }
  }

  private func compare(_ ids: [Int]) {
    Task {
      await session.perform {
        let made = try await session.send(API.postCompareComparisons(body: CompareRunInputInput(mediaIds: ids, prompt: "")))
        session.finished(with: ids)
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
        session.finished(with: ids)
      }
      guard removed else { return }
      let (session, list) = (session, list)
      session.say("Removed From Collection", undoes: "Remove From Collection") {
        Task {
          await session.collect(ids, in: collection)
          await list.reload()
        }
      }
    }
  }
}
