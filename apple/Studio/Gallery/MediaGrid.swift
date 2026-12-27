import StudioKit
import SwiftUI

/// Items as a grid of tiles, headed by day where they are in that order. The tiles are the system's own
/// collection view's, which reuses them as they scroll: SwiftUI's lazy grid takes longer than a frame to make a row.
struct MediaGrid: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.zoomSpace) private var zoom
  @AppStorage("grid.columns") private var chosen = 0
  @AppStorage("grid.whole") private var whole = false

  let list: MediaList
  @Binding var selection: Set<Int>?
  let delete: (Int) -> Void

  /// Where the tile being opened, or closed back into, is.
  @State private var place: (id: Int, frame: CGRect)?

  private var captions: Bool { session.catalogue.preferences?.tileCaptions != .never }
  private var differences: Bool { session.catalogue.preferences?.tileDifferences == .always }
  private var compact: Bool { session.catalogue.preferences?.compactDays == true }

  var body: some View {
    GeometryReader { space in
      ZStack(alignment: .topLeading) {
        CollectionGrid(
          sections: sections, shape: GridShape(list: ObjectIdentifier(list), order: list.order, compact: compact),
          list: list, session: session, columns: GridOptions.columns(chosen, width: space.size.width),
          insets: space.safeAreaInsets,
          look: TileLook(notes: list.notes, badges: session.catalogue.preferences?.tileBadges != .never, whole: whole,
            unviewed: session.catalogue.preferences?.tileBadges != .never),
          selection: $selection, resize: { chosen = $0 }, place: { place = $0 },
          open: { router.open(list.query.whole(of: $0) ?? .item(ItemRoute(id: $0.id, among: list.query))) }, menu: menu, delete: delete)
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

  private var sections: [GridSection] {
    let listed =
      list.query.byDay && !compact
      ? list.days.map { GridSection(heading: .day($0.id), items: $0.items) }
      : [GridSection(heading: nil, items: list.similar.isEmpty ? list.items : list.items.dropLast(list.similar.count))]
    return list.similar.isEmpty ? listed : listed + [GridSection(heading: .similar, items: list.similar)]
  }

  private func menu(_ item: StoreMedia) -> [MenuGroup] {
    ItemMenuRows(item: item, session: session, among: list.query, delete: { delete(item.id) })
      .groups(opening: [.button("Select", "checkmark.circle") { selection = (selection ?? []).union([item.id]) }])
  }
}

/// What the grid's sections were made of: the same shape holds the same items in the same places.
struct GridShape: Equatable {
  let list: ObjectIdentifier
  let order: Int
  let compact: Bool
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

  static let gap = 2.0
  static let height = 44.0
}

/// Fills a tile with its item's picture: one in memory at once, else its ThumbHash until it arrives.
final class TilePicture {
  private var loading: Task<Void, Never>?
  private var shown: (id: Int, request: ImageRequest)?

  private static let blurs = NSCache<NSString, CGImage>()

  func load(_ item: StoreMedia, pixels: Double, from images: ImagePipeline, show: @escaping (CGImage?) -> Void) {
    let id = item.shown.id
    let request = ImageRequest(media: id, .thumb, pixels: CGSize(width: pixels, height: pixels))
    guard shown?.request != request else { return }
    let same = shown?.id == id
    loading?.cancel()
    shown = (id, request)
    if let ready = images.cached(request) { return show(ready) }
    // A tile that only changed size keeps its picture until the sharper one comes.
    if !same { show(item.thumbhash.flatMap(Self.blur)) }
    loading = Task {
      if let image = try? await images.image(request), !Task.isCancelled {
        show(image)
        Meter.mark("first picture")
      }
    }
  }

  func clear() {
    loading?.cancel()
    shown = nil
  }

  private static func blur(_ hash: String) -> CGImage? {
    if let kept = blurs.object(forKey: hash as NSString) { return kept }
    guard let made = ThumbHash.image(hash) else { return nil }
    blurs.setObject(made, forKey: hash as NSString)
    return made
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

/// How large the grid's tiles are, kept on this device.
struct GridOptions: View {
  @AppStorage("grid.columns") private var chosen = 0
  @AppStorage("grid.whole") private var whole = false
  @Environment(\.horizontalSizeClass) private var sizeClass
  @Environment(Session.self) private var session
  @Binding var query: GalleryQuery

  var body: some View {
    let preferences = session.catalogue.preferences
    ControlGroup {
      Button("Larger Tiles", systemImage: "plus.magnifyingglass") { step(-1) }
      Button("Smaller Tiles", systemImage: "minus.magnifyingglass") { step(1) }
    }
    Section {
      Toggle("Whole Pictures", isOn: $whole)
      Toggle("Compact Days", isOn: Binding { preferences?.compactDays == true } set: { save(StorePreferencesInput(compactDays: $0)) })
      Toggle("Badges", isOn: Binding { preferences?.tileBadges != .never } set: { save(StorePreferencesInput(tileBadges: $0 ? .always : .never)) })
      if query.kind != .audio {
        Toggle("Captions", isOn: Binding { preferences?.tileCaptions != .never } set: { save(StorePreferencesInput(tileCaptions: $0 ? .always : .never)) })
      }
      Toggle(
        "Differences", isOn: Binding { preferences?.tileDifferences == .always } set: { save(StorePreferencesInput(tileDifferences: $0 ? .always : .never)) })
      if query.kind == .image { Toggle("Upscales as Items", isOn: $query.upscales) }
    }
  }

  private func save(_ change: StorePreferencesInput) { session.catalogue.save(change) }

  private func step(_ by: Int) {
    let now = chosen == 0 ? (sizeClass == .compact ? 3 : 6) : chosen
    chosen = Self.clamp(now + by)
  }

  static func clamp(_ columns: Int) -> Int { min(max(columns, 1), 12) }

  /// The columns chosen, or as many as leave each tile a comfortable size.
  static func columns(_ chosen: Int, width: Double) -> Int {
    chosen > 0 ? chosen : clamp(max(3, Int(width / 180)))
  }
}
