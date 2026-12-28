import StudioKit
import SwiftUI

/// A run under way or waiting, which stands first in the gallery until its last item takes its place.
struct PendingRun: Identifiable, Equatable {
  let group: Int
  /// Those running first, then those waiting, in Studio's line.
  let jobs: [QueuedJob]
  /// How many of its items are still to come.
  let left: Int
  /// Its shape in the grid.
  let tile: StoreMedia

  /// Negative, so it never matches an item's.
  var id: Int { -group }

  static func == (a: Self, b: Self) -> Bool { a.group == b.group && a.left == b.left && a.jobs.map(\.id) == b.jobs.map(\.id) }

  /// None for a run with nothing left to come, or one the gallery doesn't show: Dream's and upscales.
  init?(_ all: [QueuedJob]) {
    let jobs = all.filter { ($0.live || $0.queued) && $0.job.status != "cancelling" }
      .sorted { $0.live == $1.live ? $0.job.precedes($1.job) : $0.live }
    let left = jobs.reduce(0) { $0 + max(0, ($1.job.requestSummary?.count ?? 1) - $1.landed) }
    guard left > 0, let first = jobs.first?.job, first.origin != "dream", first.action != "upscale" else { return nil }
    (group, self.jobs, self.left) = (first.groupId, jobs, left)
    var tile = Self.blank
    (tile.id, tile.kind) = (-first.groupId, first.kind)
    let summary = first.requestSummary
    let sides = (summary?.size ?? summary?.aspectRatio ?? "").split { "x×:".contains($0) }.compactMap { Int($0) }
    if sides.count == 2, sides.allSatisfy({ $0 > 0 }) { (tile.width, tile.height) = (sides[0], sides[1]) }
    self.tile = tile
  }

  private static let blank: StoreMedia = {
    let empty = """
      {"caption":"","createdAt":0,"duration":0,"height":1,"id":0,"kind":"image","loraNames":{},"mime":"","model":"","modelName":"","notes":"",
      "origin":"","prompt":"","review":"","settings":{"loras":[],"references":[]},"tags":[],"title":"","verdict":"","width":1}
      """
    return try! JSONDecoder().decode(StoreMedia.self, from: Data(empty.utf8))
  }()
}

/// A run's tile: its picture as it forms, how far it is, and how many are to come.
struct RunTile: View {
  @Environment(Session.self) private var session
  let id: Int
  let corner: Double

  var body: some View {
    // The run last shown stays through its tile's way out.
    if let run = session.queue.pending.first(where: { $0.id == id }), let entry = run.jobs.first {
      let paused = session.queue.paused || session.queue.holds(entry.job)
      Rectangle()
        .fill(.quaternary)
        .overlay {
          if let image = entry.pictures[0] ?? entry.pictures.values.first {
            Color.clear.overlay { Image(decorative: image, scale: 1).resizable().scaledToFill() }.clipped()
          } else {
            Image(systemName: symbol(entry)).font(.title2).foregroundStyle(.secondary)
              .symbolEffect(.pulse, isActive: entry.live && !paused)
          }
        }
        .overlay(alignment: .bottom) {
          VStack(spacing: 4) {
            Text(entry.live ? "Making" : paused ? "Paused" : "Waiting").font(.caption2.weight(.semibold)).lineLimit(1)
            if entry.live { ProgressView(value: Double(min(100, max(0, entry.progress))), total: 100) }
          }
          .padding(8)
          .background(entry.pictures.isEmpty ? AnyShapeStyle(.clear) : AnyShapeStyle(.regularMaterial))
        }
        .overlay(alignment: .topTrailing) {
          if run.left > 1 { Text(run.left, format: .number).font(.caption2.weight(.semibold)).monospacedDigit().contentTransition(.numericText()).padding(8) }
        }
        .clipShape(.rect(cornerRadius: corner))
        .moves(with: entry.pictures.isEmpty)
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(entry.title)
        .accessibilityValue(
          [entry.live ? "Making, \(entry.progress) percent" : paused ? "Paused" : "Waiting", run.left > 1 ? "\(run.left) to Come" : ""]
            .filter { !$0.isEmpty }.joined(separator: ", "))
        .accessibilityAddTraits([.isButton, .updatesFrequently])
    } else {
      Rectangle().fill(.quaternary).clipShape(.rect(cornerRadius: corner))
    }
  }

  private func symbol(_ entry: QueuedJob) -> String {
    entry.live ? "sparkles" : entry.job.kind == "video" ? "film" : entry.job.kind == "audio" ? "waveform" : "photo"
  }
}
