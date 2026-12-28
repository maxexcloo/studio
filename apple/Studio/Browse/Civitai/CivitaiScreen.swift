import StudioKit
import SwiftUI

/// Civitai's models, images and videos, with its searches, sorts and filters, and what the account keeps of it.
struct CivitaiScreen: View {
  @Environment(Session.self) private var session
  @Environment(\.toolsInHeader) private var toolsInHeader
  @Environment(\.dynamicTypeSize) private var type
  private let root: Bool

  @State private var query: CivitaiQuery
  @State private var search: String
  @State private var searching = false
  /// What the field last held that was acted on, so coming back to the screen changes nothing.
  @State private var acted: String
  @State private var filtering = false
  @State private var maker: CivitaiCreatorInfo?
  @State private var selection: Set<Find.ID>?

  private static let kept = "browse.civitai"

  init(root: Bool) {
    let last = root ? UserDefaults.standard.data(forKey: Self.kept).flatMap { try? JSONDecoder().decode(CivitaiQuery.self, from: $0) } : nil
    self.init(query: last ?? CivitaiQuery(), root: root)
  }

  init(query: CivitaiQuery, root: Bool = false) {
    self.root = root
    _query = State(initialValue: query)
    _search = State(initialValue: query.search)
    _acted = State(initialValue: query.search)
  }

  private var browse: BrowseStore { session.browse }
  /// Whether Select fits in view beside the other tools.
  private var roomy: Bool {
    #if os(iOS)
      toolsInHeader
    #else
      true
    #endif
  }
  private var civitai: CivitaiStore { browse.civitai }
  private var list: FindList { browse.list(.civitai(query)) }

  var body: some View {
    let list = list
    FindGrid(list: list, selection: $selection) {
      header
    } footer: {
      FindFooter(list: list)
    }
    .overlay { placeholder(list) }
    .selects($selection, in: list)
    .navigationTitle(title)
    .inlineTitle()
    .toolbar(removing: namesItself ? .title : nil)
    .toolbar { toolbar(list) }
    .searchable(text: $search, isPresented: $searching, prompt: query.media || !query.listed ? "Search \(query.tab.title)" : "Search Models or Paste a Link")
    .findable()
    #if os(iOS)
      .searchToolbarBehavior(.minimize)
    #endif
    .onSubmit(of: .search) { submit() }
    .task(id: search) {
      guard search != acted else { return }
      acted = search
      let wanted = search.trimmingCharacters(in: .whitespacesAndNewlines)
      guard wanted != query.search, !wanted.hasPrefix("http") else { return }
      // Civitai's own search waits for typing to rest; what Studio has read is searched at once.
      let wait = wanted.isEmpty ? 0 : query.tab == .models && query.listed ? 600 : 200
      guard (try? await Task.sleep(for: .milliseconds(wait))) != nil else { return }
      query.search = wanted
    }
    .task(id: query) { await list.load() }
    .task { browse.start(.civitai) }
    .task(id: query.creator) {
      guard maker?.username.caseInsensitiveCompare(query.creator) != .orderedSame else { return }
      maker = nil
      if !query.creator.isEmpty { maker = try? await session.send(API.getCivitaiCreators(username: query.creator)) }
    }
    .refreshable { await list.reload() }
    .onChange(of: query) {
      if root { UserDefaults.standard.set(try? JSONEncoder().encode(query), forKey: Self.kept) }
    }
    .choices(isPresented: $filtering) { CivitaiFilters(query: $query).environment(session) }
  }

  private var title: String {
    if case .liked(let id?) = query.source { return civitai.collections.first { $0.id == id }?.name ?? "Liked" }
    return query.title
  }

  /// Opens what a pasted link names, or searches for the rest.
  private func submit() {
    guard let link = CivitaiLink(search) else {
      query.search = search.trimmingCharacters(in: .whitespacesAndNewlines)
      return closeSearch()
    }
    search = ""
    closeSearch()
    session.open(link, from: query)
  }

  /// Closes the field on iPhone and iPad, where it covers the listing's tools or takes the next tap; what it searched for shows above the tiles.
  private func closeSearch() {
    #if os(iOS)
      (acted, search) = ("", "")
      searching = false
    #endif
  }

  // MARK: Header

