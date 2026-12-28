import StudioKit
import SwiftUI

/// Thumbnails under the item in view: the list it was opened from, its run or its versions, as last chosen.
struct ViewerStrip: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  let item: StoreMedia
  /// The list the viewer was opened from.
  let results: MediaList
  /// Shows another item, among the list it was picked from.
  let pick: (Int, GalleryQuery) -> Void

  @AppStorage("viewer.strip.source") private var chosen = Source.results
  @State private var family = Family()
  @State private var marked = Marked()

  static let side = 48.0
  /// The room it takes under an item, with the space around it.
  static let height = side + 20

  enum Source: String, CaseIterable, Identifiable {
    case results, run, versions

    var id: Self { self }
    var title: String { rawValue.capitalized }

    var symbol: String {
      switch self {
      case .results: "square.grid.2x2"
      case .run: "square.stack.3d.up"
      case .versions: "arrow.triangle.branch"
      }
    }
  }

  private struct Reading: Equatable {
    let item: Int
    let set: Int?
  }

  var body: some View {
    // The last item's run and versions stay until this one's come, and show only while they hold it.
    let run = family.run.contains { $0.id == item.id } ? family.run : []
    let versions = family.versions.contains { $0.id == item.id } ? family.versions : []
    let working = session.queue.working(on: Set(versions.map(\.id)).union([item.id]))
    let sources = Source.allCases.filter { source in
      switch source {
      case .results: results.items.count > 1
      case .run: run.count > 1
      case .versions: versions.count + working.count > 1
      }
    }
    let source = sources.contains(chosen) ? chosen : sources.first ?? .results
    let ids =
      switch source {
      case .results: results.items.map { $0.id }
      case .run: run.map { $0.id }
      case .versions: versions.reversed().map { $0.id }
      }
    HStack(spacing: 4) {
      StripRow(
        ids: ids, marked: marked, working: source == .versions ? working : [],
        find: { source == .results ? results.item($0) : family.item($0) },
        reached: { if source == .results { results.reached($0) } }, pick: { choose($0, from: source) }, open: { router.show(job: $0, in: session.queue) })
        .equatable()
      if sources.count > 1 || comparison != nil { menu(sources, source) }
    }
    .padding(6)
    .glassEffect(.regular, in: .rect(cornerRadius: 14))
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Thumbnails")
    .task(id: Reading(item: item.id, set: item.setId)) { await read() }
    .onChange(of: item.id, initial: true) { marked.id = item.id }
    .onStudioEvent { family.follow($0) }
  }

  private var comparison: Int? { session.has(plugin: "compare") ? item.comparisonId : nil }

  private func menu(_ sources: [Source], _ source: Source) -> some View {
    Menu {
      Picker("Show", selection: $chosen) {
        ForEach(sources) { Label($0.title, systemImage: $0.symbol).tag($0) }
      }
      .pickerStyle(.inline)
      if let comparison {
        Button("Compare", systemImage: "square.split.2x1") { router.open(.comparison(comparison)) }
      }
    } label: {
      Label(source.title, systemImage: source.symbol).labelStyle(.iconOnly).frame(width: 44, height: Self.side).contentShape(.rect)
    }
    .menuStyle(.button)
    .buttonStyle(.plain)
    .menuIndicator(.hidden)
    .accessibilityLabel("Show: \(source.title)")
    .help("Show")
  }

  private func choose(_ id: Int, from source: Source) {
    guard source != .results else { return pick(id, results.query) }
    let items = source == .run ? family.run : family.versions.reversed()
    guard let at = items.firstIndex(where: { $0.id == id }) else { return }
    var among = GalleryQuery()
    among.ids = items[max(0, at - 50)..<min(items.count, at + 50)].map(\.id)
    session.list(among).seed(items)
    pick(id, among)
  }

  /// Reads the item's run and versions once the pages stop turning, and only for an item outside the ones read.
  private func read() async {
    guard (try? await Task.sleep(for: .milliseconds(400))) != nil else { return }
    if !family.versions.contains(where: { $0.id == item.id }) {
      let found = (try? await session.send(API.getMediaVersions(id: item.id))) ?? [item]
      guard !Task.isCancelled else { return }
      family.versions = found
    }
    guard let set = item.setId else { return family.run = [] }
    guard !family.run.contains(where: { $0.id == item.id }) else { return }
    var query = GalleryQuery(kind: GalleryQuery.Kind(rawValue: item.kind) ?? .image)
    query.view = .run(id: set, name: "")
    var found: [StoreMedia] = []
    var cursor: String?
    repeat {
      guard let page = try? await session.send(query.page(after: cursor, limit: 100)), !Task.isCancelled else { return }
      found += page.items
      cursor = page.nextCursor
    } while cursor?.isEmpty == false
    family.run = found
  }
}

