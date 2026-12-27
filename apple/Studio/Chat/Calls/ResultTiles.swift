import StudioKit
import SwiftUI

extension EnvironmentValues {
  /// The chat whose messages these are.
  @Entry var chatThread: ChatThread?
}

/// A made or found item: its picture, which opens the viewer among its neighbours and holds its menu.
struct ResultTile: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.zoomSpace) private var space
  @Environment(ThreadSheets.self) private var sheets
  let item: ChatItem
  let kind: String
  let size: CGSize
  let among: () -> [Int]
  /// The one its card's actions are for, among several.
  var chosen = false
  var choose: () -> Void = {}
  @FocusState private var focused: Bool

  var body: some View {
    if let media = item.media {
      Button(action: open) { MediaTile(item: media, size: size).equatable() }
        .buttonStyle(.plain)
        .clipShape(.rect(cornerRadius: 8))
        .opacity(item.gone ? 0.3 : media.disliked ? 0.5 : 1)
        .disabled(item.gone)
        .opensViewer(media.id, in: space)
        .overlay { if chosen { RoundedRectangle(cornerRadius: 8).strokeBorder(.tint, lineWidth: 2) } }
        .onHover { if $0 { choose() } }
        .contextMenu {
          ItemMenu(item: media, delete: { sheets.deletingItem = media.id }, without: ItemMenuRows.inChat) {} making: { NewCharacterButton(item: media) }
        }
        .focusable()
        .focused($focused)
        .onChange(of: focused) { if focused { choose() } }
        .onChange(of: sheets.focusing) {
          if sheets.focusing == media.id { focused = true }
        }
        .onKeyPress(keys: [.return, .space]) { _ in
          open()
          return .handled
        }
        .onKeyPress("f") { rate(media, .star) }
        .onKeyPress("d") { rate(media, .hide) }
        .onDrag { MediaFile(item: media, client: session.account.client).provider }
    } else {
      Button(action: open) {
        MediaImage(id: item.id, size: size)
          .accessibilityLabel(kind.capitalized)
      }
      .buttonStyle(.plain)
      .clipShape(.rect(cornerRadius: 8))
      .opacity(item.gone ? 0.3 : 1)
      .disabled(item.gone)
    }
  }

  private func rate(_ item: StoreMedia, _ rating: GalleryQuery.Rating) -> KeyPress.Result {
    session.rate(item, rating)
    return .handled
  }

  private func open() {
    choose()
    router.open(.item(ItemRoute(id: item.id, ids: Self.window(among(), around: item.id))))
  }

  /// As many neighbours as the viewer reads at once, with the item among them.
  static func window(_ ids: [Int], around id: Int) -> [Int] {
    guard let at = ids.firstIndex(of: id) else { return [id] }
    let start = max(0, min(at - 50, ids.count - 100))
    return Array(ids[start..<min(start + 100, ids.count)])
  }
}

/// Makes a character from a picture the chat made, which can then stay in the chat.
struct NewCharacterButton: View {
  @Environment(ThreadSheets.self) private var sheets
  let item: StoreMedia

  var body: some View {
    if item.kind == "image" {
      Button("New Character…", systemImage: "person.crop.circle.badge.plus") { sheets.castingFrom = item.id }
    }
  }
}

/// Studio's pictures by ID: those a message carries, or a reply shows in its words.
struct PictureRow: View {
  @Environment(ChatStore.self) private var store
  let ids: [Int]
  let side: Double
  var trailing = false

  var body: some View {
    FlowLayout(spacing: 4, trailing: trailing) {
      ForEach(ids, id: \.self) { id in
        ResultTile(item: store.work.item(id), kind: "image", size: CGSize(width: side, height: side), among: { ids })
      }
    }
  }
}

/// A result still to come: its picture so far, how it is going, and Stop.
struct PendingTile: View {
  @Environment(ChatStore.self) private var store
  @Environment(Router.self) private var router
  @Environment(Session.self) private var session
  @Environment(\.displayScale) private var scale
  let job: ChatJob
  let index: Int
  let size: CGSize

