import Observation
import StudioKit

/// A list Studio sends a page at a time.
@Observable
final class Pages<Item> {
  private(set) var items: [Item] = []
  private(set) var loading = true
  private(set) var more = false
  private(set) var failure: String?

  @ObservationIgnored private var cursor: String?
  @ObservationIgnored private var read: (String?) async throws -> (items: [Item], next: String?) = { _ in ([], nil) }

  /// Reads the first page again, keeping what shows until it arrives.
  func load(_ read: @escaping (String?) async throws -> (items: [Item], next: String?)) async {
    self.read = read
    loading = true
    await fetch(after: nil)
    loading = false
  }

  func next() async { if more { await fetch(after: cursor) } }

  func remove(where gone: (Item) -> Bool) { items.removeAll(where: gone) }

  func restore(_ items: [Item]) { self.items = items }

  private func fetch(after: String?) async {
    do {
      let page = try await read(after)
      guard !Task.isCancelled, after == nil || after == cursor else { return }
      items = after == nil ? page.items : items + page.items
      cursor = page.next.flatMap { $0.isEmpty ? nil : $0 }
      more = cursor != nil
      failure = nil
    } catch {
      if !Task.isCancelled { failure = error.localizedDescription }
      more = false
    }
  }
}
