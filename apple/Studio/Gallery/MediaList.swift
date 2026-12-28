import Foundation
import Observation
import StudioKit

/// A list of items as it loads, page by page, and stays right as Studio's events arrive.
@Observable
final class MediaList {
  enum State: Equatable {
    case loading, ready
    case failed(String)
  }

  struct Day: Identifiable {
    let id: Date
    var items: [StoreMedia]
  }

  let query: GalleryQuery
  private(set) var items: [StoreMedia] = [] {
    didSet { if isEmpty != items.isEmpty { isEmpty = items.isEmpty } }
  }
  /// Its own, so a screen that asks only this isn't drawn again for each item's change.
  private(set) var isEmpty = true
  /// Counts each change of which items it holds or their order, and of their titles, so a grid needn't compare them all.
  private(set) var order = 0
  private(set) var titled = 0
  /// The items by the day they were made, where the list is in that order.
  private(set) var days: [Day] = []
  /// What a search describes, after what its words find.
  private(set) var similar: [StoreMedia] = []
  private(set) var state = State.loading
  /// Whether Similar waits for Studio to look at its item.
  private(set) var pending = false
  /// What the grid writes over its tiles.
  private(set) var notes: [Int: TileNote] = [:]
  /// The item last shown full screen, which the list keeps in view to return to.
  var focus: Int?

  @ObservationIgnored private unowned let session: Session
  @ObservationIgnored private var places: [Int: Int] = [:]
  @ObservationIgnored private var cursor: String?
  /// Items deleted but for their Undo, and where they stood.
  @ObservationIgnored private var hidden: [Int: (item: StoreMedia, place: Int)] = [:]
  @ObservationIgnored private var more: Task<Void, Never>?
  @ObservationIgnored private var listening: UUID?
  @ObservationIgnored private var started = false
  /// Its last read failed, so what it shows may be old.
  @ObservationIgnored private var unread = false
  @ObservationIgnored private var describing: Task<Void, Never>?

  private static let page = 100

  init(query: GalleryQuery, session: Session) {
    self.query = query
    self.session = session
  }

  func item(_ id: Int) -> StoreMedia? { places[id].map { items[$0] } }

  func index(of id: Int) -> Int? { places[id] }

  /// Loads the first page once; what the device last saw stands in until it arrives, or while offline.
  /// The load is the list's own, as a view SwiftUI rebuilds cancels its tasks part way.
  func load() async {
    guard !started else { return }
    started = true
    await Task { await start() }.value
  }

  /// Shows items already at hand until the list loads.
  func seed(_ known: [StoreMedia]) {
    guard !started, items.isEmpty else { return }
    replace(ordered(known))
  }

  private func start() async {
    listening = session.listen { [weak self] in self?.receive($0) }
    let cache = session.account.cache
    if query == GalleryQuery(kind: query.kind) {
      let kept = await cache.items().filter { query.holds($0) == true }
      if items.isEmpty, !kept.isEmpty { replace(kept.sorted { $0.createdAt > $1.createdAt }) }
    }
    await refresh()
  }

  func reload() async { await Task { await refresh() }.value }

  private func refresh() async {
    more?.cancel()
    more = nil
    do {
      let page = try await session.send(query.page(after: nil, limit: Self.page))
      replace(ordered(page.items))
      cursor = page.nextCursor
      pending = page.pending == true
      describe()
      state = .ready
      unread = false
      let cache = session.account.cache
      Task { await cache.save(page.items) }
    } catch {
      unread = true
      if items.isEmpty, !query.ids.isEmpty {
        // Items opened by themselves, as from a chat, open from what was last seen of them.
        var kept: [StoreMedia] = []
        for id in query.ids { if let item = await session.account.cache.item(id) { kept.append(item) } }
        if items.isEmpty { replace(kept) }
      }
      state = items.isEmpty ? .failed(error.localizedDescription) : .ready
    }
  }

  /// Items named one by one keep the order they were named in.
  private func ordered(_ items: [StoreMedia]) -> [StoreMedia] {
    guard !query.ids.isEmpty else { return items }
    let found = Dictionary(items.map { ($0.id, $0) }) { first, _ in first }
    return query.ids.compactMap { found[$0] }
  }