  var body: some View {
    if let value = job.job {
      let words = Self.status(value)
      let line = value.status == "failed" ? value.reason : value.title
      ZStack {
        Rectangle().fill(.quaternary)
        if let preview = job.previews[index] {
          Image(decorative: preview, scale: scale).resizable().scaledToFill().frame(width: size.width, height: size.height)
        }
      }
      .frame(width: size.width, height: size.height)
      .overlay(alignment: .topLeading) {
        Text(words)
          .font(.caption2.weight(.medium)).monospacedDigit().lineLimit(1)
          .foregroundStyle(value.status == "failed" ? AnyShapeStyle(.red) : AnyShapeStyle(.primary))
          .padding(.horizontal, 7).padding(.vertical, 3)
          .background(.regularMaterial, in: .capsule)
          .padding(6)
          .padding(.trailing, job.stoppable ? 30 : 0)
      }
      .overlay(alignment: .topTrailing) {
        if job.stoppable {
          Button("Stop", systemImage: "stop.circle.fill") { store.work.stop(job) }
            .labelStyle(.iconOnly).font(.title3).symbolRenderingMode(.hierarchical)
            .frame(width: 36, height: 32).contentShape(.rect).buttonStyle(.plain)
        }
      }
      .overlay(alignment: .bottomLeading) {
        if let line {
          Text(line).font(.caption2).lineLimit(value.status == "failed" ? 3 : 1).padding(6)
            .foregroundStyle(value.status == "failed" ? .primary : .secondary)
        }
      }
      .overlay(alignment: .bottom) {
        if value.status == "running", value.progress > 0 {
          ProgressView(value: Double(value.progress), total: 100).progressViewStyle(.linear)
        }
      }
      .clipShape(.rect(cornerRadius: 8))
      .contentShape(.rect)
      .onTapGesture { show(value) }
      .contextMenu {
        if job.stoppable { Button("Stop", systemImage: "stop.fill", role: .destructive) { store.work.stop(job) } }
        Button("Show in Activity", systemImage: "list.bullet.rectangle") { show(value) }
      }
      .accessibilityElement(children: .ignore)
      .accessibilityLabel([words, line ?? ""].filter { !$0.isEmpty }.joined(separator: ", "))
      .accessibilityAddTraits(.isButton)
      .accessibilityAction { show(value) }
      .accessibilityActions { if job.stoppable { Button("Stop") { store.work.stop(job) } } }
    } else if !job.gone {
      RoundedRectangle(cornerRadius: 8).fill(.quaternary).frame(width: size.width, height: size.height)
    }
  }

  /// Opens the job in Activity, or Activity alone once the job has left it.
  private func show(_ job: StoreJob) {
    session.queue.opening = session.queue[job.id]?.id
    router.sheet = .activity
  }

  static func status(_ job: StoreJob) -> String {
    let waiting = job.waiting.flatMap { $0.isEmpty ? nil : $0 }
    switch job.status {
    case "failed": return job.retryAt != nil ? "Retrying…" : "Failed"
    case "cancelled": return "Stopped"
    case "cancelling": return "Stopping"
    case "running":
      return job.progress >= 100 ? "Finishing" : job.progress > 0 ? "\(job.progress)%" : waiting ?? "Starting…"
    default:
      guard let line = job.line, line > 0 else { return waiting ?? "Waiting" }
      return "\(waiting ?? "Waiting") · \(line) in Line"
    }
  }
}

/// What a call made or is making, as tiles of one height that wrap, and what was started from them.
struct ResultGrid: View {
  @Environment(ChatStore.self) private var store
  @Environment(\.chatThread) private var thread
  @Environment(\.messageWidth) private var messageWidth
  let items: [CallOutcome.Item]
  let jobs: [ChatJob]
  let aspect: String
  let chosen: Int?
  let choose: (Int) -> Void

  @State private var all = false
  private static let first = 24

  /// The room inside the card.
  private var width: Double { messageWidth - 24 }
  private var height: Double { messageWidth < 500 ? 120 : 160 }

