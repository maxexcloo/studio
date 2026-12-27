import Foundation
import Observation
import StudioKit

/// An open session's results, a few steps more than a screen shows at a time.
@Observable
final class TrailModel {
  let id: String
  /// Its steps, newest last, arranged as they change rather than as they are drawn.
  private(set) var steps: [Step] = []
  /// Every result, in the steps' order, for the viewer to page through.
  @ObservationIgnored private(set) var ids: [Int] = []
  /// The prompt a change rewrites: the newest step's, or that of the one before steps that were
  /// varied, so varying again starts from the same prompt rather than from one of its variations.
  private(set) var latest = ""
  /// Whether the last change came in above, so the reader's place is measured from the end.
  private(set) var grewAbove = false
  @ObservationIgnored private var items: [StoreMedia] = [] { didSet { arrange() } }
  @ObservationIgnored private var seed: StoreMedia? { didSet { arrange() } }
  private(set) var loaded = false
  private(set) var failure: String?

  @ObservationIgnored private let session: Session
  @ObservationIgnored private var cursor: String?
  @ObservationIgnored private var more: Task<Void, Never>?

  init(id: String, session: Session) {
    self.id = id
    self.session = session
  }

  /// Joins what Studio lists with what is sent and being made.
  func arrange() {
    let store = session.iterate
    let next = Step.all(listed: items, pending: store.pending, jobs: store.jobs, trail: id, seed: cursor == nil ? seed : nil)
    guard next != steps else { return }
    let above = next.last == steps.last && next.count > steps.count
    if above != grewAbove { grewAbove = above }
    steps = next
    ids = next.flatMap { $0.items.map(\.id) }
    let written = next.filter { !$0.writing }
    let prompt = (written.last { !$0.varied } ?? written.last)?.prompt ?? ""
    if prompt != latest { latest = prompt }
  }

  func load() async {
    if seed == nil, let id = Trail.seed(of: id) { seed = try? await session.send(API.getMedia(id: id)) }
    do {
      let page = try await page(after: nil)
      let known = Set(page.items.map(\.id))
      // Older results already read stay, below the newest page read again.
      let oldest = page.items.last?.id ?? 0
      let older = page.nextCursor?.isEmpty == false ? items.filter { $0.id < oldest && !known.contains($0.id) } : []
      if older.isEmpty { cursor = page.nextCursor.flatMap { $0.isEmpty ? nil : $0 } }
      items = page.items + older
      failure = nil
      loaded = true
    } catch is CancellationError {
    } catch {
      if items.isEmpty { failure = error.localizedDescription }
    }
  }

  /// Loads older steps as the start of the session comes near.
  func reachedStart() {
    guard more == nil, let cursor else { return }
    more = Task {
      defer { more = nil }
      guard let page = try? await page(after: cursor), !Task.isCancelled else { return }
      let known = Set(items.map(\.id))
      self.cursor = page.nextCursor.flatMap { $0.isEmpty ? nil : $0 }
      items += page.items.filter { !known.contains($0.id) }
    }
  }

  private func page(after cursor: String?) async throws -> HttpapiMediaPage {
    try await session.send(API.getMedia(cursor: cursor, limit: "36", originRef: Trail.prefix + id, review: "any", verdict: "any"))
  }

  func receive(_ event: StudioEvent) {
    switch event {
    case .mediaCreated(let item):
      if item.originRef == Trail.prefix + id, !items.contains(where: { $0.id == item.id }) { items.insert(item, at: 0) }
    case .mediaUpdated(let item), .mediaMarked(let item), .mediaVerdict(let item):
      if let at = items.firstIndex(where: { $0.id == item.id }), items[at] != item { items[at] = item }
      if seed?.id == item.id { seed = item }
    case .mediaDeleted(let removed): remove([removed.id])
    case .galleryPurged(let removed): remove(Set(removed.ids))
    case .jobDone(let job):
      // Its results carry their set's title once it is done.
      if job.originRef == Trail.prefix + id { Task { await load() } }
    case .reset: Task { await load() }
    default: break
    }
  }

  private func remove(_ ids: Set<Int>) {
    // A step sent from here goes with the last of its pictures.
    for step in steps where !step.items.isEmpty && step.waiting.isEmpty && step.items.allSatisfy({ ids.contains($0.id) }) {
      session.iterate.drop(step)
    }
    if items.contains(where: { ids.contains($0.id) }) { items.removeAll { ids.contains($0.id) } }
  }
}
