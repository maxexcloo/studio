import StudioKit
import SwiftUI

/// The sessions by their pictures: pinned ones first, then in the chosen order, searchable over every
/// step's prompt and filtered by what their steps hold.
struct TrailList: View {
  enum Order: String, CaseIterable, Identifiable {
    case active, inactive, most, fewest, name, reversed, newest, oldest
    var id: Self { self }

    var title: String {
      switch self {
      case .active: "Recently Active"
      case .inactive: "Least Recently Active"
      case .most: "Most Steps"
      case .fewest: "Fewest Steps"
      case .name: "Name A–Z"
      case .reversed: "Name Z–A"
      case .newest: "Newest First"
      case .oldest: "Oldest First"
      }
    }

    func sorted(_ trails: [TrailSummary]) -> [TrailSummary] {
      // One still making its first step is newest.
      func started(_ trail: TrailSummary) -> Int { trail.first ?? .max }
      return switch self {
      case .active: trails
      case .inactive: trails.reversed()
      case .most: trails.sorted { $0.steps > $1.steps }
      case .fewest: trails.sorted { $0.steps < $1.steps }
      case .name: trails.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
      case .reversed: trails.sorted { $0.name.localizedStandardCompare($1.name) == .orderedDescending }
      case .newest: trails.sorted { started($0) > started($1) }
      case .oldest: trails.sorted { started($0) < started($1) }
      }
    }
  }

  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @AppStorage("iterate.sort") private var order = Order.active
  @AppStorage("iterate.pinned") private var pinned = false
  @AppStorage("iterate.videos") private var videos = false
  @AppStorage("iterate.model") private var model = ""

  /// The session open beside it, where one is.
  var open: Binding<String?>?

  @State private var search = ""
  @State private var selection: Set<String>?
  /// The session last pressed, or that the Mac's arrow keys are on.
  @State private var marked: String?
  @State private var deleting: Set<String>?
  @State private var renaming: TrailSummary?
  @State private var name = ""
  @FocusState private var searching: Bool

  private var store: IterateStore { session.iterate }
  private var beside: Bool { open != nil }
  private var filters: Int { (pinned ? 1 : 0) + (videos ? 1 : 0) + (model.isEmpty ? 0 : 1) }

  private var shown: [TrailSummary] {
    let words = search.trimmingCharacters(in: .whitespaces)
    return order.sorted(
      store.trails.filter {
        (words.isEmpty || $0.text.localizedStandardContains(words)) && (!pinned || $0.pinned) && (!videos || $0.videos)
          && (model.isEmpty || $0.models.contains(model))
      })
  }

  var body: some View {
    let shown = shown
    List(selection: $marked.marking(unless: selection != nil)) {
      let top = shown.filter(\.pinned)
      if !top.isEmpty { Section("Pinned") { rows(top) } }
      Section { rows(shown.filter { !$0.pinned }) }
    }
    #if os(iOS)
      .listStyle(.plain)
    #else
      .listStyle(.sidebar)
    #endif
    .rowKeys(on: selection == nil ? marked : nil) { go($0) } delete: { id in
      if !store.writing(id) { deleting = [id] }
    }
    .accessibilityIdentifier("sessions")
    .overlay { placeholder(shown) }
    .keepsSwipes(selection != nil)
    .safeAreaBar(edge: .bottom) { if let selection { chosen(shown.filter { selection.contains($0.id) }) } }
    .navigationTitle("Iterate")
    // Beside a session its buttons leave no room for a title.
    .toolbar(removing: beside ? .title : nil)
    .searchable(text: $search, placement: placement, prompt: "Search Sessions")
    .searchFocused($searching)
    .findable($searching)
    .toolbar { toolbar(shown) }
    .refreshable { await store.load() }
    .alert("Rename Session", isPresented: $renaming.presence(), presenting: renaming) { trail in
      TextField("Title", text: $name)
      Button("Cancel", role: .cancel) {}
      Button("Rename") { Task { await store.rename(trail, to: name) } }
    }
    .confirmationDialog(
      deleting?.count == 1 ? "Delete Session" : "Delete \(deleting?.count ?? 0) Sessions", isPresented: $deleting.presence(),
      titleVisibility: .visible, presenting: deleting
    ) { ids in
      Button("Delete", role: .destructive) {
        selection = nil
        if let open, let now = open.wrappedValue, ids.contains(now) { open.wrappedValue = Trail.fresh() }
        Task { await store.delete(ids) }
      }
    } message: { ids in
      Text("Delete every picture in \(ids.count == 1 ? "this session" : "these sessions")? This can't be undone.")
    }
  }