  var body: some View {
    let tiles = tiles
    let shown = all ? tiles[...] : tiles.prefix(Self.first)
    VStack(alignment: .leading, spacing: 6) {
      let sizes = Self.sizes(shown.map(ratio), width: width, height: height)
      FlowLayout(spacing: Self.gap) {
        ForEach(Array(zip(shown, sizes)), id: \.0.id) { tile, size in
          switch tile.kind {
          case .made(let item):
            ResultTile(item: store.work.item(item.id), kind: item.kind, size: size, among: { among(tiles) }, chosen: chosen == item.id, choose: { choose(item.id) })
          case .pending(let job, let index): PendingTile(job: job, index: index, size: size)
          }
        }
      }
      if tiles.count > Self.first {
        Button(all ? "Show Less" : "Show All \(tiles.count)") { all.toggle() }.font(.footnote)
      }
    }
  }

  private struct Tile: Identifiable {
    enum Kind { case made(CallOutcome.Item), pending(ChatJob, Int) }
    let id: String
    let kind: Kind
  }

  private var tiles: [Tile] {
    var tiles = items.map { Tile(id: "\($0.id)", kind: .made($0)) }
    var seen = Set(items.map(\.id))
    var queue = jobs
    var known = Set(jobs.map(\.id))
    var at = 0
    // What was started from these items joins them, and what was started from that.
    func follow(_ id: Int) {
      for next in store.work.started[id] ?? [] where known.insert(next).inserted { queue.append(store.work.job(next)) }
    }
    items.forEach { follow($0.id) }
    while at < queue.count {
      let job = queue[at]
      at += 1
      if job.job?.status == "done" {
        for item in job.results where seen.insert(item.id).inserted {
          tiles.append(Tile(id: "\(item.id)", kind: .made(item)))
          follow(item.id)
        }
      } else {
        for index in 0..<Self.count(job) { tiles.append(Tile(id: "job \(job.id) \(index)", kind: .pending(job, index))) }
      }
    }
    return tiles
  }

  /// A place for each picture a run is to make; one for a clip, or a run that ended without any.
  private static func count(_ job: ChatJob) -> Int {
    guard let value = job.job, value.kind != "video", value.status == "queued" || value.status == "running" else { return 1 }
    return max(1, value.requestSummary?.count ?? 1)
  }

  private func among(_ tiles: [Tile]) -> [Int] {
    let own = tiles.compactMap { if case .made(let item) = $0.kind { item.id } else { nil } }
    return Set((thread?.results ?? []) + own).sorted()
  }

  private static let gap = 4.0

  /// Tiles in rows about as high as asked, each full row shrunk a little to fill the width.
  static func sizes(_ ratios: [Double], width: Double, height: Double) -> [CGSize] {
    var sizes: [CGSize] = []
    var row: [Double] = []
    func close(_ height: Double) {
      sizes += row.map { CGSize(width: ($0 * height).rounded(.down), height: height.rounded(.down)) }
      row = []
    }
    for ratio in ratios.map({ min(max($0, 0.4), 2.4) }) {
      let fits = (width - gap * Double(row.count)) / (row.reduce(0, +) + ratio)
      if fits < height * 0.7, !row.isEmpty { close(height) }
      row.append(ratio)
      let full = (width - gap * Double(row.count - 1)) / row.reduce(0, +)
      if full <= height { close(full) }
    }
    close(height)
    return sizes
  }

  private func ratio(_ tile: Tile) -> Double {
    switch tile.kind {
    case .made(let item): item.ratio
    case .pending(let job, _): ratio(job)
    }
  }

  private func ratio(_ job: ChatJob) -> Double {
    let words = job.job?.requestSummary?.aspectRatio ?? job.job?.requestSummary?.size ?? aspect
    let sides = words.split { $0 == ":" || $0 == "x" }.compactMap { Double($0) }
    return sides.count == 2 && sides[1] > 0 ? sides[0] / sides[1] : 1
  }
}
