import StudioKit
import SwiftUI

/// The Library: what makes things here, the people in them, and the collections they are kept in.
struct LibraryView: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router

  @Environment(\.dynamicTypeSize) private var type
  @State private var naming = false
  @State private var editing = false
  @State private var name = ""
  @State private var renaming: StoreCollection?
  @State private var deleting: StoreCollection?

  private var library: Library { session.library }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 28) {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: type.isAccessibilitySize ? 240 : 150), spacing: 12)], spacing: 12) {
          ForEach(places, id: \.title) { place in
            Button { router.open(place.route) } label: { PlaceCard(place: place) }
              .buttonStyle(.plain)
          }
        }
        collections
        if session.administrator { administration }
      }
      .padding()
    }
    .navigationTitle("Library")
    .toolbar { ToolbarItem(placement: .navigation) { AccountMenu() } }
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

  private var administration: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text("Administration").font(.title2.bold()).accessibilityAddTraits(.isHeader)
      LazyVGrid(columns: [GridItem(.adaptive(minimum: type.isAccessibilitySize ? 240 : 150), spacing: 12)], spacing: 12) {
        ForEach([WebPage.files, .loras, .models, .templates], id: \.self) { page in
          Button { router.open(.web(page)) } label: {
            Label(page.title, systemImage: page.symbol).frame(maxWidth: .infinity, alignment: .leading)
          }
          .buttonStyle(.bordered)
          .controlSize(.large)
        }
      }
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
    return all.filter { place in
      if !library.usesLoras, place.route == .libraryList(.loras) || place.route == .libraryList(.stacks) { return false }
      return session.offers(place.route)
    }
  }

  private var collections: some View {
    VStack(alignment: .leading, spacing: 12) {
      HStack {
        Text("Collections").font(.title2.bold()).accessibilityAddTraits(.isHeader)
        Spacer()
        if !library.collections.isEmpty {
          Button(editing ? "Done" : "Edit") { withAnimation(.snappy) { editing.toggle() } }
            .buttonStyle(.bordered)
            .buttonBorderShape(.capsule)
            .accessibilityHint("Shows Rename and Delete under each collection.")
        }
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
      LazyVGrid(columns: [GridItem(.adaptive(minimum: type.isAccessibilitySize ? 240 : 150, maximum: type.isAccessibilitySize ? 400 : 240), spacing: 16, alignment: .top)], spacing: 20) {
        ForEach(library.collections, id: \.id) { collection in
          VStack(spacing: 6) {
            Button {
              router.open(.gallery(GalleryQuery(view: .collection(id: collection.id, name: collection.name))))
            } label: {
              CollectionCard(collection: collection, cover: library.covers[collection.id])
            }
            .buttonStyle(.plain)
            .contextMenu { changes(collection) }
            if editing {
              HStack { changes(collection).frame(maxWidth: .infinity, minHeight: 36) }
                .labelStyle(.titleOnly)
                .font(.subheadline)
                .buttonStyle(.borderless)
            }
          }
          .task(id: collection.count) { await library.cover(collection) }
        }
      }
      .animation(.snappy, value: library.collections.map(\.id))
    }
  }

  @ViewBuilder private func changes(_ collection: StoreCollection) -> some View {
    Button("Rename…", systemImage: "pencil") {
      name = collection.name
      renaming = collection
    }
    Button("Delete…", systemImage: "trash", role: .destructive) { deleting = collection }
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
      Text(collection.name).font(.headline).lineLimit(2)
      Text("^[\(collection.count) item](inflect: true)").font(.caption).foregroundStyle(.secondary)
    }
    .contentShape(.rect)
    .accessibilityElement(children: .combine)
  }
}