  private func rows(_ trails: [TrailSummary]) -> some View {
    ForEach(trails) { trail in
      Button { press(trail) } label: { TrailRow(trail: trail, selected: selection.map { $0.contains(trail.id) }) }
        .buttonStyle(.plain)
        .hovers()
        .listRowSeparator(.hidden)
        .listRowInsets(EdgeInsets(top: 6, leading: beside ? 12 : 16, bottom: 6, trailing: 12))
        .listRowBackground(beside && selection == nil && trail.id == open?.wrappedValue ? AnyView(Rectangle().fill(.fill)) : nil)
        .accessibilityAddTraits(beside && trail.id == open?.wrappedValue ? .isSelected : [])
        .swipeActions(edge: .leading) {
          if selection == nil, trail.first != nil { pin(trail).tint(.orange) }
        }
        .swipeActions(edge: .trailing) {
          if selection == nil, !store.writing(trail.id) {
            Button(.delete, asks: true) { deleting = [trail.id] }.tint(.red)
            if trail.first != nil { Button(.rename, "Rename…") { rename(trail) }.tint(.blue) }
          }
        }
        .contextMenu {
          if selection == nil {
            Button(.select) { selection = [trail.id] }
            Section { TrailActions(trail: trail, rename: { rename(trail) }, delete: { deleting = [trail.id] }) }
          }
        }
    }
  }

  private func press(_ trail: TrailSummary) {
    let last = marked
    marked = trail.id
    let all = shown.filter(\.pinned) + shown.filter { !$0.pinned }
    if let clicked = Set.clicked(trail.id, in: all.map(\.id), from: last, having: selection) { return selection = clicked }
    if selection != nil {
      if selection!.remove(trail.id) == nil { selection!.insert(trail.id) }
    } else {
      go(trail.id)
    }
  }

  private func go(_ id: String) { if let open { open.wrappedValue = id } else { router.open(.trail(id)) } }

  private func rename(_ trail: TrailSummary) {
    name = trail.name
    renaming = trail
  }

  private func pin(_ trail: TrailSummary) -> some View {
    Button(trail.pinned ? "Unpin" : "Pin", systemImage: trail.pinned ? "pin.slash" : "pin") { Task { await store.pin(trail) } }
  }

  @ViewBuilder private func placeholder(_ shown: [TrailSummary]) -> some View {
    if shown.isEmpty {
      switch store.state {
      case .loading: ProgressView()
      case .failed(let message): LoadFailure(message: message) { await store.load() }
      case .ready:
        if search.isEmpty, filters == 0 {
          EmptyList(
            "No Sessions", symbol: "arrow.trianglehead.2.clockwise", about: "Describe an image, then change it step by step.", action: start)
        } else {
          NoResults(search: search, clear: filters == 0 ? nil : { clear() })
        }
      }
    }
  }

  /// Beside a new session already, the list has no need to offer one.
  private var start: (title: String, run: () -> Void)? {
    if beside { return nil }
    return ("New Session", { go(Trail.fresh()) })
  }

  /// Over the sessions rather than the open one.
  private var placement: SearchFieldPlacement {
    #if os(iOS)
      .automatic
    #else
      .sidebar
    #endif
  }

  // MARK: Controls

  @ToolbarContentBuilder private func toolbar(_ shown: [TrailSummary]) -> some ToolbarContent {
    if let selection {
      SelectionToolbar(
        things: "Sessions", count: selection.count, all: !shown.isEmpty && shown.allSatisfy { selection.contains($0.id) },
        selectAll: { self.selection = Set(shown.map(\.id)) }, selectNone: { self.selection = [] }, done: { self.selection = nil })
    } else {
      ToolbarItem(placement: extras) { Button(.select) { selection = [] }.disabled(store.trails.isEmpty).help("Select") }
      ToolbarItemGroup(placement: .primaryAction) {
        Menu(.sortFilter) { options }.badge(filters).help("Sort & Filter")
        Button("New Session", systemImage: "plus") { go(Trail.fresh()) }.keyboardShortcut("n", modifiers: [.command, .option]).help("New Session")
      }
    }
  }

  /// Across from New Session, as in Chat.
  private var extras: ToolbarItemPlacement {
    #if os(iOS)
      beside ? .topBarLeading : .primaryAction
    #else
      .secondaryAction
    #endif
  }

  private func chosen(_ trails: [TrailSummary]) -> some View {
    let pinned = !trails.isEmpty && trails.allSatisfy(\.pinned)
    return ActionBar {
      Button(pinned ? "Unpin" : "Pin", systemImage: pinned ? "pin.slash" : "pin") {
        Task { for trail in trails where trail.pinned == pinned { await store.pin(trail) } }
        selection = nil
      }
      .disabled(trails.isEmpty || trails.contains { $0.first == nil })
    } delete: {
      Button(.delete, asks: true) { deleting = Set(trails.map(\.id)) }
        .disabled(trails.isEmpty || trails.contains { store.writing($0.id) })
    }
    .padding(.bottom, 8)
  }

