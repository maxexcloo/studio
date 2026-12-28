import StudioKit
import SwiftUI

/// Puts items in collections, new ones too, and takes them out again.
struct CollectionPicker: View {
  @Environment(Session.self) private var session
  let ids: [Int]

  @State private var collections: [StoreCollection]?
  /// The collections holding every one of the items.
  @State private var holding: Set<String> = []
  @State private var failure: String?
  @State private var naming = false
  @State private var name = ""

  var body: some View {
    NavigationStack {
      List {
        Button("New Collection…", systemImage: "folder.badge.plus") { naming = true }
        ForEach(collections ?? [], id: \.id) { collection in
          let on = holding.contains(collection.id)
          AsyncButton { await toggle(collection) } label: {
            LabeledContent {
              HStack {
                Text(collection.count, format: .number)
                Image(systemName: "checkmark").fontWeight(.semibold).foregroundStyle(.tint).opacity(on ? 1 : 0).accessibilityHidden(true)
              }
            } label: {
              Label(collection.name, systemImage: "folder")
            }
          }
          .foregroundStyle(.primary)
          .accessibilityAddTraits(on ? .isSelected : [])
        }
      }
      .overlay {
        if let failure {
          LoadFailure(message: failure, retry: load)
        } else if collections == nil {
          ProgressView()
        }
      }
      .drawerGround()
      .navigationTitle("Add to Collection")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        CloseButton()
      }
      .task { await load() }
      .alert("New Collection", isPresented: $naming) {
        TextField("Name", text: $name)
        Button("Cancel", role: .cancel) { name = "" }
        Button("Create") { Task { await create() } }
      }
    }
    .drawer()
    #if os(macOS)
      .frame(width: 380, height: 420)
    #endif
  }

  private func load() async {
    do {
      failure = nil
      async let held = holds()
      collections = try await session.send(API.getGalleryCollections()).sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
      holding = await held
    } catch is CancellationError {
    } catch {
      failure = error.localizedDescription
    }
  }

  /// Studio answers for a hundred items; more are only added.
  private func holds() async -> Set<String> {
    guard ids.count <= 100 else { return holding }
    return Set((try? await session.send(API.getGalleryCollectionsHolding(id: ids.map(String.init)))) ?? [])
  }

  private func toggle(_ collection: StoreCollection) async {
    if holding.contains(collection.id) {
      if await session.uncollect(ids, from: collection.id) { session.say("Removed From \(collection.name)") }
    } else if await session.collect(ids, in: collection.id) {
      holding.insert(collection.id)
      added(to: collection)
    }
    await load()
  }

  private func added(to collection: StoreCollection) {
    session.say("Added to \(collection.name)")
    session.finished(with: ids)
  }

  private func create() async {
    await session.perform {
      let collection = try await session.send(API.postGalleryCollections(body: HttpapiCollectionFormInput(name: name)))
      name = ""
      if await session.collect(ids, in: collection.id) {
        holding.insert(collection.id)
        added(to: collection)
      }
    }
    await load()
  }
}
