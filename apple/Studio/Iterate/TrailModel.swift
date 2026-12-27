import Foundation
import Observation
import StudioKit

/// An open session's results, a few steps more than a screen shows at a time.
@Observable
final class TrailModel {
  let id: String
  private(set) var items: [StoreMedia] = []
  private(set) var seed: StoreMedia?
  private(set) var loaded = false
  private(set) var failure: String?

  @ObservationIgnored private let session: Session
  @ObservationIgnored private var cursor: String?
  @ObservationIgnored private var more: Task<Void, Never>?

  init(id: String, session: Session) {
    self.id = id
    self.session = session
  }

  var steps: [Step] {
    Step.all(listed: items, pending: session.iterate.pending, jobs: session.iterate.jobs, trail: id, seed: cursor == nil ? seed : nil)
  }

  func load() async {
    if seed == nil, let id = Trail.seed(of: id) { seed = try? await session.send(API.getMedia(id: id)) }
    do {
      let page = try await page(after: nil)
      let known = Set(page.items.map(\.id))
      // Older results already read stay, below the newest page read again.
      let oldest = page.items.last?.id ?? 0
      let older = page.nextCursor?.isEmpty == false ? items.filter { $0.id < oldest && !known.contains($0.id) } : []
      items = page.items + older
      if older.isEmpty { cursor = page.nextCursor.flatMap { $0.isEmpty ? nil : $0 } }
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
      items += page.items.filter { !known.contains($0.id) }
      self.cursor = page.nextCursor.flatMap { $0.isEmpty ? nil : $0 }
    }
  }

  private func page(after cursor: String?) async throws -> HttpapiMediaPage {
    try await session.send(API.getMedia(cursor: cursor, limit: "12", originRef: Trail.prefix + id, review: "any", verdict: "any"))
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
    if items.contains(where: { ids.contains($0.id) }) { items.removeAll { ids.contains($0.id) } }
  }
}
