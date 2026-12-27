import StudioKit
import SwiftUI

/// Items as a grid of tiles, headed by day where they are in that order.
struct MediaGrid: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.zoomSpace) private var space
  @Environment(\.displayScale) private var scale
  @AppStorage("grid.columns") private var chosen = 0

  let list: MediaList
  @Binding var selection: Set<Int>?
  let delete: (Int) -> Void

  @State private var width = 0.0
  @State private var pinched: Int?
  @State private var ahead: Task<Void, Never>?

  private let gap = 2.0

  private var columns: Int { GridOptions.columns(chosen, width: width) }

  private var side: Double {
    ((width - gap * Double(columns - 1)) / Double(columns) * scale).rounded(.down) / scale
  }

  var body: some View {
    // Measured around the scroll view, which is only as wide as what it holds.
    GeometryReader { space in
      ScrollViewReader { scroll in
        grid
          .onChange(of: space.size.width, initial: true) { width = space.size.width }
          .onChange(of: list.focus) { if let focus = list.focus { scroll.scrollTo(focus) } }
      }
    }
  }

  private var grid: some View {
    ScrollView {
      if width > 0 {
        LazyVGrid(columns: Array(repeating: GridItem(.fixed(side), spacing: gap), count: columns), spacing: gap) {
          if list.query.byDay {
            ForEach(list.days) { day in
              Section { tiles(day.items) } header: { DayHeading(day: day.id) }
            }
          } else {
            tiles(list.items)
          }
        }
      }
    }
    .frame(maxWidth: .infinity)
    .accessibilityIdentifier("gallery")
    .simultaneousGesture(pinch)
    .onDisappear { ahead?.cancel() }
  }

  private func tiles(_ items: [StoreMedia]) -> some View {
    ForEach(items) { item in
      tile(item)
        .onAppear {
          list.reached(item.id)
          if let index = list.index(of: item.id), index % (columns * 4) == 0 { prefetch(after: index) }
        }
    }
  }

  private func tile(_ item: StoreMedia) -> some View {
    Button { open(item) } label: {
      MediaTile(item: item, size: CGSize(width: side, height: side), selected: selection.map { $0.contains(item.id) })
        .equatable()
    }
    .buttonStyle(.plain)
    .opensViewer(item.id, in: space)
    .contextMenu {
      ItemMenu(item: item, delete: { delete(item.id) }) {
        Button("Select", systemImage: "checkmark.circle") { selection = [item.id] }
      } making: {
      }
    }
    .draggable(MediaFile(item: item, client: session.account.client))
  }

  private func open(_ item: StoreMedia) {
    if selection != nil {
      if selection!.remove(item.id) == nil { selection!.insert(item.id) }
    } else {
      router.open(.item(ItemRoute(id: item.id, among: list.query)))
    }
  }

  /// Decodes the next few rows before they scroll in.
  private func prefetch(after index: Int) {
    let size = CGSize(width: side * scale, height: side * scale)
    let next = list.items[min(index + columns * 4, list.items.count)..<min(index + columns * 12, list.items.count)]
    let requests = next.map { ImageRequest(media: $0.shown.id, .thumb, pixels: size) }
    ahead?.cancel()
    ahead = Task { await session.account.images.prefetch(requests) }
  }

  private var pinch: some Gesture {
    MagnifyGesture()
      .onChanged { value in
        let start = pinched ?? columns
        pinched = start
        let next = GridOptions.clamp(Int((Double(start) / value.magnification).rounded()))
        if next != columns { withAnimation(.snappy) { chosen = next } }
      }
      .onEnded { _ in pinched = nil }
  }
}

private struct DayHeading: View {
  let day: Date

  var body: some View {
    Text(label)
      .font(.headline)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(.horizontal, 12)
      .padding(.top, 16)
      .padding(.bottom, 6)
      .accessibilityAddTraits(.isHeader)
  }

  private var label: String {
    if Calendar.current.isDateInToday(day) { return "Today" }
    if Calendar.current.isDateInYesterday(day) { return "Yesterday" }
    let thisYear = Calendar.current.isDate(day, equalTo: .now, toGranularity: .year)
    return day.formatted(thisYear ? .dateTime.weekday(.wide).day().month(.wide) : .dateTime.day().month(.wide).year())
  }
}

/// How large the grid's tiles are, kept on this device.
struct GridOptions: View {
  @AppStorage("grid.columns") private var chosen = 0
  @Environment(\.horizontalSizeClass) private var sizeClass

  var body: some View {
    ControlGroup {
      Button("Larger Tiles", systemImage: "plus.magnifyingglass") { step(-1) }
      Button("Smaller Tiles", systemImage: "minus.magnifyingglass") { step(1) }
    }
  }

  private func step(_ by: Int) {
    let now = chosen == 0 ? (sizeClass == .compact ? 3 : 6) : chosen
    withAnimation(.snappy) { chosen = Self.clamp(now + by) }
  }

  static func clamp(_ columns: Int) -> Int { min(max(columns, 1), 12) }

  /// The columns chosen, or as many as leave each tile a comfortable size.
  static func columns(_ chosen: Int, width: Double) -> Int {
    chosen > 0 ? chosen : clamp(max(3, Int(width / 180)))
  }
}
