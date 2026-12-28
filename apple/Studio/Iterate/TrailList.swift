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
  @Environment(\.colorSchemeContrast) private var contrast
  @AppStorage("iterate.sort") private var order = Order.active
  @AppStorage("iterate.pinned") private var pinned = false
  @AppStorage("iterate.videos") private var videos = false
  @AppStorage("iterate.model") private var model = ""

  @Binding var open: String?
  /// Whether it stands beside the open session, with its controls in its own header.
  let beside: Bool

  @State private var search = ""
  @State private var selection: Set<String>?
  /// The session last pressed, or that the Mac's arrow keys are on.
  @State private var marked: String?
  @State private var deleting: Set<String>?
  @State private var renaming: TrailSummary?
  @State private var name = ""
  @FocusState private var searching: Bool

  private var store: IterateStore { session.iterate }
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
    .listStyle(.plain)
    .rowKeys(on: selection == nil ? marked : nil) { go($0) } delete: { id in
      if !store.writing(id) { deleting = [id] }
    }
    .accessibilityIdentifier("sessions")
    .overlay { placeholder(shown) }
    .safeAreaInset(edge: .top, spacing: 0) { if beside { header } }
    .safeAreaInset(edge: .bottom, spacing: 0) { if beside, selection != nil { selecting.padding(12).background(.bar) } }
    .modifier(Standing(alone: !beside, search: $search))
    .toolbar { if !beside { alone } }
    .refreshable { await store.load() }
    .alert("Rename Session", isPresented: $renaming.presence(), presenting: renaming) { trail in
      TextField("Title", text: $name)
      Button("Cancel", role: .cancel) {}
      Button("Rename") { Task { await store.rename(trail, to: name) } }
    }
    .confirmationDialog(
      deleting?.count == 1 ? "Delete Iterate" : "Delete \(deleting?.count ?? 0) Iterates", isPresented: $deleting.presence(),
      titleVisibility: .visible, presenting: deleting
    ) { ids in
      Button("Delete", role: .destructive) {
        selection = nil
        if let open, ids.contains(open) { self.open = Trail.fresh() }
        Task { await store.delete(ids) }
      }
    } message: { ids in
      Text("Delete every picture in \(ids.count == 1 ? "this iterate" : "these iterates")? This can't be undone.")
    }
  }

  private func rows(_ trails: [TrailSummary]) -> some View {
    ForEach(trails) { trail in
      Button { press(trail) } label: { TrailRow(trail: trail, selected: selection.map { $0.contains(trail.id) }) }
        .buttonStyle(.plain)
        .hovers()
        .listRowSeparator(.hidden)
        .listRowInsets(EdgeInsets(top: 6, leading: beside ? 12 : 16, bottom: 6, trailing: 12))
        .listRowBackground(beside && selection == nil && trail.id == open ? AnyView(Rectangle().fill(.tint.opacity(contrast == .increased ? 0.35 : 0.14))) : nil)
        .accessibilityAddTraits(beside && trail.id == open ? .isSelected : [])
        .swipeActions(edge: .leading) {
          if selection == nil, trail.first != nil { pin(trail).tint(.orange) }
        }
        .swipeActions(edge: .trailing) {
          if selection == nil, !store.writing(trail.id) {
            Button("Delete", systemImage: "trash") { deleting = [trail.id] }.tint(.red)
            if trail.first != nil { Button("Rename…", systemImage: "pencil") { rename(trail) }.tint(.blue) }
          }
        }
        .contextMenu {
          if selection == nil {
            Button("Select", systemImage: "checkmark.circle") { selection = [trail.id] }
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

  private func go(_ id: String) { if beside { open = id } else { router.open(.trail(id)) } }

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
          ContentUnavailableView {
            Label("No Sessions", systemImage: "arrow.trianglehead.2.clockwise")
          } actions: {
            if !beside { Button("New Session") { go(Trail.fresh()) } }
          }
        } else {
          ContentUnavailableView {
            Label("No Matches", systemImage: "magnifyingglass")
          } actions: {
            Button("Clear Search & Filters") {
              search = ""
              clear()
            }
          }
        }
      }
    }
  }

  // MARK: Controls

  private var header: some View {
    HStack(spacing: 4) {
      HStack(spacing: 6) {
        Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
        TextField("Search Iterate", text: $search).textFieldStyle(.plain).focused($searching).findable($searching)
        if !search.isEmpty {
          Button("Clear", systemImage: "xmark.circle.fill") { search = "" }.foregroundStyle(.secondary)
        }
      }
      .padding(.horizontal, 10)
      .frame(minHeight: 36)
      .background(.quaternary, in: .capsule)
      Group {
        select
        sort
        filter
      }
      .menuStyle(.button)
      Button("New Session", systemImage: "plus") { go(Trail.fresh()) }.keyboardShortcut("n", modifiers: [.command, .option]).help("New Session")
    }
    .labelStyle(HeaderIcon())
    .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
    .buttonStyle(.borderless)
    .menuIndicator(.hidden)
    .padding(.horizontal, 12)
    .background(.bar)
  }

  @ToolbarContentBuilder private var alone: some ToolbarContent {
    if selection != nil {
      ToolbarItem(placement: .cancellationAction) { Button("Done") { selection = nil } }
      ToolbarItem(placement: .principal) { Text(chosen).font(.headline) }
      ToolbarItem(placement: .primaryAction) { deleteChosen }
    } else {
      ToolbarItemGroup(placement: .primaryAction) {
        select
        sort
        filter
      }
      ToolbarItem(placement: .primaryAction) {
        Button("New Session", systemImage: "plus") { go(Trail.fresh()) }.keyboardShortcut("n", modifiers: [.command, .option])
      }
    }
  }

  private var chosen: String { selection.map { $0.isEmpty ? "Select Sessions" : "\($0.count) Selected" } ?? "" }

  private var selecting: some View {
    HStack {
      Button("Done") { selection = nil }
      Spacer()
      Text(chosen).font(.subheadline)
      Spacer()
      deleteChosen.labelStyle(.iconOnly)
    }
  }

  private var deleteChosen: some View {
    Button("Delete", systemImage: "trash", role: .destructive) { deleting = selection }
      .disabled(selection?.isEmpty ?? true || selection?.contains(where: store.writing) ?? false)
  }

  private var select: some View {
    Button("Select", systemImage: "checkmark.circle") { selection = [] }.disabled(store.trails.isEmpty).help("Select")
  }

  private var sort: some View {
    Menu("Sort", systemImage: "arrow.up.arrow.down") {
      Picker("Sort", selection: $order) { ForEach(Order.allCases) { Text($0.title) } }.pickerStyle(.inline).labelsHidden()
    }
    .help("Sort")
  }

  /// The filters there is anything to tell apart by.
  @ViewBuilder private var filter: some View {
    let models = Set(store.trails.flatMap(\.models))
    let pins = pinned || store.trails.contains(where: \.pinned)
    let clips = videos || store.trails.contains(where: \.videos)
    if models.count > 1 || !model.isEmpty || pins || clips {
      Menu("Filters", systemImage: filters > 0 ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease") {
        if models.count > 1 || !model.isEmpty {
          Picker("Model", selection: $model) {
            Text("Any Model").tag("")
            ForEach(models.map { ($0, session.catalogue.model($0)?.name ?? "Unknown Model") }.sorted { $0.1 < $1.1 }, id: \.0) { Text($0.1).tag($0.0) }
          }
          .pickerStyle(.inline)
        }
        if pins { Toggle("Pinned", systemImage: "pin", isOn: $pinned) }
        if clips { Toggle("Has Videos", systemImage: "film", isOn: $videos) }
        if filters > 0 { Button("Clear Filters", systemImage: "xmark", action: clear) }
      }
      .help("Filters")
    }
  }

  private func clear() { (pinned, videos, model) = (false, false, "") }
}

