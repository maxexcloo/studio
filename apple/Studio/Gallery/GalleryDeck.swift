import Foundation
import Observation
import StudioKit

/// The gallery's unrated items one at a time, each judged at once and sent to Studio behind it.
@Observable
final class GalleryDeck {
  private enum Done {
    case one(StoreMedia, Verdict)
    /// The rest of a run or chat, marked viewed together.
    case rest([StoreMedia], ids: [Int])
  }

  var query: GalleryQuery { didSet { if query != oldValue { Task { await deal() } } } }
  private(set) var items: [StoreMedia] = []
  /// How many are left, whether loaded or not.
  private(set) var left: Int?
  private(set) var loaded = false
  private(set) var failure: String?
  private(set) var marking = false
  private var done: [Done] = []

  @ObservationIgnored private unowned let session: Session
  @ObservationIgnored private var dealt: Set<Int> = []
  @ObservationIgnored private var cursor: String?
  @ObservationIgnored private var more: Task<Void, Never>?
  @ObservationIgnored private var lanes: [Int: Task<Void, Never>] = [:]
  @ObservationIgnored private var viewed: Set<Int> = []

  private static let page = 50

  init(query: GalleryQuery, session: Session) {
    self.query = query
    self.session = session
  }

  var canUndo: Bool { !done.isEmpty }

  /// Whether it deals one run or chat, whose rest Undo can bring back.
  var narrow: Bool { query.view.run != nil || query.view.ref != nil }

  func deal() async {
    more?.cancel()
    more = nil
    let asked = query
    (items, done, dealt, loaded, left, failure) = ([], [], [], false, nil, nil)
    do {
      async let everything = session.send(asked.page(after: nil, limit: Self.page, .ids))
      let page = try await session.send(asked.page(after: nil, limit: Self.page))
      guard asked == query else { return }
      add(page)
      loaded = true
      let ids = try await everything.ids
      if asked == query { left = max(items.count, ids.count - done.count) }
    } catch is CancellationError {
    } catch {
      if asked == query, items.isEmpty { failure = error.localizedDescription }
    }
  }

  private func add(_ page: HttpapiMediaPage) {
    cursor = page.nextCursor
    items += page.items.filter { dealt.insert($0.id).inserted }
  }

  private func reachEnd() {
    guard more == nil, let cursor, items.count < 15 else { return }
    let asked = query
    more = Task {
      if let page = try? await session.send(asked.page(after: cursor, limit: Self.page)), !Task.isCancelled, asked == query { add(page) }
      more = nil
    }
  }

  // MARK: Judging

  func judge(_ item: StoreMedia, _ verdict: Verdict) {
    items.removeAll { $0.id == item.id }
    done.append(.one(item, verdict))
    left = left.map { max(0, $0 - 1) }
    reachEnd()
    send(item, verdict, undo: false)
  }

  func undo() {
    switch done.popLast() {
    case .one(let item, let verdict):
      back([item])
      send(item, verdict, undo: true)
    case .rest(let taken, let ids):
      back(taken)
      Task {
        await session.perform {
          // As a query, which may name any number of items.
          _ = try await session.send(
            API.postMediaBulk(body: HttpapiBulkFormInput(action: "unviewed", query: ids.map { "id=\($0)" }.joined(separator: "&"))))
        }
      }
    case nil: break
    }
  }

  private func back(_ returned: [StoreMedia]) {
    items = returned + items
    left = left.map { $0 + returned.count }
  }

  /// Sends an item's verdicts and Undos in the order they were made.
  private func send(_ item: StoreMedia, _ verdict: Verdict, undo: Bool) {
    let before = lanes[item.id]
    lanes[item.id] = Task {
      await before?.value
      let sent = await session.perform {
        do {
          switch verdict {
          case .accept:
            _ = try await session.send(API.patchMediaMarks(id: item.id, body: HttpapiMarksFormInput(review: undo ? "pending" : "reviewed")))
          case .like, .dislike:
            let rating: GalleryQuery.Rating = undo ? .neutral : verdict == .like ? .star : .hide
            _ = try await session.send(API.putMediaVerdict(id: item.id, body: HttpapiVerdictFormInput(verdict: rating.rawValue)))
          }
        } catch StudioError.refused(404, _, _) {
          // Gone elsewhere, so there is nothing to judge.
        }
      }
      guard !sent, !undo else { return }
      done.removeAll { if case .one(item, _) = $0 { true } else { false } }
      if !items.contains(where: { $0.id == item.id }) { back([item]) }
    }
  }

  /// Marks an item viewed as it shows.
  func show(_ item: StoreMedia) {
    guard item.viewedAt == nil, viewed.insert(item.id).inserted else { return }
    Task { _ = try? await session.send(API.patchMediaMarks(id: item.id, body: HttpapiMarksFormInput(viewed: true))) }
  }

  // MARK: Marking Many Viewed

  /// Marks what the deck would deal as viewed and reviewed, or only what is older than a moment.
  func mark(olderThan moment: Date? = nil, keeping kept: Int? = nil) {
    var address = URLComponents(string: query.page(after: nil, limit: 1).address)
    address?.queryItems?.removeAll { $0.name == "limit" }
    if let moment { address?.queryItems?.append(URLQueryItem(name: "until", value: String(Int(moment.timeIntervalSince1970 * 1000)))) }
    guard let asked = address?.percentEncodedQuery else { return }
    marking = true
    Task {
      await session.perform {
        let results = try await session.send(
          API.postMediaBulk(body: HttpapiBulkFormInput(action: "viewed", except: kept.map { [$0] }, query: asked)))
        let marked = Set(results.filter { $0.error == nil }.map(\.id))
        guard !marked.isEmpty else {
          session.notice = "No Items Matched"
          return
        }
        let taken = items.filter { marked.contains($0.id) }
        items.removeAll { marked.contains($0.id) }
        left = left.map { max(0, $0 - marked.count) }
        if narrow { done.append(.rest(taken, ids: Array(marked))) }
        session.notice = marked.count == 1 ? "Marked 1 Item Viewed" : "Marked \(marked.count) Items Viewed"
        reachEnd()
      }
      marking = false
    }
  }

  func receive(_ event: StudioEvent) {
    switch event {
    case .mediaUpdated(let item), .mediaMarked(let item), .mediaVerdict(let item):
      if let at = items.firstIndex(where: { $0.id == item.id }), items[at] != item { items[at] = item }
    case .mediaDeleted(let gone): items.removeAll { $0.id == gone.id }
    case .galleryPurged(let gone): items.removeAll { gone.ids.contains($0.id) }
    default: break
    }
  }
}