  private var header: some View {
    VStack(alignment: .leading, spacing: 8) {
      if placesAbove { goPlaces.padding(.horizontal, 12) }
      if !isIDs {
        if let maker {
          HStack(spacing: 10) {
            if let image = maker.image, !image.isEmpty {
              RemoteImage(address: image, size: CGSize(width: 32, height: 32)).clipShape(.circle).accessibilityHidden(true)
            }
            Text("\(maker.modelCount.formatted()) \(maker.modelCount == 1 ? "model" : "models")").font(.caption).foregroundStyle(.secondary).monospacedDigit()
          }
          .padding(.horizontal, 16)
        }
        ListingHeader(root: root) {
          Picker("Kind", selection: tab) { ForEach(CivitaiQuery.Tab.allCases) { Text($0.title) } }
        } tools: {
          tools
        }
      }
      if hasOwn { PlaceActions { own } }
      let chips = chips
      if !chips.isEmpty {
        ScrollView(.horizontal) {
          HStack(spacing: 6) { ForEach(chips, id: \.label) { FilterChip(label: $0.label, remove: $0.off) } }
            .padding(.horizontal, 12)
        }
        .scrollIndicators(.hidden)
      }
    }
    .frame(maxWidth: .infinity)
    .padding(.vertical, 8)
  }

  private var isIDs: Bool { if case .ids = query.source { true } else { false } }

  private var tab: Binding<CivitaiQuery.Tab> {
    Binding { query.tab } set: { tab in
      var next = query
      next.tab = tab
      // Each kind has its own sorts, and a model's or post's listing is of images and videos.
      if !tab.sorts.contains(next.order.sort) { next.order = tab.usual }
      if tab == .models { (next.model, next.version, next.post) = (nil, nil, nil) }
      query = next
    }
  }

  private var chips: [(label: String, off: () -> Void)] {
    var chips: [(String, () -> Void)] = []
    if !query.search.isEmpty { chips.append(("Search: \(query.search)", { search = ""; query.search = "" })) }
    guard query.listed else { return chips }
    if query.media, query.prompted { chips.append(("Has Prompt", { query.prompted = false })) }
    if query.hidesOwned { chips.append(("Hide Imported", { query.hidesOwned = false })) }
    if query.installed, !query.media { chips.append(("Installed", { query.installed = false })) }
    if !query.scoped { chips += query.bases.map { base in (base, { query.bases.removeAll { $0 == base } }) } }
    if !query.creator.isEmpty { chips.append(("By \(query.creator)", { query.creator = "" })) }
    chips += query.ratings.map { rating in (CivitaiTerms.ratings[rating] ?? "", { query.ratings.removeAll { $0 == rating } }) }
    if query.tab == .videos { chips += query.lengths.map { length in (length.title, { query.lengths.removeAll { $0 == length } }) } }
    if query.media {
      if let tag = query.mediaTag { chips.append((tag.name, { query.mediaTag = nil })) }
      if let model = query.model { chips.append((model.name, { query.model = nil })) }
      if let version = query.version { chips.append((version.name, { query.version = nil })) }
      if let post = query.post { chips.append((post.name, { query.post = nil })) }
    } else {
      if !query.tag.isEmpty { chips.append((query.tag, { query.tag = "" })) }
      chips += query.types.map { type in (CivitaiTerms.types[type] ?? type, { query.types.removeAll { $0 == type } }) }
    }
    return chips
  }

  // MARK: Nothing to show

  @ViewBuilder private func placeholder(_ list: FindList) -> some View {
    if list.items.isEmpty {
      switch list.state {
      case .loading: ProgressView()
      case .failed(let message): LoadFailure(message: message) { await list.reload() }
      case .paused:
        ContentUnavailableView {
          Label("No Matches", systemImage: "magnifyingglass")
        } description: {
          Text("Searched \(list.read.formatted())")
        } actions: {
          Button("Search More") { list.more() }.buttonStyle(.bordered)
        }
      case .ready, .done:
        ContentUnavailableView {
          Label(empty, systemImage: query.tab.symbol)
        } actions: {
          if query.listed, query.filters > 0 || !query.search.isEmpty {
            Button("Clear Search & Filters") {
              search = ""
              query.clearFilters()
              query.search = ""
            }
            .buttonStyle(.bordered)
          }
        }
      }
    }
  }

  private var empty: String {
    if query.source == .following, civitai.follows.isEmpty { return "Nobody Followed" }
    if !query.search.isEmpty || query.filters > 0 { return "No Matches" }
    if case .liked(let list) = query.source {
      let any = civitai.likes.values.contains { list == nil || $0.lists.contains(list!) }
      return any ? "No \(query.tab.title)" : list == nil ? "No Liked Items" : "Empty Collection"
    }
    return "No \(query.tab.title)"
  }

