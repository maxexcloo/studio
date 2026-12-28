import StudioKit
import SwiftUI

/// Select as an icon on iPhone, where the views need the room.
private struct SelectStyle: LabelStyle {
  let icon: Bool

  func makeBody(configuration: Configuration) -> some View {
    if icon { configuration.icon.accessibilityLabel(Text("Select")) } else { configuration.title }
  }
}

/// A gallery of images, videos or audio, with its views, search, sort and filters.
struct GalleryView: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.horizontalSizeClass) private var sizeClass

  @State private var query: GalleryQuery
  @State private var search = ""
  /// Counts again soon. Nothing drawn reads it, so an item coming draws none of the screen again for it.
  @State private var counting: Task<Void, Never>?
  @State private var counts: StoreGalleryCounts?
  @State private var collections: [StoreCollection] = []
  @State private var saves: [SavedView] = []
  @State private var saved: SavedView?
  @State private var naming: Naming?
  @State private var name = ""
  @State private var discarding: Discarding?
  @State private var filtering = false
  @State private var dating = false
  @State private var selection: Set<Int>?
  @State private var deleting: [Int]?
  @State private var opened = OpenedGallery()

  /// When the app was left, and what finished before it returned, newest first.
  @State private var left: Date?
  @State private var arrived: [Int] = []
  @Environment(\.scenePhase) private var phase

  /// Whether it is the Gallery itself, rather than a list opened from elsewhere.
  private let root: Bool
  /// The chat it was opened on, which it can narrow to one run of.
  private let chat: GalleryScope?

  init(query: GalleryQuery) {
    _query = State(initialValue: query)
    root = query == GalleryQuery()
    chat = query.view.origin == "chat" ? query.view : nil
  }

  private var list: MediaList { session.list(query) }

  private func grid(_ list: MediaList) -> some View {
    MediaGrid(list: list, selection: $selection, delete: { deleting = $0 })
      .safeAreaBar(edge: .top, spacing: 0) {
        if selection == nil {
          VStack(spacing: 0) {
            if root { views } else if !query.similar.isEmpty { closeness }
            if root, !query.search.trimmed.isEmpty { SearchElsewhere(search: query.search.trimmed) }
            if let chat { ChatRuns(query: $query, chat: chat) }
            if query.filters > 0 { FilterChips(query: $query) }
          }
        }
      }
      .dropDestination(for: Incoming.self) { incoming, _ in session.bring(incoming) }
      .onChange(of: session.brought) {
        guard root, router === session.router, let item = session.brought else { return }
        query = GalleryQuery(kind: GalleryQuery.Kind(rawValue: item.kind) ?? query.kind, view: .uploads)
        search = ""
      }
      .safeAreaBar(edge: .bottom) {
        if selection != nil {
          SelectionBar(list: list, selection: $selection) { deleting = $0 }
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
        }
      }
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
      .findable()
      #if os(iOS)
        .searchToolbarBehavior(.minimize)
      #endif
  }

  var body: some View {
    let list = list
    grid(list)
      .task(id: search) {
        // The list follows a moment after typing stops.
        guard search != query.search, (try? await Task.sleep(for: .milliseconds(250))) != nil else { return }
        query.search = search
      }
      .task(id: query) { await list.load() }
      .task(id: query.kind) { await count() }
      .onChange(of: phase) {
        if phase == .background { left = .now } else if phase == .active, let since = left {
          left = nil
          Task { await welcome(since: since) }
        }
      }
      .onChange(of: query) { arrived = [] }
      .onStudioEvent { event in
        switch event {
        case .mediaCreated, .mediaDeleted, .mediaMarked, .reset: countSoon()
        default: break
        }
      }
      .alert(naming?.title ?? "", isPresented: $naming.presence(), presenting: naming) { what in
        TextField("Name", text: $name)
        Button("Cancel", role: .cancel) {}
        Button(what.title == "Save View" ? "Save" : "Rename") { finish(what) }
      }
      .alert(discarding?.title ?? "", isPresented: $discarding.presence(), presenting: discarding) { what in
        Button("Cancel", role: .cancel) {}
        Button("Delete", role: .destructive) { discard(what) }
      } message: { Text($0.says) }
      .focusedSceneValue(\.gallery, opened)
      .onChange(of: query, initial: true) { opened.dated = query.byDay }
      .onAppear {
        opened.filter = { filtering = true }
        opened.date = { dating = true }
        opened.select = { selection = selection == nil ? [] : nil }
        opened.refresh = { Task { await self.list.reload() } }
      }
      .refreshable { await list.reload() }
      .choices(isPresented: $filtering) { FilterView(query: $query).environment(session) }
      .choices(isPresented: $dating) { DatePlaces(query: $query).environment(session) }
      .onChange(of: query.byDay) { if !query.byDay { query.day = nil } }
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

  /// Finds what finished while the app was away, told only over the plain gallery it lands in.
  private func welcome(since: Date) async {
    arrived = []
    let plain = GalleryQuery(kind: query.kind)
    guard root, query == plain, router.place == .gallery, router[.gallery].isEmpty else { return }
    let page = try? await session.send(
      API.getMedia(from: String(Int(since.timeIntervalSince1970 * 1000)), kind: plain.kind.rawValue, limit: "100"))
    guard query == plain else { return }
    withAnimation { arrived = (page?.items ?? []).filter { $0.origin != "dream" }.map(\.id) }
  }

  private var arrivedTitle: String {
    let noun = query.kind == .audio ? "New Audio Clip" : query.kind == .video ? "New Video" : "New Image"
    return "\(arrived.count) \(noun)\(arrived.count == 1 ? "" : "s")"
  }

  private var title: String {
    if !query.similar.isEmpty { return "Similar" }
    return query.view == .all ? query.kind.title : query.view.title
  }

  @ViewBuilder private func placeholder(_ list: MediaList) -> some View {
    if list.isEmpty {
      switch list.state {
      case .loading: ProgressView()
      case .failed(let message): LoadFailure(message: message) { await list.reload() }
      case .ready where list.pending:
        ContentUnavailableView("Not Ready Yet", systemImage: "hourglass", description: Text("Studio is still looking at this item."))
          .task {
            while !Task.isCancelled, list.pending {
              guard (try? await Task.sleep(for: .seconds(5))) != nil else { return }
              await list.reload()
            }
          }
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
            Label(gap ?? query.view.nothing(of: query.kind), systemImage: gap == nil ? query.kind.symbol : "exclamationmark.triangle")
          } actions: {
            if gap != nil {
              if session.administrator { Button("Connect Radiance") { router.open(.web(.setup)) } }
            } else if query.view == .all { Button("Create…") { router.sheet = .composer(.blank) } }
          }
        }
      }
    }
  }

  /// Why nothing can be made, where that is what leaves the gallery empty. What serves the models is an administrator's to know.
  private var gap: String? {
    guard query.view == .all else { return nil }
    let catalogue = session.catalogue
    let unanswered = catalogue.problem != nil
    guard unanswered || (catalogue.loaded && catalogue.models.isEmpty) else { return nil }
    if !session.administrator { return "Nothing Can Be Made Right Now" }
    return unanswered ? "Radiance Isn't Answering" : "Radiance Has No Models"
  }

  // MARK: Toolbar

  @ToolbarContentBuilder private func toolbar(_ list: MediaList) -> some ToolbarContent {
    if let selection {
      ToolbarItem(placement: .cancellationAction) { Button("Done") { self.selection = nil } }
      ToolbarItem(placement: .principal) {
        Text(selection.isEmpty ? "Select Items" : "\(selection.count) Selected").font(.headline).monospacedDigit()
      }
      ToolbarItem(placement: .primaryAction) {
        let all = !list.isEmpty && selection.count >= list.items.count
        Button(all ? "Select None" : "Select All") {
          if all {
            self.selection = []
          } else {
            Task { self.selection = await list.everything() }
          }
        }
      }
    } else {
      if root {
        ToolbarItem(placement: titlePlacement) { kinds }
        ToolbarItem(placement: .navigation) { AccountMenu() }
      }
      if !root, query.view.run != nil || query.view.ref != nil {
        ToolbarItem(placement: .primaryAction) {
          Button("Review", systemImage: "rectangle.stack") { router.open(.review(query)) }.help("Review These One at a Time")
        }
      }
      if !root {
        ToolbarItem(placement: .primaryAction) { Button("Select") { selection = [] }.disabled(list.isEmpty) }
      }
      if !full { ToolbarItemGroup(placement: .primaryAction) { arranging } }
      #if os(macOS)
        ToolbarItemGroup(placement: .primaryAction) {
          ActivityButton()
          Button("Create", systemImage: "plus") { router.sheet = .composer(.blank) }
        }
      #endif
    }
  }

  /// Whether the bar is full, with iPad's tabs or iPhone's kinds and Activity, so sorting and filters go beside Select.
  private var full: Bool {
    #if os(iOS)
      root
    #else
      false
    #endif
  }

  @ViewBuilder private var arranging: some View {
    Menu("Sort & Size", systemImage: "arrow.up.arrow.down") { options }
    Button("Filters", systemImage: query.filters > 0 ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease") { filtering = true }
      .badge(query.filters)
  }

  /// Under iPad's tabs a title would take a row of its own.
  private var titlePlacement: ToolbarItemPlacement {
    #if os(iOS)
      sizeClass == .compact ? .principal : .topBarLeading
    #else
      .principal
    #endif
  }

  private var kinds: some View {
    Picker("Kind", selection: $query.kind) {
      ForEach(GalleryQuery.Kind.allCases) { kind in
        // Names leave no room for the rest beside iPad's tabs.
        #if os(iOS)
          Image(systemName: kind.symbol).accessibilityLabel(kind.title)
        #else
          Text(kind.title)
        #endif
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
          if !arrived.isEmpty {
            Button(arrivedTitle, systemImage: "sparkles") {
              var new = GalleryQuery(kind: query.kind)
              new.ids = arrived
              arrived = []
              router.open(.gallery(new))
            }
          }
          if let day = query.day {
            Button { query.day = nil } label: {
              HStack(spacing: 5) {
                Text(day, format: .dateTime.day().month().year())
                Image(systemName: "xmark").imageScale(.small)
              }
            }
            .accessibilityLabel("Leave \(day.formatted(date: .long, time: .omitted))")
          }
          ForEach((GalleryScope.grouped + GalleryScope.kept + GalleryScope.brought).filter(offers), id: \.self) { scope in
            Chip(title: scope.title, count: query.narrowed ? nil : counts.flatMap(scope.count), on: query.view == scope && openView == nil) { query.view = scope }
          }
          if let count = counts?.review, count > 0 {
            Button { router.open(.review(GalleryQuery(kind: query.kind))) } label: {
              HStack(spacing: 5) {
                Label("Review", systemImage: "rectangle.stack")
                Text(count, format: .number.notation(.compactName)).monospacedDigit().foregroundStyle(.secondary)
              }
            }
          }
          if !collections.isEmpty {
            Menu {
              Picker("Collection", selection: $query.view) {
                ForEach(collections, id: \.id) { Text($0.name).tag(GalleryScope.collection(id: $0.id, name: $0.name)) }
              }
              .pickerStyle(.inline)
              if let open = collections.first(where: { $0.id == query.view.collection }) {
                Button("Rename “\(open.name)”…", systemImage: "pencil") { ask(.collection(open), suggesting: open.name) }
                Button("Delete “\(open.name)”…", systemImage: "trash", role: .destructive) { discarding = .collection(open) }
              }
            } label: {
              Label(query.view.collection == nil ? "Collections" : query.view.title, systemImage: "folder")
            }
            .chip(on: query.view.collection != nil)
          }
          savedViews
          Divider().frame(height: 20)
          ImportMenu()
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
      if full {
        HStack(spacing: 4) { arranging }
          .labelStyle(.iconOnly)
          .buttonStyle(.borderless)
          .padding(.leading, 12)
      }
      // An action rather than a view, so it reads as text beside the filled views.
      Button { selection = [] } label: {
        Label("Select", systemImage: "checkmark.circle").labelStyle(SelectStyle(icon: sizeClass == .compact)).frame(minHeight: 44).contentShape(.rect)
      }
        .buttonStyle(.borderless)
        .fontWeight(.medium)
        .disabled(list.isEmpty)
        .padding(.horizontal, 12)
    }
    .chip()
    .font(.subheadline)
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    .accessibilityIdentifier("gallery-views")
  }

  // MARK: Saved views

  /// The saved view showing as it was saved.
  private var openView: SavedView? { saved.flatMap { $0.shows(query) ? $0 : nil } }

  private var savable: Bool {
    query.narrowed || query.sort != .newest || [.imported, .uploads, .liked, .disliked].contains(query.view)
  }

  @ViewBuilder private var savedViews: some View {
    let mine = saves.filter { $0.query.kind == query.kind }
    let open = openView
    if savable || !mine.isEmpty {
      Menu {
        ForEach(mine) { view in
          Toggle(isOn: Binding { open?.id == view.id } set: { _ in show(view) }) {
            Text(view.name)
            Text(view.count, format: .number)
          }
        }
        Section {
          if open == nil, savable {
            Button("Save View…", systemImage: "bookmark") { ask(.newView, suggesting: suggestedName) }
            if let saved { Button("Update “\(saved.name)”", systemImage: "square.and.arrow.down") { keep(saved, as: saved.name) } }
          }
          if let open {
            Button("Rename “\(open.name)”…", systemImage: "pencil") { ask(.view(open), suggesting: open.name) }
            Button("Delete “\(open.name)”…", systemImage: "trash", role: .destructive) { discarding = .view(open) }
          }
        }
      } label: {
        Label(open?.name ?? "Saved Views", systemImage: open == nil ? "bookmark" : "bookmark.fill")
      }
      .chip(on: open != nil)
      .accessibilityIdentifier("saved-views")
    }
  }

  private var suggestedName: String {
    let parts = [query.view == .all ? "" : query.view.title, query.rating?.title ?? "", query.length?.title ?? "", query.search]
    let name = parts.filter { !$0.isEmpty }.joined(separator: " · ")
    return name.isEmpty ? query.kind.title : name
  }

  private func show(_ view: SavedView) {
    var next = view.query
    next.seed = Int.random(in: 1..<1_000_000)
    query = next
    search = next.search
    saved = view
  }

  private func ask(_ what: Naming, suggesting: String) {
    name = suggesting
    naming = what
  }

  private func finish(_ what: Naming) {
    let name = name.trimmingCharacters(in: .whitespaces)
    guard !name.isEmpty else { return }
    switch what {
    case .newView: keep(nil, as: name)
    case .view(let view):
      change { _ = try await session.send(API.putGalleryViews(view: view.id, body: HttpapiViewFormInput(filters: view.query.stored, name: name))) }
    case .collection(let one):
      change {
        _ = try await session.send(API.putGalleryCollections(collection: one.id, body: HttpapiCollectionFormInput(name: name)))
        query.view = .collection(id: one.id, name: name)
      }
    }
  }

  private func keep(_ view: SavedView?, as name: String) {
    let body = HttpapiViewFormInput(filters: query.stored, name: name)
    change {
      let made = try await session.send(view.map { API.putGalleryViews(view: $0.id, body: body) } ?? API.postGalleryViews(body: body))
      if let kept = SavedView(made) { show(kept) }
    }
  }

  private func discard(_ what: Discarding) {
    change {
      switch what {
      case .view(let view):
        _ = try await session.send(API.deleteGalleryViews(view: view.id))
        saved = nil
      case .collection(let one):
        _ = try await session.send(API.deleteGalleryCollections(collection: one.id))
        query.view = .all
      }
    }
  }

  private func change(_ work: @escaping () async throws -> Void) {
    Task {
      await session.perform(work)
      await count()
    }
  }

  private enum Naming {
    case newView
    case view(SavedView)
    case collection(StoreCollection)

    var title: String {
      switch self {
      case .newView: "Save View"
      case .view: "Rename View"
      case .collection: "Rename Collection"
      }
    }
  }

  private enum Discarding {
    case view(SavedView)
    case collection(StoreCollection)

    var title: String { if case .view = self { "Delete View" } else { "Delete Collection" } }

    var says: String {
      switch self {
      case .view(let view): "\(view.name) is deleted; the gallery keeps its current filters."
      case .collection(let one): "\(one.name) is deleted; its items stay in the gallery."
      }
    }
  }

  private var closeness: some View {
    Picker("How Alike", selection: $query.closeness) {
      ForEach(GalleryQuery.Closeness.allCases) { Text($0.title) }
    }
    .pickerStyle(.segmented)
    .frame(maxWidth: 360)
    .padding(.horizontal, 16)
    .padding(.vertical, 6)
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
    if query.byDay { Button("Go to Date…", systemImage: "calendar") { dating = true } }
    GridOptions(query: $query)
  }

  /// Shuffling again deals a new order.
  private var sort: Binding<GalleryQuery.Sort> {
    Binding { query.sort } set: {
      query.seed = Int.random(in: 1..<1_000_000)
      query.sort = $0
    }
  }

  /// A run's items land together, so they are counted once they have.
  private func countSoon() {
    counting?.cancel()
    counting = Task {
      guard (try? await Task.sleep(for: .seconds(1))) != nil else { return }
      await count()
    }
  }

  private func count() async {
    async let counts = session.send(API.getGalleryCounts(kind: query.kind.rawValue))
    async let collections = session.send(API.getGalleryCollections())
    async let saves = session.send(API.getGalleryViews())
    if let counts = try? await counts { self.counts = counts }
    if let collections = try? await collections { self.collections = collections }
    if root, let saves = try? await saves { self.saves = saves.compactMap(SavedView.init) }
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
        if let count { Text(count, format: .number.notation(.compactName)).monospacedDigit().foregroundStyle(on ? .primary : .secondary) }
      }
    }
    .chip(on: on)
    .accessibilityAddTraits(on ? .isSelected : [])
  }
}

extension Binding {
  /// Whether an optional holds something, for what presents it; dismissing empties it.
  func presence<Wrapped>() -> Binding<Bool> where Value == Wrapped? {
    Binding<Bool>(get: { wrappedValue != nil }, set: { if !$0 { wrappedValue = nil } })
  }
}
