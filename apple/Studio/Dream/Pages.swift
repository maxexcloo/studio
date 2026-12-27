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
  /// How many pages show, and of which list.
  @ObservationIgnored private var pages = 0
  @ObservationIgnored private var list = ""
  @ObservationIgnored private var read: (String?) async throws -> (items: [Item], next: String?) = { _ in ([], nil) }

  /// Reads as many pages again as the same list shows, keeping them until all have arrived.
  func load(_ list: String = "", _ read: @escaping (String?) async throws -> (items: [Item], next: String?)) async {
    let again = list == self.list && pages > 0
    // Changes come in runs, each of which cancels the last one's read.
    if again, (try? await Task.sleep(for: .milliseconds(300))) == nil { return }
    let wanted = again ? pages : 1
    (self.list, self.read) = (list, read)
    if !again { pages = 0 }
    loading = true
    do {
      var (all, next, count) = ([Item](), String?.none, 0)
      repeat {
        let page = try await read(next)
        try Task.checkCancellation()
        all += page.items
        next = page.next.flatMap { $0.isEmpty ? nil : $0 }
        count += 1
      } while next != nil && count < wanted
      (items, cursor, more, pages, failure) = (all, next, next != nil, count, nil)
    } catch {
      // Another read has taken over, and says when it is done.
      if Task.isCancelled { return }
      failure = error.localizedDescription
    }
    loading = false
  }

  func edit(_ change: (inout Item) -> Void) { for at in items.indices { change(&items[at]) } }

  func next() async {
    guard more, let cursor else { return }
    do {
      let page = try await read(cursor)
      guard !Task.isCancelled, cursor == self.cursor else { return }
      items += page.items
      self.cursor = page.next.flatMap { $0.isEmpty ? nil : $0 }
      more = self.cursor != nil
      pages += 1
      failure = nil
    } catch {
      guard !Task.isCancelled else { return }
      failure = error.localizedDescription
      more = false
    }
  }
}