  // MARK: Toolbar

  @ToolbarContentBuilder private func toolbar(_ list: FindList) -> some ToolbarContent {
    if selection != nil {
      FindSelectionBar(list: list, selection: $selection)
    } else {
      if !placesAbove { ToolbarItem(placement: .principal) { goPlaces } }
      ToolbarItemGroup(placement: .primaryAction) {
        if !toolsInHeader { tools.labelStyle(.toolbar) }
        Menu("View", systemImage: "ellipsis") {
          if !roomy { Button("Select", systemImage: "checkmark.circle") { selection = [] }.disabled(list.items.isEmpty) }
          Section { FindArrangementMenu() }
        }
      }
    }
  }

  /// Whether the places menu sits above the tiles: large type, or a back button on iPhone, leaves the toolbar no room for it.
  private var placesAbove: Bool {
    #if os(iOS)
      type.isAccessibilitySize || !root && !toolsInHeader
    #else
      type.isAccessibilitySize
    #endif
  }

  /// Whether the places menu shows the title in full.
  private var namesItself: Bool {
    #if os(iOS)
      placesAbove
    #else
      true
    #endif
  }

  /// Goes elsewhere, from the title or above the tiles.
  private var goPlaces: some View {
    Menu { places } label: { PlacesLabel(title: title) }.accessibilityIdentifier("places")
  }

  /// What is done to a listing most.
  @ViewBuilder private var tools: some View {
    if query.listed {
      Button("Filters", systemImage: "line.3.horizontal.decrease") { filtering = true }.badge(query.filters)
    }
    if !isIDs { Menu("Sort", systemImage: "arrow.up.arrow.down") { sorts } }
    if query.media, !query.liked {
      Button("Review", systemImage: "rectangle.stack") { session.router.open(.find(.review(.civitai(query)))) }
    }
    if roomy { Button("Select", systemImage: "checkmark.circle") { selection = [] }.disabled(list.items.isEmpty) }
  }

  @ViewBuilder private var sorts: some View {
    if query.liked {
      Picker("Sort", selection: $query.likedSort) { ForEach(CivitaiQuery.LikedSort.allCases) { Text($0.title) } }.pickerStyle(.inline)
    } else {
      let ranked = query.tab.sorts.filter { $0 != CivitaiQuery.newest && $0 != CivitaiQuery.oldest }
      ForEach(query.source == .following ? [] : ranked, id: \.self) { sort in
        if query.spans {
          Menu {
            Picker(sort, selection: order) {
              ForEach(CivitaiQuery.Period.allCases) { Text($0.title).tag(CivitaiQuery.Order(sort: sort, period: $0)) }
            }
            .pickerStyle(.inline)
          } label: {
            if query.sort == sort { Label("\(sort) – \(query.period.title)", systemImage: "checkmark") } else { Text(sort) }
          }
        } else {
          choice(sort)
        }
      }
      Section {
        choice(CivitaiQuery.newest)
        if query.source != .following { choice(CivitaiQuery.oldest) }
      }
    }
  }

  private var order: Binding<CivitaiQuery.Order> { Binding { query.order } set: { query.order = $0 } }

  private func choice(_ sort: String) -> some View {
    Toggle(sort, isOn: Binding { query.sort == sort } set: { _ in query.order.sort = sort })
  }

  /// Everywhere on Civitai to go.
  @ViewBuilder private var places: some View {
    Section {
      place("All", CivitaiQuery.Source.all, query.source == .all && query.creator.isEmpty)
      place("Following", .following, query.source == .following)
      place("Liked", .liked(collection: nil), query.source == .liked(collection: nil))
    }
    if !civitai.follows.isEmpty {
      Menu("Creators", systemImage: "person.2") {
        ForEach(civitai.follows, id: \.self) { name in
          Toggle(name, isOn: Binding { query.creator == name } set: { _ in go(query.only(query.tab) { $0.creator = name }) })
        }
      }
    }
    Menu("Collections", systemImage: "folder") {
      ForEach(civitai.collections, id: \.id) { list in
        place(list.name, .liked(collection: list.id), query.source == .liked(collection: list.id))
      }
      Button("New Collection…", systemImage: "plus") { browse.newCollection([], site: .civitai) }
    }
    Menu("Saved Searches", systemImage: "bookmark") {
      ForEach(civitai.searches, id: \.id) { search in
        if let saved = CivitaiQuery(path: search.path) {
          Toggle(search.name, isOn: Binding { query.path == saved.path } set: { _ in go(saved) })
        } else if let url = URL(string: "https://civitai.com\(search.path)") {
          Link(search.name, destination: url)
        }
      }
      if saved == nil, let path = query.path {
        Button("Save Search…", systemImage: "plus") { saveSearch(path) }
      }
    }
    Button("Hidden", systemImage: "eye.slash") { browse.sheet = .hidden(.civitai) }
  }

