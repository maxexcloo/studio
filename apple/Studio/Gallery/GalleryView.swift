import StudioKit
import SwiftUI

/// A gallery of images, videos or audio, with its views, search, sort and filters.
struct GalleryView: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.horizontalSizeClass) private var sizeClass

  @State private var query: GalleryQuery
  @State private var search = ""
  @State private var counts: StoreGalleryCounts?
  @State private var collections: [StoreCollection] = []
  @State private var filtering = false
  @State private var selection: Set<Int>?
  @State private var deleting: [Int]?

  /// Whether it is the Gallery itself, rather than a list opened from elsewhere.
  private let root: Bool

  init(query: GalleryQuery) {
    _query = State(initialValue: query)
    root = query == GalleryQuery()
  }

  private var list: MediaList { session.list(query) }

  var body: some View {
    let list = list
    MediaGrid(list: list, selection: $selection, delete: { deleting = [$0] })
      .overlay { placeholder(list) }
      .navigationTitle(title)
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        .toolbarVisibility(selection == nil ? .automatic : .hidden, for: .tabBar)
        .onChange(of: selection == nil) { router.immersed = selection != nil }
        .onDisappear { if selection != nil { router.immersed = false } }
      #endif
      .toolbar { toolbar(list) }
      #if os(macOS)
        .toolbar(removing: query.similar.isEmpty && query.ids.isEmpty ? .title : nil)
      #endif
      .searchable(text: $search, prompt: "Search \(query.kind.title)")
      #if os(iOS)
        .searchToolbarBehavior(.minimize)
      #endif
      .task(id: search) {
        // The list follows a moment after typing stops.
        guard search != query.search, (try? await Task.sleep(for: .milliseconds(250))) != nil else { return }
        query.search = search
      }
      .task(id: query) { await list.load() }
      .task(id: query.kind) { await count() }
      .refreshable { await list.reload() }
      .sheet(isPresented: $filtering) { FilterView(query: $query) }
      .confirmationDialog(
        deleting?.count == 1 ? "Delete Item" : "Delete \(deleting?.count ?? 0) Items", isPresented: $deleting.presence(),
        titleVisibility: .visible, presenting: deleting
      ) { ids in
        Button("Delete", role: .destructive) {
          selection = nil
          Task { await session.delete(ids) }
        }
      } message: { _ in
        Text("This can't be undone.")
      }
  }

  private var title: String {
    if !query.similar.isEmpty { return "Similar" }
    return query.view == .all ? query.kind.title : query.view.title
  }

  @ViewBuilder private func placeholder(_ list: MediaList) -> some View {
    if list.items.isEmpty {
      switch list.state {
      case .loading: ProgressView()
      case .failed(let message): LoadFailure(message: message) { await list.reload() }
      case .ready:
        if query.narrowed {
          ContentUnavailableView {
            Label("Nothing Found", systemImage: "magnifyingglass")
          } actions: {
            Button("Clear Search & Filters") {
              search = ""
              query = query.cleared()
              query.search = ""
            }
          }
        } else {
          ContentUnavailableView {
            Label("Nothing Here Yet", systemImage: query.kind.symbol)
          } actions: {
            if query.view == .all { Button("Create…") { router.sheet = .composer(.blank) } }
          }
        }
      }
    }
  }

  // MARK: Toolbar

  @ToolbarContentBuilder private func toolbar(_ list: MediaList) -> some ToolbarContent {
    if let selection {
      ToolbarItem(placement: .cancellationAction) { Button("Done") { self.selection = nil } }
      ToolbarItem(placement: .principal) {
        Text(selection.isEmpty ? "Select Items" : "\(selection.count) Selected").font(.headline).monospacedDigit()
      }
      ToolbarItemGroup(placement: actions) { SelectionActions(ids: selection.sorted(by: >), compares: query.kind == .image, deleting: $deleting) }
    } else {
      if query.similar.isEmpty, query.ids.isEmpty {
        ToolbarItem(placement: titlePlacement) { places }
      }
      ToolbarItemGroup(placement: .primaryAction) {
        Button("Filters", systemImage: "line.3.horizontal.decrease") { filtering = true }
          .badge(query.filters)
        Menu("View", systemImage: "ellipsis") { options(list) }
      }
      #if os(macOS)
        ToolbarItem(placement: .primaryAction) {
          Button("Create", systemImage: "plus") { router.sheet = .composer(.blank) }
        }
      #endif
      if root {
        ToolbarItem(placement: .navigation) { AccountMenu() }
      }
    }
  }

  /// Under iPad's tabs a title would take a row of its own.
  private var titlePlacement: ToolbarItemPlacement {
    #if os(iOS)
      sizeClass == .compact ? .principal : .topBarLeading
    #else
      .principal
    #endif
  }

  private var actions: ToolbarItemPlacement {
    #if os(iOS)
      .bottomBar
    #else
      .primaryAction
    #endif
  }

  /// The gallery's kinds and views, under its title.
  private var places: some View {
    Menu {
      Picker("Kind", selection: $query.kind) {
        ForEach(GalleryQuery.Kind.allCases) { Label($0.title, systemImage: $0.symbol) }
      }
      .pickerStyle(.inline)
      .labelsHidden()
      ForEach([GalleryScope.grouped, GalleryScope.kept, GalleryScope.brought], id: \.self) { group in
        Section { scopes(group.filter(offers)) }
      }
      if !collections.isEmpty {
        Menu("Collections", systemImage: "folder") {
          scopes(collections.map { .collection(id: $0.id, name: $0.name) })
        }
      }
      if root {
        Section {
          Button("Iterate", systemImage: "arrow.trianglehead.2.clockwise") { router.open(.iterate) }
          if session.offers(.comparisons) {
            Button("Comparisons", systemImage: "rectangle.split.2x1") { router.open(.comparisons) }
          }
          if session.offers(.storyboards) {
            Button("Storyboards", systemImage: "rectangle.3.group") { router.open(.storyboards) }
          }
          Button("Characters", systemImage: "person.crop.rectangle.stack") { router.open(.characters) }
        }
      }
    } label: {
      HStack(spacing: 4) {
        Text(title).font(.headline)
        #if os(iOS)
          Image(systemName: "chevron.down").font(.caption2.bold()).foregroundStyle(.secondary)
        #endif
      }
      .foregroundStyle(.primary)
    }
    .accessibilityIdentifier("gallery-places")
  }

  private func scopes(_ scopes: [GalleryScope]) -> some View {
    ForEach(scopes, id: \.self) { scope in
      Toggle(isOn: Binding { query.view == scope } set: { _ in query.view = scope }) {
        Text(scope.title)
        if let counts, let count = scope.count(in: counts) { Text(count, format: .number) }
      }
    }
  }

  private func offers(_ scope: GalleryScope) -> Bool {
    if query.kind == .audio, scope.plugin != nil { return false }
    if scope == .archived { return query.view == scope || (counts?.archived ?? 0) > 0 }
    return scope.plugin.map(session.has) ?? true
  }

  @ViewBuilder private func options(_ list: MediaList) -> some View {
    Button("Select", systemImage: "checkmark.circle") { selection = [] }
      .disabled(list.items.isEmpty)
    Picker("Sort", systemImage: "arrow.up.arrow.down", selection: sort) {
      ForEach(GalleryQuery.Sort.allCases.filter { $0 != .best || counts?.best == true }) { Text($0.title) }
    }
    .pickerStyle(.menu)
    GridOptions()
  }

  /// Shuffling again deals a new order.
  private var sort: Binding<GalleryQuery.Sort> {
    Binding { query.sort } set: {
      query.seed = Int.random(in: 1..<1_000_000)
      query.sort = $0
    }
  }

  private func count() async {
    async let counts = session.send(API.getGalleryCounts(kind: query.kind.rawValue))
    async let collections = session.send(API.getGalleryCollections())
    self.counts = try? await counts
    self.collections = (try? await collections) ?? []
  }
}

