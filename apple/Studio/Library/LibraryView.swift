import StudioKit
import SwiftUI

/// The Library: what makes things here, the people in them, and the collections they are kept in.
struct LibraryView: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router

  @State private var naming = false
  @State private var name = ""
  @State private var renaming: StoreCollection?
  @State private var deleting: StoreCollection?

  private var library: Library { session.library }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 28) {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 12)], spacing: 12) {
          ForEach(places, id: \.title) { place in
            Button { router.open(place.route) } label: { PlaceCard(place: place) }
              .buttonStyle(.plain)
          }
        }
        collections
      }
      .padding()
    }
    .navigationTitle("Library")
    .toolbar {
      if session.administrator {
        ToolbarItem {
          Menu("Manage", systemImage: "gearshape") {
            Section("Administration") {
              Button("Files", systemImage: "externaldrive") { router.open(.web(.files)) }
              Button("LoRAs", systemImage: "wand.and.sparkles") { router.open(.web(.loras)) }
              Button("Models", systemImage: "cube") { router.open(.web(.models)) }
              Button("Templates", systemImage: "doc.text") { router.open(.web(.templates)) }
            }
          }
        }
      }
    }
    .task { await library.start() }
    .refreshable { await library.load() }
    .alert("New Collection", isPresented: $naming) {
      TextField("Name", text: $name)
      Button("Cancel", role: .cancel) {}
      Button("Create") { Task { await library.addCollection(name.trimmed) } }
        .disabled(name.trimmed.isEmpty)
    }
    .alert("Rename Collection", isPresented: $renaming.presence(), presenting: renaming) { collection in
      TextField("Name", text: $name)
      Button("Cancel", role: .cancel) {}
      Button("Rename") { library.rename(collection, to: name.trimmed) }
        .disabled(name.trimmed.isEmpty)
    }
    .confirmationDialog(
      "Delete Collection", isPresented: $deleting.presence(), titleVisibility: .visible, presenting: deleting
    ) { collection in
      Button("Delete", role: .destructive) { withAnimation { library.delete(collection) } }
    } message: { collection in
      Text("\(collection.name) is deleted; its items stay in the gallery.")
    }
  }

  struct Place {
    let title: String
    let symbol: String
    let route: Route
    var count: Int?
  }

  private var places: [Place] {
    let loaded = library.loaded
    let all = [
      Place(title: "Models", symbol: LibraryList.models.symbol, route: .libraryList(.models), count: loaded ? library.models.count : nil),
      Place(title: "LoRAs", symbol: LibraryList.loras.symbol, route: .libraryList(.loras), count: loaded ? library.loras.count : nil),
      Place(title: "Stacks", symbol: LibraryList.stacks.symbol, route: .libraryList(.stacks), count: session.catalogue.preferences?.loraStacks?.count),
      Place(title: "Characters", symbol: "person.crop.rectangle.stack", route: .characters),
      Place(title: "Share Links", symbol: "link", route: .shares),
    ]
    return all.filter { session.offers($0.route) }
  }

  private var collections: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        Text("Collections").font(.title2.bold()).accessibilityAddTraits(.isHeader)
        Spacer()
        Button("New Collection", systemImage: "plus") {
          name = ""
          naming = true
        }
        .labelStyle(.iconOnly)
        .buttonStyle(.bordered)
        .buttonBorderShape(.circle)
      }
      if library.collections.isEmpty {
        if let problem = library.problem {
          LoadFailure(message: problem) { await library.load() }
        } else if library.loaded {
          ContentUnavailableView(
            "No Collections", systemImage: "folder",
            description: Text("Add items to one from their menu, here or in the gallery."))
        }
      }
      LazyVGrid(columns: [GridItem(.adaptive(minimum: 150, maximum: 240), spacing: 16, alignment: .top)], spacing: 20) {
        ForEach(library.collections, id: \.id) { collection in
          Button {
            router.open(.gallery(GalleryQuery(view: .collection(id: collection.id, name: collection.name))))
          } label: {
            CollectionCard(collection: collection, cover: library.covers[collection.id])
          }
          .buttonStyle(.plain)
          .contextMenu {
            Button("Rename…", systemImage: "pencil") {
              name = collection.name
              renaming = collection
            }
            Section {
              Button("Delete…", systemImage: "trash", role: .destructive) { deleting = collection }
            }
          }
          .task(id: collection.count) { await library.cover(collection) }
        }
      }
      .animation(.snappy, value: library.collections.map(\.id))
    }
  }
}

private struct PlaceCard: View {
  let place: LibraryView.Place

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack {
        Image(systemName: place.symbol)
          .font(.title2)
          .foregroundStyle(.tint)
          .frame(height: 28)
        Spacer()
        if let count = place.count {
          Text(count, format: .number)
            .foregroundStyle(.secondary)
            .monospacedDigit()
            .contentTransition(.numericText())
        }
      }
      Text(place.title).font(.headline)
    }
    .padding(16)
    .background(.quaternary.opacity(0.5), in: .rect(cornerRadius: 16))
    .contentShape(.rect(cornerRadius: 16))
    .accessibilityElement(children: .combine)
    .accessibilityLabel(place.title)
    .accessibilityValue(place.count.map { $0.formatted() } ?? "")
  }
}

private struct CollectionCard: View {
  let collection: StoreCollection
  let cover: StoreMedia?

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Cover(id: cover?.kind == "audio" ? nil : cover?.shown.id, hash: cover?.thumbhash, symbol: cover == nil ? "folder" : "waveform")
        .clipShape(.rect(cornerRadius: 16))
      Text(collection.name).font(.headline).lineLimit(1)
      Text("^[\(collection.count) item](inflect: true)").font(.caption).foregroundStyle(.secondary)
    }
    .contentShape(.rect)
    .accessibilityElement(children: .combine)
  }
}
