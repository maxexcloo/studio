import StudioKit
import SwiftUI

/// Puts items in a collection, or in a new one.
struct CollectionPicker: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  let ids: [Int]

  @State private var collections: [StoreCollection]?
  @State private var failure: String?
  @State private var naming = false
  @State private var name = ""

  var body: some View {
    NavigationStack {
      List {
        Button("New Collection…", systemImage: "folder.badge.plus") { naming = true }
        ForEach(collections ?? [], id: \.id) { collection in
          AsyncButton {
            await session.collect(ids, in: collection.id)
            dismiss()
          } label: {
            LabeledContent {
              Text(collection.count, format: .number)
            } label: {
              Label(collection.name, systemImage: "folder")
            }
          }
          .foregroundStyle(.primary)
        }
      }
      .overlay {
        if let failure {
          LoadFailure(message: failure, retry: load)
        } else if collections == nil {
          ProgressView()
        }
      }
      .navigationTitle("Add to Collection")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() } }
      }
      .task { await load() }
      .alert("New Collection", isPresented: $naming) {
        TextField("Name", text: $name)
        Button("Cancel", role: .cancel) {}
        Button("Create") { Task { await create() } }
      }
    }
    .presentationDetents([.medium, .large])
    #if os(macOS)
      .frame(width: 380, height: 420)
    #endif
  }

  private func load() async {
    do {
      failure = nil
      collections = try await session.send(API.getGalleryCollections()).sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    } catch is CancellationError {
    } catch {
      failure = error.localizedDescription
    }
  }

  private func create() async {
    let made = await session.perform {
      let collection = try await session.send(API.postGalleryCollections(body: HttpapiCollectionFormInput(name: name)))
      await session.collect(ids, in: collection.id)
    }
    if made { dismiss() }
  }
}
