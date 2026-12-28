import StudioKit
import SwiftUI

/// Items as a grid of tiles, headed by day where they are in that order. The tiles are the system's own
/// collection view's, which reuses them as they scroll: SwiftUI's lazy grid takes longer than a frame to make a row.
struct MediaGrid: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.zoomSpace) private var zoom
  @AppStorage("grid.whole") private var whole = false
  private var sizing = GridSizing()

  let list: MediaList
  @Binding var selection: Set<Int>?
  /// Told the item marked on the Mac, for its Item menu.
  let mark: (StoreMedia?) -> Void
  let delete: ([Int]) -> Void

  /// Where the tile being opened, or closed back into, is.
  @State private var place: (id: Int, frame: CGRect)?

  init(list: MediaList, selection: Binding<Set<Int>?>, mark: @escaping (StoreMedia?) -> Void = { _ in }, delete: @escaping ([Int]) -> Void) {
    self.list = list
    _selection = selection
    self.mark = mark
    self.delete = delete
  }

  private var feed: Bool { sizing.arrangement == .feed }
  private var actions: Bool { session.catalogue.preferences?.tileActions != .never }
  private var captions: Bool { session.catalogue.preferences?.tileCaptions != .never }
  private var differences: Bool { session.catalogue.preferences?.tileDifferences == .always }
  private var compact: Bool { session.catalogue.preferences?.compactDays == true }

  var body: some View {
    GeometryReader { space in
      ZStack(alignment: .topLeading) {
        CollectionGrid(
          sections: sections, shape: GridShape(list: ObjectIdentifier(list), order: list.order, compact: compact, pending: pending.map(\.id)),
          list: list, session: session, arrangement: sizing.arrangement,
          columns: sizing.columns(in: space.size.width),
          insets: space.safeAreaInsets,
          look: look, feed: feed ? Feed(row: rows) : nil,
          selection: $selection, resize: { sizing.chosen = $0 }, place: { place = $0 },
          open: { router.open(list.query.whole(of: $0) ?? .item(ItemRoute(id: $0.id, among: list.query))) },
          follow: { id in
            if let job = session.queue.pending.first(where: { $0.id == id })?.jobs.first { router.show(job: job.id, in: session.queue) }
          }, mark: mark, menu: menu, delete: delete)
        if let place {
          Color.clear
            .frame(width: place.frame.width, height: place.frame.height)
            .opensViewer(place.id, in: zoom)
            .offset(x: place.frame.minX, y: place.frame.minY)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
        }
      }
      .ignoresSafeArea()
    }
    .task(id: Noted(list: ObjectIdentifier(list), order: list.order, titled: list.titled, captions: captions, differences: differences, days: compact)) {
      await list.annotate(captions: captions, differences: differences, days: compact)
    }
  }

  private struct Noted: Equatable {
    let list: ObjectIdentifier
    let order, titled: Int
    let captions, differences, days: Bool
  }

  private var look: TileLook {
    let badges = session.catalogue.preferences?.tileBadges != .never
    return TileLook(notes: list.notes, badges: badges, whole: whole && sizing.arrangement == .grid, corner: sizing.arrangement == .masonry ? 8 : 0, unviewed: badges, thumbs: actions && !feed)
  }

  private var rows: ((StoreMedia) -> AnyView)? { actions ? { row($0) } : nil }

  /// Feed's row under each picture, in this window.
  private func row(_ item: StoreMedia) -> AnyView {
    AnyView(
      ItemBar(item: item, actions: [.like, .dislike, .edit, .animate, .recreate, .share, .collect], glass: false)
        .padding(.horizontal, 8)
        .environment(session)
        .environment(router))
  }

  /// The runs whose items will come first here.
  private var pending: [PendingRun] {
    let query = list.query
    guard query == GalleryQuery(kind: query.kind), !list.isEmpty || list.state == .ready else { return [] }
    return session.queue.pending.filter { $0.tile.kind == query.kind.rawValue }
  }

  private var sections: [GridSection] {
    let coming = pending.map(\.tile)
    var listed =
      list.query.byDay && !compact
      ? list.days.map { GridSection(heading: .day($0.id), items: $0.items) }
      : [GridSection(heading: nil, items: coming + (list.similar.isEmpty ? list.items : list.items.dropLast(list.similar.count)))]
    if list.query.byDay, !compact, !coming.isEmpty {
      let today = GridSection.Heading.day(Calendar.current.startOfDay(for: .now))
      if listed.first?.heading == today { listed[0] = GridSection(heading: today, items: coming + listed[0].items) } else {
        listed.insert(GridSection(heading: today, items: coming), at: 0)
      }
    }
    return list.similar.isEmpty ? listed : listed + [GridSection(heading: .similar, items: list.similar)]
  }

  private func menu(_ item: StoreMedia) -> [MenuGroup] {
    ItemMenuRows(item: item, session: session, among: list.query, delete: { delete([item.id]) })
      .groups(opening: [.button(.select) { selection = (selection ?? []).union([item.id]) }])
  }
}