  /// The orders, and the filters there is anything to tell apart by.
  @ViewBuilder private var options: some View {
    let models = Set(store.trails.flatMap(\.models))
    Picker("Sort", systemImage: "arrow.up.arrow.down", selection: $order) { ForEach(Order.allCases) { Text($0.title) } }.pickerStyle(.menu)
    Section {
      if videos || store.trails.contains(where: \.videos) { Toggle("Has Videos", systemImage: "film", isOn: $videos) }
      if pinned || store.trails.contains(where: \.pinned) { Toggle("Pinned", systemImage: "pin", isOn: $pinned) }
      if models.count > 1 || !model.isEmpty {
        Picker("Model", systemImage: "cpu", selection: $model) {
          Text("Any").tag("")
          ForEach(models.map { ($0, session.catalogue.model($0)?.name ?? "Unknown Model") }.sorted { $0.1 < $1.1 }, id: \.0) { Text($0.1).tag($0.0) }
        }
        .pickerStyle(.menu)
      }
    }
    if filters > 0 { Button("Clear Filters", systemImage: "xmark", action: clear) }
  }

  private func clear() { (pinned, videos, model) = (false, false, "") }
}

/// A session's own actions, the same from its row and its header. All but Delete wait for its first result.
struct TrailActions: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  let trail: TrailSummary
  let rename: () -> Void
  let delete: () -> Void

  /// The parts in view beside the menu on a narrow screen, or the rest in it; every one by default.
  enum Part { case first, rest }
  var part: Part?

  private var link: URL { session.account.session.server.url.appending(path: "iterate/\(trail.id)") }

  var body: some View {
    Group {
      if part != .rest {
        Button(trail.pinned ? "Unpin" : "Pin", systemImage: trail.pinned ? "pin.slash" : "pin") { Task { await session.iterate.pin(trail) } }
      }
      if part != .first { others }
    }
    .disabled(trail.first == nil)
    if part != .first {
      Button(.delete, perform: delete).disabled(session.iterate.writing(trail.id))
    }
  }

  @ViewBuilder private var others: some View {
    Button(.rename, "Rename…", perform: rename)
    Button(.showInGallery) {
      router.open(.gallery(GalleryQuery(view: .source(origin: "composer", ref: Trail.prefix + trail.id, name: trail.name))))
    }
    Button("Copy Session Link", systemImage: "link") { session.copy("Link", link.absoluteString) }
  }
}

/// A session's actions in its toolbar: each in view where there is room, else Pin and a new session, with
/// the rarer ones under one button.
struct TrailMenu: View {
  let trail: TrailSummary
  let rename: () -> Void
  let delete: () -> Void
  let spread: Bool
  let fresh: () -> Void

  var body: some View {
    if spread {
      TrailActions(trail: trail, rename: rename, delete: delete)
    } else {
      TrailActions(trail: trail, rename: rename, delete: delete, part: .first)
      Button("New Session", systemImage: "plus", action: fresh)
      Menu("Session Actions", systemImage: "ellipsis") {
        TrailActions(trail: trail, rename: rename, delete: delete, part: .rest)
      }
    }
  }
}

private struct TrailRow: View {
  @Environment(\.dynamicTypeSize) private var type
  let trail: TrailSummary
  let selected: Bool?

  var body: some View {
    HStack(spacing: 12) {
      if let selected {
        Image(systemName: selected ? "checkmark.circle.fill" : "circle")
          .font(.title3)
          .foregroundStyle(selected ? AnyShapeStyle(.tint) : AnyShapeStyle(.secondary))
      }
      cover.frame(width: 84, height: 56).clipShape(.thumbnail)
      VStack(alignment: .leading, spacing: 2) {
        Text(trail.name).lineLimit(type.isAccessibilitySize ? 3 : 1)
        Text("\(trail.making ? "Generating…" : count(trail.steps, "Step")) · \(trail.ago)")
          .font(.footnote)
          .foregroundStyle(.secondary)
          .lineLimit(type.isAccessibilitySize ? 2 : 1)
      }
      Spacer(minLength: 0)
    }
    .contentShape(.rect)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(selected == true ? .isSelected : [])
  }

  /// Its newest steps in one frame, the latest largest.
  @ViewBuilder private var cover: some View {
    HStack(spacing: 1) {
      switch trail.covers.count {
      case 0:
        Rectangle().fill(.quaternary).overlay { Image(systemName: "arrow.trianglehead.2.clockwise").foregroundStyle(.secondary) }
      case 1: MediaImage(id: trail.covers[0], size: CGSize(width: 84, height: 56))
      case 2: ForEach(trail.covers, id: \.self) { MediaImage(id: $0, size: CGSize(width: 41.5, height: 56)) }
      default:
        MediaImage(id: trail.covers[0], size: CGSize(width: 55.5, height: 56))
        VStack(spacing: 1) { ForEach(trail.covers.dropFirst(), id: \.self) { MediaImage(id: $0, size: CGSize(width: 27.5, height: 27.5)) } }
      }
    }
  }
}