/// The list as a screen of its own, with its title and search in the bar.
private struct Standing: ViewModifier {
  let alone: Bool
  @Binding var search: String

  func body(content: Content) -> some View {
    if alone { content.navigationTitle("Iterate").searchable(text: $search, prompt: "Search Iterate").findable() } else { content }
  }
}

/// A symbol with room to tap beside the others over the list.
private struct HeaderIcon: LabelStyle {
  func makeBody(configuration: Configuration) -> some View {
    Label(configuration).labelStyle(.iconOnly).frame(width: 34, height: 44).contentShape(.rect)
  }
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
      Button("Delete", systemImage: "trash", role: .destructive, action: delete).disabled(session.iterate.writing(trail.id))
    }
  }

  @ViewBuilder private var others: some View {
      Button("Rename…", systemImage: "pencil", action: rename)
      Button("Show in Gallery", systemImage: "photo.on.rectangle.angled") {
        router.open(.gallery(GalleryQuery(view: .source(origin: "composer", ref: Trail.prefix + trail.id, name: trail.name))))
      }
      Button("Copy Session Link", systemImage: "link") {
        #if os(iOS)
          UIPasteboard.general.url = link
        #else
          NSPasteboard.general.clearContents()
          NSPasteboard.general.setString(link.absoluteString, forType: .string)
        #endif
      }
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
      Menu("Iterate Actions", systemImage: "ellipsis") {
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
      cover.frame(width: 84, height: 56).clipShape(.rect(cornerRadius: 8))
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