  /// Loads the next page once the list shows an item near its end.
  func reached(_ id: Int) {
    guard more == nil, let cursor, let index = places[id], index > items.count - Self.page / 2 else { return }
    more = Task {
      defer { more = nil }
      guard let page = try? await session.send(query.page(after: cursor, limit: Self.page)), !Task.isCancelled else { return }
      self.cursor = page.nextCursor
      append(page.items)
      describe()
      let cache = session.account.cache
      Task { await cache.save(page.items) }
    }
  }

  /// Once a search's words have found all they do, what it describes follows, so it never holds them up.
  private func describe() {
    guard cursor == nil, similar.isEmpty, !query.search.trimmingCharacters(in: .whitespaces).isEmpty, query.ids.isEmpty,
      query.similar.isEmpty
    else { return }
    describing?.cancel()
    describing = Task {
      guard let page = try? await session.send(query.page(after: nil, limit: Self.page, .meaning)), !Task.isCancelled else { return }
      let fresh = page.items.filter { places[$0.id] == nil }
      for item in fresh { places[item.id] = places.count }
      items += fresh
      similar = fresh
      order += 1
    }
  }

  /// Every item it matches, loaded or not.
  func everything() async -> Set<Int> {
    guard query.ids.isEmpty, query.similar.isEmpty, let page = try? await session.send(query.page(after: nil, limit: Self.page, .ids))
    else { return Set(items.map(\.id)) }
    return Set(page.ids)
  }

  /// The archives that hold these items, each upscaled where it has been, as Studio takes a selection: up to a
  /// hundred by ID, or everything the list matches less a few. Any other selection takes one for each hundred.
  func archives(of ids: [Int]) async -> [StudioRequest<Data>] {
    let most = 100
    if ids.count > most, query.ids.isEmpty, query.similar.isEmpty {
      let (all, chosen) = (await everything(), Set(ids))
      let except = all.subtracting(chosen)
      let listing = query.page(after: nil, limit: Self.page).address.split(separator: "?", maxSplits: 1).last.map(String.init)
      if chosen.isSubset(of: all), except.count <= most {
        return [
          API.getGalleryExport(
            except: except.isEmpty ? nil : except.map(String.init).joined(separator: ","), query: listing, upTo: all.max().map(String.init),
            upscaled: "true")
        ]
      }
    }
    return stride(from: 0, to: ids.count, by: most).map { start in
      API.getGalleryExport(ids: ids[start..<min(start + most, ids.count)].map(String.init).joined(separator: ","), upscaled: "true")
    }
  }

  /// Works out what each tile says besides its picture, away from the main thread.
  func annotate(captions: Bool, differences: Bool, days: Bool) async {
    let days = days && query.byDay
    guard captions || differences || days else {
      if !notes.isEmpty { notes = [:] }
      return
    }
    let found = await TileNote.all(query.byDay ? self.days.map(\.items) : [items], captions: captions, differences: differences, days: days)
    if !Task.isCancelled, found != notes { notes = found }
  }

  func close() {
    more?.cancel()
    describing?.cancel()
    if let listening { session.unlisten(listening) }
  }

  /// Shows a change before Studio confirms it, and returns the item as it was.
  @discardableResult
  func show(_ item: StoreMedia) -> StoreMedia? {
    guard let place = places[item.id] else { return nil }
    let old = items[place]
    if old == item { return old }
    items[place] = item
    if old.title != item.title { titled += 1 }
    if let at = similar.firstIndex(where: { $0.id == item.id }) { similar[at] = item }
    if query.byDay, let day = days.firstIndex(where: { $0.id == Self.day(of: item) }),
      let at = days[day].items.firstIndex(where: { $0.id == item.id })
    {
      days[day].items[at] = item
    }
    return old
  }

  // MARK: Events

  private func receive(_ event: StudioEvent) {
    switch event {
    case .mediaCreated(let item):
      if query.holds(item) == true, query.sort == .newest, places[item.id] == nil {
        insert(item)
      }
    case .mediaUpdated(let item), .mediaMarked(let item), .mediaVerdict(let item):
      // A disliked item stays until the list is next read, so nothing moves under the finger.
      show(item)
    case .mediaDeleted(let removed):
      remove([removed.id])
    case .galleryPurged(let removed):
      remove(Set(removed.ids))
    case .reset:
      if !session.rereading || unread { Task { await reload() } }
    default:
      break
    }
  }