/// What a selection can have done to it.
private struct SelectionActions: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  let ids: [Int]
  let compares: Bool
  @Binding var deleting: [Int]?

  var body: some View {
    Button("Like", systemImage: "hand.thumbsup") { Task { await session.rate(ids, .star) } }
      .disabled(ids.isEmpty)
    Button("Dislike", systemImage: "hand.thumbsdown") { Task { await session.rate(ids, .hide) } }
      .disabled(ids.isEmpty)
    Menu("More", systemImage: "ellipsis") {
      if compares, session.has(plugin: "compare"), ids.count > 1 {
        Button("Compare", systemImage: "rectangle.split.2x1") { Task { await session.compare(ids) } }
      }
      Button("Add to Collection…", systemImage: "folder.badge.plus") { router.sheet = .collections(ids) }
      Button("Delete", systemImage: "trash", role: .destructive) { deleting = ids }
    }
    .disabled(ids.isEmpty)
  }
}

/// The account's own menu: its work, its settings, and Administration.
private struct AccountMenu: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router

  var body: some View {
    Menu("Account", systemImage: session.offline ? "icloud.slash" : "person.crop.circle") {
      if session.offline {
        Section("Offline. Showing what this device last saw.") {}
      }
      Button("Activity", systemImage: "list.bullet.rectangle") { router.sheet = .activity }
      Button("Settings", systemImage: "gear") { router.open(.settings) }
      if session.administrator {
        Button("Administration", systemImage: "wrench.and.screwdriver") { router.open(.web(.administration)) }
      }
    }
  }
}

extension Binding {
  /// Whether an optional holds something, for what presents it; dismissing empties it.
  func presence<Wrapped>() -> Binding<Bool> where Value == Wrapped? {
    Binding<Bool>(get: { wrappedValue != nil }, set: { if !$0 { wrappedValue = nil } })
  }
}