/// The run and versions last read, kept right as Studio's events arrive.
@Observable
private final class Family {
  var run: [StoreMedia] = []
  /// Oldest first, as Studio lists them.
  var versions: [StoreMedia] = []

  func item(_ id: Int) -> StoreMedia? { run.first { $0.id == id } ?? versions.first { $0.id == id } }

  func follow(_ event: StudioEvent) {
    switch event {
    case .mediaCreated(let made):
      if let set = made.setId, run.first?.setId == set, !run.contains(where: { $0.id == made.id }) { run.insert(made, at: 0) }
      if let parent = made.parentId, versions.contains(where: { $0.id == parent }), !versions.contains(where: { $0.id == made.id }) {
        versions.append(made)
      }
    case .mediaUpdated(let changed), .mediaMarked(let changed), .mediaVerdict(let changed):
      if let at = run.firstIndex(where: { $0.id == changed.id }) { run[at] = changed }
      if let at = versions.firstIndex(where: { $0.id == changed.id }) { versions[at] = changed }
    case .mediaDeleted(let gone): drop([gone.id])
    case .galleryPurged(let gone): drop(Set(gone.ids))
    default: break
    }
  }

  private func drop(_ ids: Set<Int>) {
    if run.contains(where: { ids.contains($0.id) }) { run.removeAll { ids.contains($0.id) } }
    if versions.contains(where: { ids.contains($0.id) }) { versions.removeAll { ids.contains($0.id) } }
  }
}

/// The item in view, watched only by the thumbnails, so turning a page leaves their row as it is.
@Observable
private final class Marked {
  var id = 0
}

/// The thumbnails themselves, in one row centred on the item in view.
private struct StripRow: View, Equatable {
  let ids: [Int]
  let marked: Marked
  let working: [QueuedJob]
  let find: (Int) -> StoreMedia?
  let reached: (Int) -> Void
  let pick: (Int) -> Void
  let open: (Int) -> Void

  nonisolated static func == (a: Self, b: Self) -> Bool { a.ids == b.ids && a.working.elementsEqual(b.working, by: ===) }

  var body: some View {
    ScrollViewReader { reader in
      ScrollView(.horizontal) {
        LazyHStack(spacing: 4) {
          ForEach(working) { entry in StripJob(entry: entry) { open(entry.id) } }
          ForEach(ids, id: \.self) { id in
            StripThumb(id: id, marked: marked, find: find) { pick(id) }
              .onAppear { reached(id) }
          }
        }
      }
      .scrollIndicators(.hidden)
      .defaultScrollAnchor(.center, for: .alignment)
      .clipShape(.rect(cornerRadius: 8))
      .background { Following(marked: marked, first: ids.first, reader: reader) }
    }
    .frame(height: ViewerStrip.side)
  }
}

/// Keeps the item in view centred.
private struct Following: View {
  @Environment(\.accessibilityReduceMotion) private var calm
  let marked: Marked
  let first: Int?
  let reader: ScrollViewProxy

  var body: some View {
    Color.clear
      .onChange(of: marked.id) { withAnimation(calm ? nil : .snappy) { reader.scrollTo(marked.id, anchor: .center) } }
      .onChange(of: first, initial: true) { reader.scrollTo(marked.id, anchor: .center) }
  }
}

private struct StripThumb: View {
  let id: Int
  let marked: Marked
  let find: (Int) -> StoreMedia?
  let pick: () -> Void

  var body: some View { if let item = find(id) { thumb(item, current: marked.id == id) } }

  private func thumb(_ item: StoreMedia, current: Bool) -> some View {
    Button(action: pick) {
      ZStack {
        if item.kind == "audio" {
          Image(systemName: "waveform").frame(width: ViewerStrip.side, height: ViewerStrip.side).background(.quaternary)
        } else {
          MediaImage(id: item.shown.id, hash: item.thumbhash, size: CGSize(width: ViewerStrip.side, height: ViewerStrip.side))
        }
      }
      .clipShape(.rect(cornerRadius: 8))
      .overlay {
        if current { RoundedRectangle(cornerRadius: 8).strokeBorder(.tint, lineWidth: 3) }
      }
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityLabel(item.label)
    .accessibilityAddTraits(current ? .isSelected : [])
  }
}

/// A version still being made, or one that failed.
private struct StripJob: View {
  let entry: QueuedJob
  let open: () -> Void

  var body: some View {
    Button(action: open) {
      ZStack {
        if entry.failed {
          Image(systemName: "exclamationmark.circle").foregroundStyle(.red)
        } else {
          ProgressView().controlSize(.small)
        }
      }
      .frame(width: ViewerStrip.side, height: ViewerStrip.side)
      .background(.quaternary, in: .rect(cornerRadius: 8))
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityLabel(entry.failed ? "Failed Version" : "Version in Progress")
    .help(entry.failed ? "Failed Version" : "Version in Progress")
  }
}
