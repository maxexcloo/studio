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
  @State private var readRun: [StoreMedia] = []
  /// Oldest first, as Studio lists them.
  @State private var readVersions: [StoreMedia] = []

  /// What was read, only while it holds the item in view, as the last item's stays until this one's comes.
  private var run: [StoreMedia] { holding(readRun) }
  private var versions: [StoreMedia] { holding(readVersions) }
  private func holding(_ items: [StoreMedia]) -> [StoreMedia] { items.contains { $0.id == item.id } ? items : [] }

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

  private struct Family: Equatable {
    let item: Int
    let set: Int?
  }

  var body: some View {
    let working = session.queue.working(on: Set(versions.map(\.id)).union([item.id]))
    let sources = Source.allCases.filter { $0 == .versions ? versions.count + working.count > 1 : items($0).count > 1 }
    let source = sources.contains(chosen) ? chosen : sources.first ?? .results
    HStack(spacing: 4) {
      StripRow(
        items: items(source), current: item.id, working: source == .versions ? working : [],
        reached: { if source == .results { results.reached($0) } }, pick: { choose($0, from: source) }, open: { router.show(job: $0, in: session.queue) })
      if sources.count > 1 || comparison != nil { menu(sources, source) }
    }
    .padding(6)
    .glassEffect(.regular, in: .rect(cornerRadius: 14))
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Thumbnails")
    .task(id: Family(item: item.id, set: item.setId)) { await read() }
    .onStudioEvent(follow)
  }

  private func follow(_ event: StudioEvent) {
    switch event {
    case .mediaCreated(let made):
      if let set = made.setId, readRun.first?.setId == set, !readRun.contains(where: { $0.id == made.id }) { readRun.insert(made, at: 0) }
      if let parent = made.parentId, readVersions.contains(where: { $0.id == parent }), !readVersions.contains(where: { $0.id == made.id }) {
        readVersions.append(made)
      }
    case .mediaUpdated(let changed), .mediaMarked(let changed), .mediaVerdict(let changed):
      if let at = readRun.firstIndex(where: { $0.id == changed.id }) { readRun[at] = changed }
      if let at = readVersions.firstIndex(where: { $0.id == changed.id }) { readVersions[at] = changed }
    case .mediaDeleted(let gone): drop([gone.id])
    case .galleryPurged(let gone): drop(Set(gone.ids))
    default: break
    }
  }

  private func drop(_ ids: Set<Int>) {
    readRun.removeAll { ids.contains($0.id) }
    readVersions.removeAll { ids.contains($0.id) }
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

  private func items(_ source: Source) -> [StoreMedia] {
    switch source {
    case .results: results.items
    case .run: run
    case .versions: versions.reversed()
    }
  }

  private func choose(_ id: Int, from source: Source) {
    guard source != .results else { return pick(id, results.query) }
    let items = items(source)
    guard let at = items.firstIndex(where: { $0.id == id }) else { return }
    var among = GalleryQuery()
    among.ids = items[max(0, at - 50)..<min(items.count, at + 50)].map(\.id)
    session.list(among).seed(items)
    pick(id, among)
  }

  /// Reads the item's run and versions once the pages stop turning, and only for an item outside the ones read.
  private func read() async {
    guard (try? await Task.sleep(for: .milliseconds(400))) != nil else { return }
    if !versions.contains(where: { $0.id == item.id }) {
      let found = (try? await session.send(API.getMediaVersions(id: item.id))) ?? [item]
      guard !Task.isCancelled else { return }
      readVersions = found
    }
    guard let set = item.setId else { return readRun = [] }
    guard !run.contains(where: { $0.id == item.id }) else { return }
    var query = GalleryQuery(kind: GalleryQuery.Kind(rawValue: item.kind) ?? .image)
    query.view = .run(id: set, name: "")
    var found: [StoreMedia] = []
    var cursor: String?
    repeat {
      guard let page = try? await session.send(query.page(after: cursor, limit: 100)), !Task.isCancelled else { return }
      found += page.items
      cursor = page.nextCursor
    } while cursor?.isEmpty == false
    readRun = found
  }
}

/// The thumbnails themselves, in one row centred on the item in view.
private struct StripRow: View {
  let items: [StoreMedia]
  let current: Int
  let working: [QueuedJob]
  let reached: (Int) -> Void
  let pick: (Int) -> Void
  let open: (Int) -> Void

  var body: some View {
    ScrollViewReader { reader in
      ScrollView(.horizontal) {
        LazyHStack(spacing: 4) {
          ForEach(working) { entry in StripJob(entry: entry) { open(entry.id) } }
          ForEach(items) { item in
            StripThumb(item: item, current: item.id == current) { pick(item.id) }
              .onAppear { reached(item.id) }
          }
        }
      }
      .scrollIndicators(.hidden)
      .defaultScrollAnchor(.center, for: .alignment)
      .clipShape(.rect(cornerRadius: 8))
      .onChange(of: current) { withAnimation(.snappy) { reader.scrollTo(current, anchor: .center) } }
      .onChange(of: items.first?.id, initial: true) { reader.scrollTo(current, anchor: .center) }
    }
    .frame(height: ViewerStrip.side)
  }
}

private struct StripThumb: View {
  let item: StoreMedia
  let current: Bool
  let pick: () -> Void

  var body: some View {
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