  private func place(_ name: String, _ source: CivitaiQuery.Source, _ on: Bool) -> some View {
    Toggle(name, isOn: Binding { on } set: { _ in go(CivitaiQuery().only(query.tab) { $0.source = source; if source == .all { $0.order = $0.tab.usual } }) })
  }

  private func go(_ next: CivitaiQuery) {
    search = next.search
    query = next
  }

  /// What the listing itself can have done: a creator's, a collection's or a saved search's.
  private var hasOwn: Bool {
    if case .liked(_?) = query.source { return true }
    return !query.creator.isEmpty || saved != nil || query.listed && (query.filters > 0 || !query.search.isEmpty)
  }

  /// The saved search shown, if it is one.
  private var saved: CivitaiSavedPage? {
    query.path.flatMap { path in civitai.searches.first { CivitaiQuery(path: $0.path)?.path == path } }
  }

  private func saveSearch(_ path: String) {
    browse.naming = NameRequest(title: "Save Search", action: "Save", initial: query.name, taken: civitai.searches.map(\.name)) {
      await civitai.save(search: path, named: $0)
    }
  }

  @ViewBuilder private var own: some View {
    if !query.creator.isEmpty {
      let follows = civitai.follows(query.creator)
      Button("\(follows ? "Unfollow" : "Follow") \(query.creator)", systemImage: follows ? "person.badge.minus" : "person.badge.plus") {
        civitai.toggleFollow(query.creator)
      }
      if let url = URL(string: "https://civitai.com/user/\(query.creator.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "")") {
        Link(destination: url) { Label("Open on Civitai", systemImage: "arrow.up.right.square") }
      }
    }
    if case .liked(let id?) = query.source, let list = civitai.collections.first(where: { $0.id == id }) {
      Button("Rename Collection…", systemImage: "pencil") {
        browse.naming = NameRequest(title: "Rename Collection", action: "Rename", initial: list.name, taken: civitai.collections.map(\.name)) {
          await civitai.rename(list, to: $0)
        }
      }
      Button("Delete Collection…", systemImage: "trash", role: .destructive) {
        browse.confirming = Confirmation(
          title: "Delete Collection", message: "“\(list.name)” is deleted; what is in it stays liked.", action: "Delete"
        ) { if await civitai.delete(list) { go(CivitaiQuery().only(query.tab) { $0.source = .liked(collection: nil) }) } }
      }
    }
    if let search = saved {
      Button("Rename Search…", systemImage: "pencil") {
        browse.naming = NameRequest(title: "Rename Search", action: "Rename", initial: search.name, taken: civitai.searches.map(\.name)) {
          await civitai.save(search: search.path, named: $0, id: search.id)
        }
      }
      Button("Delete Search…", systemImage: "trash", role: .destructive) {
        browse.confirming = Confirmation(
          title: "Delete Search", message: "“\(search.name)” is deleted; the listing stays as it is.", action: "Delete"
        ) { await civitai.delete(search) }
      }
    } else if let path = query.path, query.filters > 0 || !query.search.isEmpty {
      Button("Save Search…", systemImage: "bookmark") { saveSearch(path) }
    }
  }
}