/// The gallery as one column of whole pictures, each with a row of actions under it.
struct Feed {
  /// The row, unless View's Actions are off.
  let row: ((StoreMedia) -> AnyView)?

  var foot: Double { row == nil ? 0 : 64 }
}

/// What the grid's sections were made of: the same shape holds the same items in the same places.
struct GridShape: Equatable {
  let list: ObjectIdentifier
  let order: Int
  let compact: Bool
  let pending: [Int]
}

nonisolated struct GridSection {
  enum Heading: Hashable {
    case day(Date), similar

    var title: String {
      guard case .day(let day) = self else { return "Similar" }
      if Calendar.current.isDateInToday(day) { return "Today" }
      if Calendar.current.isDateInYesterday(day) { return "Yesterday" }
      let thisYear = Calendar.current.isDate(day, equalTo: .now, toGranularity: .year)
      return day.formatted(thisYear ? .dateTime.weekday(.wide).day().month(.wide) : .dateTime.day().month(.wide).year())
    }
  }

  let heading: Heading?
  let items: [StoreMedia]

  static let height = 44.0
}

/// Fills a tile with its item's picture: one in memory at once, else its ThumbHash until it arrives.
final class TilePicture {
  private var loading: Task<Void, Never>?
  private var shown: (id: Int, request: ImageRequest)?

  func load(_ item: StoreMedia, pixels: Double, large: Bool = false, from images: ImagePipeline, show: @escaping (_ picture: CGImage?, _ fades: Bool) -> Void) {
    let id = item.shown.id
    let request = Self.request(item, pixels: pixels, large: large)
    guard shown?.request != request else { return }
    let same = shown?.id == id
    loading?.cancel()
    shown = (id, request)
    if let ready = images.cached(request) { return show(ready, false) }
    // A tile that only changed size keeps its picture until the sharper one comes.
    if !same { show(item.thumbhash.flatMap(ThumbHash.image), false) }
    loading = Task {
      if let image = try? await images.image(request), !Task.isCancelled {
        show(image, !same)
        Meter.mark("first picture")
      }
    }
  }

  func clear() {
    loading?.cancel()
    shown = nil
  }

  /// A tile's picture, or the larger one Feed shows.
  static func request(_ item: StoreMedia, pixels: Double, large: Bool) -> ImageRequest {
    ImageRequest(
      media: item.shown.id, !large ? .thumb : item.kind == "video" ? .poster : .display, pixels: CGSize(width: pixels, height: pixels))
  }
}

extension StoreMedia {
  /// What a tile says of the item to VoiceOver, after its name.
  var tileValue: String {
    var parts: [String] = []
    if liked { parts.append("Liked") }
    if disliked { parts.append("Disliked") }
    if viewedAt == nil { parts.append("Unviewed") }
    if let stack, stack > 1 { parts.append("\(stack) items") }
    return parts.joined(separator: ", ")
  }

  var length: String? {
    kind != "image" && duration > 0 ? Duration.seconds(duration).formatted(.time(pattern: .minuteSecond)) : nil
  }
}

/// How the gallery lays out its tiles and what they show.
struct GridOptions: View {
  private var sizing = GridSizing()
  @Environment(\.horizontalSizeClass) private var sizeClass
  /// The gallery's own list, whose days, runs and upscales have choices too.
  private let query: Binding<GalleryQuery>?

  init(query: Binding<GalleryQuery>? = nil) { self.query = query }

  /// Lists of other things are always squares.
  private var arrangement: TileArrangement { query == nil ? .grid : sizing.arrangement }