  /// Takes an item out until its Undo has gone, keeping its place.
  func hide(_ id: Int) {
    guard let place = places[id] else { return }
    hidden[id] = (items[place], place)
    remove([id])
  }

  func unhide(_ id: Int) {
    guard let (item, place) = hidden.removeValue(forKey: id), places[id] == nil else { return }
    items.insert(item, at: min(place, items.count - similar.count))
    if query.byDay { days = Self.days(adding: items, to: []) }
    self.place()
    order += 1
  }

  func remove(_ ids: Set<Int>) {
    guard ids.contains(where: { places[$0] != nil }) else { return }
    items = items.filter { !ids.contains($0.id) }
    similar = similar.filter { !ids.contains($0.id) }
    days = days.compactMap { day in
      let kept = day.items.filter { !ids.contains($0.id) }
      return kept.isEmpty ? nil : Day(id: day.id, items: kept)
    }
    place()
    order += 1
  }

  // MARK: Order

  /// Each part is set once, as a list emptied on the way draws the screen as though it held nothing.
  private func replace(_ found: [StoreMedia]) {
    let next = found.filter { !session.going.contains($0.id) }
    items = next
    similar = []
    days = query.byDay ? Self.days(adding: next, to: []) : []
    place()
    order += 1
  }

  /// Puts a new item first, without working the rest out again.
  private func insert(_ item: StoreMedia) {
    items.insert(item, at: 0)
    places = places.mapValues { $0 + 1 }
    places[item.id] = 0
    order += 1
    guard query.byDay else { return }
    let day = Self.day(of: item)
    if let at = days.firstIndex(where: { $0.id == day }) {
      days[at].items.insert(item, at: 0)
    } else {
      days.insert(Day(id: day, items: [item]), at: 0)
    }
  }

  private func place() { places = Dictionary(items.enumerated().map { ($1.id, $0) }) { first, _ in first } }

  private func append(_ next: [StoreMedia]) {
    let fresh = next.filter { places[$0.id] == nil && !session.going.contains($0.id) }
    guard !fresh.isEmpty else { return }
    for item in fresh {
      places[item.id] = places.count
    }
    items += fresh
    order += 1
    if query.byDay { days = Self.days(adding: fresh, to: days) }
  }

  private static func days(adding items: [StoreMedia], to days: [Day]) -> [Day] {
    var days = days
    for item in items {
      let day = Self.day(of: item)
      if days.last?.id == day {
        days[days.count - 1].items.append(item)
      } else if let earlier = days.firstIndex(where: { $0.id == day }) {
        days[earlier].items.append(item)
      } else {
        days.append(Day(id: day, items: [item]))
      }
    }
    return days
  }

  private static func day(of item: StoreMedia) -> Date { Calendar.current.startOfDay(for: item.made) }
}

nonisolated extension StoreMedia: @retroactive Identifiable {
  var made: Date { Date(timeIntervalSince1970: Double(createdAt) / 1000) }

  var liked: Bool { verdict == GalleryQuery.Rating.star.rawValue }
  var disliked: Bool { verdict == GalleryQuery.Rating.hide.rawValue }

  /// What shows in its place, and its size: the upscale chosen for it, else the item itself.
  var shown: (id: Int, width: Int, height: Int) {
    if let upscaleId, let upscaleWidth, let upscaleHeight { (upscaleId, upscaleWidth, upscaleHeight) } else { (id, width, height) }
  }

  var ratio: Double { shown.height > 0 && shown.width > 0 ? Double(shown.width) / Double(shown.height) : 1 }

  /// Its title, else a sound's first words, else its kind.
  var label: String {
    if !title.isEmpty { return title }
    switch kind {
    case "audio": return prompt.split(whereSeparator: { ",.\n".contains($0) }).first.map(String.init) ?? "Audio"
    case "video": return "Video"
    default: return "Image"
    }
  }
}
