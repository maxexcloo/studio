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
      .safeAreaBar(edge: .top, spacing: 0) { if root, selection == nil { views } }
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
        .toolbar(removing: root ? .title : nil)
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
      if root {
        ToolbarItem(placement: titlePlacement) { kinds }
        ToolbarItem(placement: .navigation) { AccountMenu() }
      }
      ToolbarItemGroup(placement: .primaryAction) {
        Menu("Sort & Size", systemImage: "arrow.up.arrow.down") { options }
        Button("Filters", systemImage: "line.3.horizontal.decrease") { filtering = true }
          .badge(query.filters)
      }
      #if os(macOS)
        ToolbarItem(placement: .primaryAction) {
          Button("Create", systemImage: "plus") { router.sheet = .composer(.blank) }
        }
      #endif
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

  private var compact: Bool {
    #if os(iOS)
      sizeClass == .compact
    #else
      false
    #endif
  }

  private var kinds: some View {
    Picker("Kind", selection: $query.kind) {
      ForEach(GalleryQuery.Kind.allCases) { kind in
        if compact { Image(systemName: kind.symbol).accessibilityLabel(kind.title) } else { Text(kind.title) }
      }
    }
    .pickerStyle(.segmented)
    .fixedSize()
    .accessibilityIdentifier("gallery-kinds")
  }

  /// The gallery's views and the parts of Studio beside them, one tap each, with Select kept in reach.
  private var views: some View {
    HStack(spacing: 8) {
      ScrollView(.horizontal) {
        HStack(spacing: 8) {
          ForEach((GalleryScope.grouped + GalleryScope.kept + GalleryScope.brought).filter(offers), id: \.self) { scope in
            Chip(title: scope.title, count: counts.flatMap(scope.count), on: query.view == scope) { query.view = scope }
          }
          if !collections.isEmpty {
            Menu {
              Picker("Collection", selection: $query.view) {
                ForEach(collections, id: \.id) { Text($0.name).tag(GalleryScope.collection(id: $0.id, name: $0.name)) }
              }
              .pickerStyle(.inline)
            } label: {
              Label(query.view.collection == nil ? "Collections" : query.view.title, systemImage: "folder")
            }
            .buttonStyle(.bordered)
            .tint(query.view.collection == nil ? .secondary : .accentColor)
          }
          Divider().frame(height: 20)
          Button("Iterate", systemImage: "arrow.trianglehead.2.clockwise") { router.open(.iterate) }
          if session.offers(.comparisons) {
            Button("Compare", systemImage: "rectangle.split.2x1") { router.open(.comparisons) }
          }
          if session.offers(.storyboards) {
            Button("Storyboards", systemImage: "rectangle.3.group") { router.open(.storyboards) }
          }
          Button("Characters", systemImage: "person.crop.rectangle.stack") { router.open(.characters) }
        }
        .padding(.leading, 12)
      }
      .scrollIndicators(.hidden)
      Button("Select") { selection = [] }
        .disabled(list.items.isEmpty)
        .padding(.trailing, 12)
    }
    .buttonStyle(.bordered)
    .buttonBorderShape(.capsule)
    .tint(.secondary)
    .font(.subheadline)
    .padding(.vertical, 6)
    .accessibilityIdentifier("gallery-views")
  }

  private func offers(_ scope: GalleryScope) -> Bool {
    if query.kind == .audio, scope.plugin != nil { return false }
    // An empty view takes no room.
    if let counts, scope != .all, scope != query.view, scope.count(in: counts) == 0 { return false }
    return scope.plugin.map(session.has) ?? (scope != .archived || counts != nil)
  }

  @ViewBuilder private var options: some View {
    Picker("Sort", selection: sort) {
      ForEach(GalleryQuery.Sort.allCases.filter { $0 != .best || counts?.best == true }) { Text($0.title) }
    }
    .pickerStyle(.inline)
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

/// One of the gallery's views, filled in while it shows.
private struct Chip: View {
  let title: String
  let count: Int?
  let on: Bool
  let choose: () -> Void

  var body: some View {
    Button(action: choose) {
      HStack(spacing: 5) {
        Text(title)
        if let count { Text(count, format: .number.notation(.compactName)).monospacedDigit().opacity(0.6) }
      }
    }
    .tint(on ? .accentColor : .secondary)
    .accessibilityAddTraits(on ? .isSelected : [])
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
    if compares, session.has(plugin: "compare") {
      Button("Compare", systemImage: "rectangle.split.2x1") { Task { await session.compare(ids) } }
        .disabled(ids.count < 2)
    }
    Button("Add to Collection", systemImage: "folder.badge.plus") { router.sheet = .collections(ids) }
      .disabled(ids.isEmpty)
    Button("Delete", systemImage: "trash", role: .destructive) { deleting = ids }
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