  var body: some View {
    if query != nil {
      Picker("Layout", selection: sizing.$arrangement) {
        ForEach(TileArrangement.allCases) { Label($0.title, systemImage: $0.symbol) }
      }
      .pickerStyle(.inline)
    }
    if arrangement != .feed {
      ControlGroup {
        Button("Larger Tiles", systemImage: "plus.magnifyingglass") { sizing.step(-1, as: arrangement, compact: sizeClass == .compact) }
        Button("Smaller Tiles", systemImage: "minus.magnifyingglass") { sizing.step(1, as: arrangement, compact: sizeClass == .compact) }
      }
    }
    Section { GridShows(query: query) }
  }
}

/// What the gallery's tiles show.
struct GridShows: View {
  @AppStorage("grid.whole") private var whole = false
  private var sizing = GridSizing()
  @Environment(Session.self) private var session
  private let query: Binding<GalleryQuery>?

  init(query: Binding<GalleryQuery>?) { self.query = query }

  private var arrangement: TileArrangement { query == nil ? .grid : sizing.arrangement }

  var body: some View {
    let preferences = session.catalogue.preferences
    Group {
      if arrangement == .grid { Toggle("Whole Pictures", isOn: $whole) }
      if query != nil {
        Toggle("Compact Days", isOn: Binding { preferences?.compactDays == true } set: { save(StorePreferencesInput(compactDays: $0)) })
        if shows { Toggle("Actions", isOn: Binding { preferences?.tileActions != .never } set: { save(StorePreferencesInput(tileActions: $0 ? .always : .never)) }) }
      }
      Toggle("Badges", isOn: Binding { preferences?.tileBadges != .never } set: { save(StorePreferencesInput(tileBadges: $0 ? .always : .never)) })
      if query?.wrappedValue.kind != .audio {
        Toggle("Captions", isOn: Binding { preferences?.tileCaptions != .never } set: { save(StorePreferencesInput(tileCaptions: $0 ? .always : .never)) })
      }
      if let query {
        Toggle(
          "Differences",
          isOn: Binding { preferences?.tileDifferences == .always } set: { save(StorePreferencesInput(tileDifferences: $0 ? .always : .never)) })
        if query.wrappedValue.kind == .image { Toggle("Upscales as Items", isOn: query.upscales) }
      }
    }
  }

  /// Whether tiles have actions to show: in Feed, and under the pointer on the Mac.
  private var shows: Bool {
    #if os(macOS)
      true
    #else
      arrangement == .feed
    #endif
  }

  private func save(_ change: StorePreferencesInput) { session.catalogue.save(change) }
}

/// How the gallery's tiles are laid out and how many go across, kept on this device. Default and Grid each keep their own.
struct GridSizing: DynamicProperty {
  @AppStorage("grid.arrangement") var arrangement = TileArrangement.masonry
  @AppStorage("grid.columns") private var squares = 0
  @AppStorage("grid.masonry") private var masonry = 0

  /// The columns chosen, or none for as many as suit the width.
  var chosen: Int {
    get { kept(arrangement) }
    nonmutating set { choose(newValue, as: arrangement) }
  }

  private func kept(_ arrangement: TileArrangement) -> Int { arrangement == .masonry ? masonry : squares }

  private func choose(_ columns: Int, as arrangement: TileArrangement) {
    switch arrangement {
    case .masonry: masonry = columns
    case .grid: squares = columns
    case .feed: break
    }
  }

  func columns(in width: Double, as given: TileArrangement? = nil) -> Int {
    let arrangement = given ?? arrangement
    guard arrangement != .feed else { return 1 }
    let chosen = kept(arrangement)
    if chosen > 0 { return chosen }
    return Self.clamp(arrangement == .masonry ? max(2, Int(width / 230)) : max(3, Int(width / 180)))
  }

  func step(_ by: Int, as given: TileArrangement? = nil, compact: Bool) {
    let arrangement = given ?? arrangement
    let usual = arrangement == .masonry ? (compact ? 2 : 4) : (compact ? 3 : 6)
    let now = kept(arrangement)
    choose(Self.clamp((now == 0 ? usual : now) + by), as: arrangement)
  }

  static func clamp(_ columns: Int) -> Int { min(max(columns, 1), 12) }
}
