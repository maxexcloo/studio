import Foundation
import Observation
import StudioKit

/// A listing on either site.
enum FindQuery: Hashable {
  case civitai(CivitaiQuery)
  case reddit(RedditQuery)

  var site: Site { if case .civitai = self { .civitai } else { .reddit } }
}

/// A page of a listing as its site sent it.
struct FindPage {
  var items: [Find]
  var last: Bool
  /// The subreddit or user listed.
  var about: RedditSubredditInfo?
  /// Whether a search stood in for a profile that lists nothing.
  var searched = false
  /// Liked things the site no longer has.
  var missing = 0
}

/// The things a listing shows, read a page at a time. Each joins only once its shape is known, so what
/// is on screen never moves as pictures load.
@Observable
final class FindList {
  enum State: Equatable {
    case loading
    /// More to read as the end nears.
    case ready
    /// Many pages added little, so reading on waits to be asked.
    case paused
    case done
    case failed(String)
  }

  let query: FindQuery
  private(set) var items: [Find] = [] { didSet { version += 1 } }
  /// Tells a layout its items changed without comparing them.
  @ObservationIgnored private(set) var version = 0
  private(set) var state = State.loading
  private(set) var about: RedditSubredditInfo?
  private(set) var searched = false
  private(set) var missing = 0
  /// How many were read, shown or not.
  private(set) var read = 0
  /// What a viewer over the listing shows, which the grid returns to.
  var focus: Find.ID?
  /// The tile at the top of the screen and how far past it, to come back to.
  @ObservationIgnored var anchor: (id: Find.ID, past: Double)?

  @ObservationIgnored private unowned let store: BrowseStore
  @ObservationIgnored private var all: [Find] = []
  @ObservationIgnored private var known: Set<Find.ID> = []
  @ObservationIgnored private var places: [Find.ID: Int] = [:]
  @ObservationIgnored private var next: (() async throws -> FindPage)?
  @ObservationIgnored private var reading: Task<Void, Never>?
  @ObservationIgnored private var stale = false

  /// Fewer than this after a page reads another by itself.
  private static let screenful = 12
  /// Pages read in one go before it asks.
  private static let stretch = 10

  init(query: FindQuery, store: BrowseStore) {
    self.query = query
    self.store = store
  }

  func index(of id: Find.ID) -> Int? { places[id] }
  func item(_ id: Find.ID) -> Find? { places[id].map { items[$0] } }

  /// Reads the first page, or again what changed while it wasn't showing.
  func load() async {
    if stale { return await reload() }
    if next == nil { more() }
    await reading?.value
  }

  func reload() async {
    reading?.cancel()
    reading = nil
    next = nil
    stale = false
    state = .loading
    more()
    await reading?.value
  }

  /// Reads on as the end nears.
  func reached(_ index: Int) {
    if state == .ready, index >= items.count - 20 { more() }
  }

  func more() {
    guard reading == nil else { return }
    let first = next == nil
    let next = self.next ?? store.pages(of: query)
    self.next = next
    if state != .loading { state = .loading }
    reading = Task {
      do {
        let end = try await read(from: next, first: first)
        guard !Task.isCancelled else { return }
        state = end
      } catch is CancellationError {
        return
      } catch {
        guard !Task.isCancelled else { return }
        if first { self.next = nil }
        state = .failed(error.localizedDescription)
      }
      reading = nil
    }
  }

  private func read(from next: () async throws -> FindPage, first: Bool) async throws -> State {
    var added = 0
    for count in 0..<Self.stretch {
      if count > 0 { try await Task.sleep(for: .milliseconds(250)) }
      let page = try await next()
      try Task.checkCancellation()
      if first, count == 0 { (all, known, items, places, read, missing, about) = ([], [], [], [:], 0, 0, page.about) }
      let fresh = page.items.filter { known.insert($0.id).inserted }
      all += fresh
      read = all.count
      missing += page.missing
      searched = page.searched
      let kept = fresh.filter { store.shows($0, in: query) }
      try await append(kept)
      added += kept.count
      if page.last { return .done }
      if added >= Self.screenful { return .ready }
    }
    return .paused
  }

  /// Adds things in order, each once its shape is known or has taken too long, a few at a time.
  private func append(_ finds: [Find]) async throws {
    let shapes = finds.map { find in Task { await store.measure(find) } }
    try await withTaskCancellationHandler {
      var waiting: [Find] = []
      var last = ContinuousClock.now
      for (find, shape) in zip(finds, shapes) {
        await shape.value
        try Task.checkCancellation()
        waiting.append(find)
        if last.duration(to: .now) > .milliseconds(100) {
          join(waiting)
          (waiting, last) = ([], .now)
        }
      }
      join(waiting)
    } onCancel: {
      shapes.forEach { $0.cancel() }
    }
  }

  private func join(_ finds: [Find]) {
    let shown = finds.filter { store.shows($0, in: query) }
    guard !shown.isEmpty else { return }
    for (index, find) in shown.enumerated() { places[find.id] = items.count + index }
    items += shown
  }

  /// Leaves out what was just hidden or unliked, and brings back what no longer is.
  func refilter() {
    if case .civitai(let civitai) = query, case .liked = civitai.source, store.civitai.liked(civitai).contains(where: { !known.contains($0) }) {
      stale = true
    }
    if case .reddit(let reddit) = query, reddit.liked, reading == nil, next != nil {
      Task { await reload() }
      return
    }
    // What is still being read joins as it is measured.
    let arriving = reading == nil ? Set() : known.subtracting(places.keys)
    let shown = all.filter { !arriving.contains($0.id) && store.shows($0, in: query) }
    guard shown.map(\.id) != items.map(\.id) else { return }
    items = shown
    places = Dictionary(uniqueKeysWithValues: shown.enumerated().map { ($1.id, $0) })
  }

  /// Puts a fuller copy in a thing's place, such as a post with its page's details.
  func update(_ find: Find) {
    if let index = places[find.id] { items[index] = find }
    if let index = all.firstIndex(where: { $0.id == find.id }) { all[index] = find }
  }

  func close() { reading?.cancel() }
}