/// Every filter of a Civitai listing, A–Z.
private struct CivitaiFilters: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  @Binding var query: CivitaiQuery

  @State private var creator = ""
  @State private var tag = ""

  var body: some View {
    let civitai = session.browse.civitai
    NavigationStack {
      Form {
        if !query.scoped {
          Section {
            NavigationLink {
              BaseModels(chosen: $query.bases, own: civitai.ownBases, all: civitai.bases)
            } label: {
              LabeledContent("Base Model") {
                Text(query.bases.isEmpty ? "Any" : query.bases.joined(separator: ", ")).lineLimit(1)
              }
            }
          }
        }
        Section("Creator") {
          TextField("Any", text: $creator).onSubmit(apply).plainEntry().accessibilityLabel("Creator")
        }
        Section { Toggle("Hide Imported", isOn: $query.hidesOwned) }
        if query.tab == .videos { several("Length", CivitaiQuery.Length.allCases, \.title, $query.lengths) }
        if query.media { Section { Toggle("Has Prompt", isOn: $query.prompted) } }
        several("Rating", ratings, { CivitaiTerms.ratings[$0] ?? "" }, $query.ratings)
        if !query.media {
          Section { Toggle("Installed", isOn: $query.installed) }
          Section("Tag") { TextField("Any", text: $tag).onSubmit(apply).plainEntry().accessibilityLabel("Tag") }
          several("Type", CivitaiTerms.types.map(\.key), { CivitaiTerms.types[$0] ?? $0 }, $query.types)
        }
      }
      .formStyle(.grouped)
      .navigationTitle("Filters")
      .inlineTitle()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Use Default") {
            (creator, tag) = ("", "")
            query.creator = ""
            query.clearFilters()
          }
          .disabled(query.filters == 0 && query.creator.isEmpty)
        }
        ToolbarItem(placement: .confirmationAction) {
          Button("Done") {
            apply()
            dismiss()
          }
        }
      }
      .onAppear { (creator, tag) = (query.creator, query.tag) }
      .onDisappear(perform: apply)
    }
    .sheetSize()
  }

  private func apply() {
    query.creator = creator.trimmingCharacters(in: .whitespaces)
    if !query.media { query.tag = tag.trimmingCharacters(in: .whitespaces) }
  }

  private var ratings: [Int] {
    let all = CivitaiTerms.ratings.map(\.key)
    return session.me?.access.features["uncensoredModels"] == true ? all : Array(all.prefix(2))
  }

  private func several<Value: Hashable>(_ title: String, _ all: [Value], _ name: @escaping (Value) -> String, _ chosen: Binding<[Value]>) -> some View {
    Section(title) {
      FlowLayout(spacing: 8) {
        ForEach(all, id: \.self) { value in
          Toggle(name(value), isOn: chosen.has(value)).toggleStyle(.button).buttonBorderShape(.capsule)
        }
      }
    }
  }
}

/// The base models to narrow to: this Studio's own first, then each by name.
private struct BaseModels: View {
  @Binding var chosen: [String]
  let own: [String]
  let all: [String]

  @State private var search = ""

  var body: some View {
    let first = Set(own + chosen).sorted { $0.localizedStandardCompare($1) == .orderedAscending }
    let rest = all.filter { !first.contains($0) }.sorted { $0.localizedStandardCompare($1) == .orderedAscending }
    List {
      rows("In This Studio", first)
      rows("All", rest)
    }
    .searchable(text: $search, prompt: "Search Base Models")
    .navigationTitle("Base Model")
  }

  @ViewBuilder private func rows(_ title: String, _ names: [String]) -> some View {
    let shown = names.filter { search.isEmpty || $0.localizedCaseInsensitiveContains(search) }
    if !shown.isEmpty {
      Section(title) { ForEach(shown, id: \.self) { Toggle($0, isOn: $chosen.has($0)) } }
    }
  }
}

extension Binding {
  /// Whether a list holds something, adding or removing it as it is turned on or off.
  func has<Element: Hashable>(_ element: Element) -> Binding<Bool> where Value == [Element] {
    Binding<Bool>(
      get: { wrappedValue.contains(element) },
      set: { on in
        if on { wrappedValue.append(element) } else { wrappedValue.removeAll { $0 == element } }
      })
  }
}

extension View {
  /// A name typed as it is, without the keyboard's help.
  func plainEntry() -> some View {
    #if os(iOS)
      autocorrectionDisabled().textInputAutocapitalization(.never)
    #else
      autocorrectionDisabled()
    #endif
  }
}

extension Session {
  /// Opens what a Civitai link names. A creator or a tag keeps the listing's own choices.
  func open(_ link: CivitaiLink, from query: CivitaiQuery = CivitaiQuery()) {
    switch link {
    case .model(let id, let version): router.open(.find(.model(id, version: version)))
    case .version(let id):
      Task {
        await perform {
          guard let model = try await send(API.getCivitaiResources(version: [String(id)])).items.first else {
            throw StudioError.refused(status: 404, message: "Couldn't open that model.")
          }
          router.open(.find(.model(model.modelId, version: id)))
        }
      }
    case .media(let id):
      var one = CivitaiQuery()
      (one.tab, one.source) = (.images, .ids([id]))
      router.open(.find(.viewer(.civitai(one), .media(id), index: 0)))
    case .creator(let name): browse.open(.civitai(query.only(query.tab) { $0.creator = name }))
    case .tag(let name): browse.open(.civitai(query.only(.models) { $0.tag = name }))
    }
  }
}
