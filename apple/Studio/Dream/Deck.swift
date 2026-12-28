import Foundation
import Observation
import StudioKit

/// What the deck shows, remembered across visits: images, unfiltered and mixed, to begin with.
nonisolated struct DeckView: Codable, Equatable {
  enum Sort: String, Codable { case mixed, newest, oldest }

  /// Empty shows both, as a project's own cards do.
  var kind = "image"
  var aspect = "", family = "", format = "", length = "", lora = "", model = "", project = "", source = ""
  var sort = Sort.mixed
  var seed = DeckView.newSeed()

  static func newSeed() -> String { String(Int.random(in: 0..<Int(Int32.max))) }

  static let filters: [WritableKeyPath<DeckView, String> & Sendable] = [
    \.aspect, \.family, \.format, \.length, \.lora, \.model, \.project, \.source,
  ]

  var filtered: Int { Self.filters.count { !self[keyPath: $0].isEmpty } }

  mutating func clear() {
    for filter in Self.filters { self[keyPath: filter] = "" }
  }

  /// Whether a card is one the deck shows now.
  func fits(_ card: DreamCard) -> Bool {
    guard card.status == "ready", kind.isEmpty || card.kind == kind,
      format.isEmpty || (card.format == format && card.character == nil), source.isEmpty || card.sourceGroup == source,
      family.isEmpty || card.jobs.contains(where: { $0.family == family }),
      model.isEmpty || card.jobs.contains(where: { $0.model == model }),
      project.isEmpty || card.projectId.map(String.init) == project
    else { return false }
    let media = card.media
    return (lora.isEmpty || media.contains { $0.settings.loras.contains { $0.name == lora } })
      && (aspect.isEmpty || media.contains { Self.aspect($0) == aspect })
      && (length.isEmpty || media.contains { Self.length($0) == length })
  }

  private static func aspect(_ item: StoreMedia) -> String {
    item.width * 100 > item.height * 103 ? "landscape" : item.height * 100 > item.width * 103 ? "portrait" : "square"
  }

  private static func length(_ item: StoreMedia) -> String {
    guard item.kind == "video", item.duration > 0 else { return "" }
    return item.duration <= 6.5 ? "short" : item.duration <= 11 ? "medium" : item.duration <= 19 ? "long" : "extended"
  }
}

/// Not My Taste teaches Dream; Too Similar and Glitch only discard.
enum DislikeReason: String, CaseIterable {
  case glitch, taste, similar

  var title: String {
    switch self {
    case .glitch: "Glitch"
    case .taste: "Not My Taste"
    case .similar: "Too Similar"
    }
  }
}

/// What the deck deals: a card, or one result of a card with several, which is judged on its own; a character is judged whole.
nonisolated struct DeckEntry: Identifiable, Equatable {
  let card: DreamCard
  var media: StoreMedia?
  var several = false

  /// A result's is negative, so it never matches a card's.
  var id: Int { several ? -(media?.id ?? 0) : card.id }
}

/// Dream's deck: its ready cards, each judged at once and sent to Studio behind it.
@Observable
final class Deck {
  private struct Judgement {
    let id = UUID()
    let card: DreamCard
    var media: Int?
  }

  /// A verdict or Undo that a count fetched before it settled doesn't include.
  private struct Change {
    let id = UUID()
    let card: Int
    let kind: String
    let by: Int
    let made = ContinuousClock.now
    var settled: ContinuousClock.Instant?
  }

  /// How many cards stay in the stack.
  static let depth = 4
  private static let low = 8

  var view: DeckView { didSet { if view != oldValue { viewChanged(from: oldValue) } } }
  private(set) var entries: [DeckEntry] = []
  /// What the ready cards differ by, kept while the next answer is on its way.
  private(set) var facets: DreamDeckFacets?
  private(set) var loaded = false
  private(set) var canUndo = false
  /// The results marked to be liked as they are accepted, by entry.
  private(set) var liked: Set<Int> = []
  /// Items a new version is being made of, which a verdict waits for.
  private(set) var parents: [Int: Int] = [:]
  private var changes: [Change] = []
  /// The results judged so far of each card with several, until the last sends them all.
  private(set) var members: [Int: [Int: String]] = [:]

  @ObservationIgnored private var reasons: [Int: [Int: String]] = [:]
  @ObservationIgnored private var fronts: [Int: Int] = [:]
  // Morning Picks draws from these two, whatever the deck itself shows.
  private var judged: [Judgement] = []
  private var off: Set<Int> = []
  @ObservationIgnored private var gone: Set<Int> = []
  @ObservationIgnored private var seen: [Int: ContinuousClock.Instant] = [:]
  @ObservationIgnored private var revived: [DreamCard] = []
  @ObservationIgnored private var showing: [DreamCard] = []
  @ObservationIgnored private var viewed: Set<Int> = []
  @ObservationIgnored private var lanes: [Int: Task<Bool, Never>] = [:]
  @ObservationIgnored private var fetched: ContinuousClock.Instant?

  @ObservationIgnored private unowned let dream: Dream
  @ObservationIgnored private(set) var page: Remote<DreamCardPage>! = nil
  private var session: Session { dream.session }
  private var key: String { "dream.deck.\(session.me?.id ?? 0)" }

  init(dream: Dream) {
    self.dream = dream
    let key = "dream.deck.\(dream.session.me?.id ?? 0)"
    view = UserDefaults.standard.data(forKey: key).flatMap { try? JSONDecoder().decode(DeckView.self, from: $0) } ?? DeckView()
    page = Remote { [weak self] in
      guard let self else { throw CancellationError() }
      let view = self.view
      func some(_ text: String) -> String? { text.isEmpty ? nil : text }
      return try await self.session.send(
        API.getDreamCards(
          aspect: some(view.aspect), family: some(view.family), format: some(view.format), kind: some(view.kind),
          length: some(view.length), lora: some(view.lora), model: some(view.model), project: some(view.project),
          seed: view.sort == .mixed ? view.seed : nil, sort: view.sort.rawValue, source: some(view.source)))
    }
    page.arrived = { [weak self] in
      guard let self else { return }
      facets = page.value?.facets ?? facets
      loaded = true
      deal()
    }
    dream.count.arrived = { [weak self] in self?.fetchCounted() }
  }

  // MARK: Dealing

  private func viewChanged(from old: DeckView) {
    UserDefaults.standard.set(try? JSONEncoder().encode(view), forKey: key)
    if view.sort != old.sort || (view.sort == .mixed && view.seed != old.seed) { showing = [] }
    loaded = false
    fetched = nil
    deal(from: [])
    Task { await page.reload() }
  }

  /// Orders the cards again: those Undo brought back, those already showing in their places, then
  /// Studio's order, so one arriving waits behind the ones on screen.
  private func deal(from answer: [DreamCard]? = nil) {
    let cards = (answer ?? page.value?.cards ?? []).filter { $0.status == "ready" }
    let dealt = Self.deal(
      cards: loaded ? cards : [], revived: revived.filter(view.fits), showing: showing.filter(view.fits),
      sort: view.sort, gone: gone
    ).filter { !off.contains($0.id) }
    if loaded { showing = Array(dealt.prefix(Self.depth)) }
    let next = dealt.flatMap(entries(of:))
    if next != entries { entries = next }
    let undo = last != nil
    if undo != canUndo { canUndo = undo }
  }

  static func deal(
    cards: [DreamCard], revived: [DreamCard], showing: [DreamCard], sort: DeckView.Sort, gone: Set<Int>
  ) -> [DreamCard] {
    let byID = Dictionary(cards.map { ($0.id, $0) }) { first, _ in first }
    var out: [DreamCard] = []
    var dealt: Set<Int> = []
    func add(_ card: DreamCard) { if dealt.insert(card.id).inserted { out.append(card) } }
    // Sorted, Studio sends only the newest or oldest, so one beyond their far end was pushed out by
    // others and stays, while one missing from among them was decided elsewhere.
    func kept(_ id: Int) -> Bool {
      switch sort {
      case .mixed: !gone.contains(id)
      case .oldest: byID.keys.max().map { id > $0 } ?? false
      case .newest: byID.keys.min().map { id < $0 } ?? false
      }
    }
    for card in revived { add(byID[card.id] ?? card) }
    for card in showing { if let now = byID[card.id] ?? (kept(card.id) ? card : nil) { add(now) } }
    cards.forEach(add)
    return out
  }

  private func entries(of card: DreamCard) -> [DeckEntry] {
    let media = card.media
    // A character's pictures are one person, none of them the card's own.
    if card.character != nil { return [DeckEntry(card: card)] }
    guard media.count > 1 else { return [DeckEntry(card: card, media: media.first)] }
    let judged = members[card.id] ?? [:]
    let left = media.filter { judged[$0.id] == nil }.map { DeckEntry(card: card, media: $0, several: true) }
    guard let front = left.firstIndex(where: { $0.media?.id == fronts[card.id] }) else { return left }
    return [left[front]] + left[..<front] + left[(front + 1)...]
  }

  /// Studio sends the newest 20, so when they run out while it still counts some the deck asks on,
  /// once for each count.
  private func fetchCounted() {
    guard loaded, entries.isEmpty, let count = dream.count.value, ready(view.kind) > 0, fetched != count.asked else { return }
    fetched = count.asked
    page.changed()
  }

  /// Cards ready of a kind, with this session's verdicts at once.
  func ready(_ kind: String) -> Int {
    guard let count = dream.count.value else { return 0 }
    if kind.isEmpty { return ready("image") + ready("video") }
    let of = kind == "video" ? count.counts.video : count.counts.image
    let pending = changes.filter { change in
      change.kind == kind && ![change.settled, seen[change.card].flatMap { $0 > change.made ? $0 : nil }]
        .contains { $0.map { $0 <= count.asked } ?? false }
    }
    return max(0, of.ready + of.comparisons + pending.reduce(0) { $0 + $1.by })
  }

  /// How many cards the deck has as it is filtered.
  var total: Int? {
    guard view.filtered > 0 else { return dream.count.value == nil ? nil : ready(view.kind) }
    guard loaded, let page = page.value else { return nil }
    let listed = Set(page.cards.map(\.id))
    return max(0, page.total - page.cards.count { off.contains($0.id) } + revived.count { view.fits($0) && !listed.contains($0.id) })
  }

  // MARK: Judging

  /// Whether a new version of an entry's card is on its way.
  func holds(_ entry: DeckEntry) -> Bool {
    !parents.isEmpty && entry.card.media.contains { item in parents.values.contains(item.id) }
  }

  /// Results by their IDs as JSON names them.
  private func named(_ values: [Int: String]) -> [String: String] {
    Dictionary(uniqueKeysWithValues: values.map { (String($0.key), $0.value) })
  }

  func toggleLiked(_ entry: DeckEntry) { liked.formSymmetricDifference([entry.id]) }

  /// Shows one of a comparison's sides first.
  func show(_ media: Int, of card: DreamCard) {
    fronts[card.id] = media
    deal()
  }

  func judge(_ entry: DeckEntry, _ verdict: Verdict, reason: DislikeReason? = nil) {
    let liked = verdict == .like || (verdict == .accept && liked.contains(entry.id))
    let card = entry.card
    guard entry.several, let media = entry.media else {
      judged.append(Judgement(card: card))
      let body = DreamFeedbackInput(action: verdict == .dislike ? "dislike" : liked ? "like" : "keep", reason: reason?.rawValue)
      return take(card) { _ = try await $0.send(API.putDreamCardsVerdict(id: card.id, body: body)) }
    }
    // Too Similar and Glitch pass a result without disliking it.
    let passes = reason == .similar || reason == .glitch
    members[card.id, default: [:]][media.id] = verdict == .dislike ? (passes ? "pass" : "dislike") : liked ? "like" : "keep"
    reasons[card.id, default: [:]][media.id] = reason?.rawValue
    judged.append(Judgement(card: card, media: media.id))
    let all = members[card.id] ?? [:]
    guard card.media.allSatisfy({ all[$0.id] != nil }) else { return deal() }
    let why = reasons[card.id].flatMap { $0.isEmpty ? nil : $0 }
    let body = DreamFeedbackInput(action: "members", members: named(all), reasons: why.map(named))
    take(card) {
      _ = try await $0.send(API.putDreamCardsVerdict(id: card.id, body: body))
    }
  }

  /// Judges a whole card from outside the deck, as Morning Picks does.
  func judge(_ card: DreamCard, sending request: @escaping (Session) async throws -> Void) {
    judged.append(Judgement(card: card))
    take(card, sending: request)
  }

  /// Keeps a character card as the character a person saved from it.
  func keep(_ id: Int, as character: StoreCharacter) {
    guard let card = entries.first(where: { $0.card.id == id })?.card else { return }
    judge(card) { _ = try await $0.send(API.putDreamCardsVerdict(id: id, body: DreamFeedbackInput(action: "keep", characterId: character.id))) }
  }

  func isOff(_ card: DreamCard) -> Bool { off.contains(card.id) }

  /// Takes a judged card off the deck while its verdict goes to Studio; it comes back if Studio refuses.
  private func take(_ card: DreamCard, sending request: @escaping (Session) async throws -> Void) {
    off.insert(card.id)
    revived.removeAll { $0.id == card.id }
    deal()
    Task {
      let refusal = await send(card, by: -1, request)
      if let refusal {
        if !refusal.decided {
          revived.insert(card, at: 0)
          off.remove(card.id)
          session.problem = refusal.message
        }
        judged.removeAll { $0.card.id == card.id }
        members[card.id] = nil
        reasons[card.id] = nil
        deal()
      } else if Set(entries.map(\.card.id)).count < Self.low {
        page.changed()
      }
    }
  }

  private var last: Judgement? { judged.last { view.fits($0.card) } }

  /// Takes the last judged card, or result of one with several, back onto the top of the deck.
  func undo() { if let last { undo(last) } }

  func canUndo(among cards: Set<Int>) -> Bool { judged.contains { cards.contains($0.card.id) } }

  func undo(among cards: Set<Int>) { if let last = judged.last(where: { cards.contains($0.card.id) }) { undo(last) } }

  private func undo(_ last: Judgement) {
    judged.removeAll { $0.id == last.id }
    let card = last.card
    if let media = last.media {
      members[card.id]?[media] = nil
      reasons[card.id]?[media] = nil
      fronts[card.id] = media
      // The card's verdict waits for its last result, so there is nothing to take back yet.
      if !off.contains(card.id) { return deal() }
    }
    revive([card])
    Task {
      guard let refusal = await send(card, by: 1, { _ = try await $0.send(API.deleteDreamCardsVerdict(id: card.id)) }) else { return }
      off.insert(card.id)
      revived.removeAll { $0.id == card.id }
      if !refusal.decided {
        judged.append(last)
        session.problem = refusal.message
      }
      deal()
    }
  }

  /// Deals cards on top, the first uppermost.
  func revive(_ cards: [DreamCard]) {
    let ids = Set(cards.map(\.id))
    revived = cards + revived.filter { !ids.contains($0.id) }
    off.subtract(ids)
    deal()
  }

  private struct Refusal {
    /// Already decided or gone elsewhere, which the deck passes over quietly.
    let decided: Bool
    let message: String
  }

  /// Sends a card's verdicts and Undos in the order they were made, answering with any refusal.
  private func send(_ card: DreamCard, by: Int, _ request: @escaping (Session) async throws -> Void) async -> Refusal? {
    let change = Change(card: card.id, kind: card.kind, by: card.status == "ready" ? by : 0)
    changes.append(change)
    let before = lanes[card.id]
    var refusal: Refusal?
    let session = session
    let lane = Task {
      _ = await before?.value
      do {
        try await request(session)
      } catch {
        var decided = false
        if case StudioError.refused(404, _, _) = error { decided = true }
        if case StudioError.refused(409, _, _) = error { decided = true }
        refusal = Refusal(decided: decided, message: error.localizedDescription)
      }
      return refusal == nil
    }
    lanes[card.id] = lane
    let sent = await lane.value
    if lanes[card.id] == lane { lanes[card.id] = nil }
    if sent {
      if let index = changes.firstIndex(where: { $0.id == change.id }) { changes[index].settled = .now }
      // Those every later count includes are done with.
      if changes.count > 40 { changes.removeFirst(20) }
      dream.count.changed()
      if card.status != "ready" { page.changed() }
    } else {
      changes.removeAll { $0.id == change.id }
    }
    return refusal
  }

  /// Marks a result viewed as it shows.
  func show(_ media: StoreMedia) {
    guard media.viewedAt == nil, viewed.insert(media.id).inserted else { return }
    let session = session
    Task { _ = try? await session.send(API.patchMediaMarks(id: media.id, body: HttpapiMarksFormInput(viewed: true))) }
  }

  // MARK: Live updates

  func receive(_ card: PluginDreamCard) {
    seen[card.id] = .now
    if let status = card.status {
      if status == "ready" { gone.remove(card.id) } else { gone.insert(card.id) }
    }
    if card.status == "decided" {
      page.value.map { page in
        guard page.cards.contains(where: { $0.id == card.id }) else { return }
        self.page.edit { $0.cards.removeAll { $0.id == card.id } }
      }
      deal()
    } else {
      page.changed()
    }
  }

  /// Takes on an item's new rating or title, wherever a card shows it.
  func receive(_ item: StoreMedia) {
    func updated(_ card: DreamCard) -> DreamCard {
      var card = card
      if card.parent?.id == item.id { card.parent = item }
      for job in card.jobs.indices {
        if let index = card.jobs[job].media.firstIndex(where: { $0.id == item.id }) { card.jobs[job].media[index] = item }
      }
      return card
    }
    let shows = { (card: DreamCard) in card.parent?.id == item.id || card.media.contains { $0.id == item.id } }
    guard entries.contains(where: { shows($0.card) }) else { return }
    showing = showing.map(updated)
    revived = revived.map(updated)
    page.edit { $0.cards = $0.cards.map(updated) }
    deal()
  }

  /// The card a change was opened from, accepted once that change is on its way.
  @ObservationIgnored var changing: DeckEntry?
  /// One whose change was sent, for the deck to throw.
  var sent: DeckEntry?

  func receive(job event: StudioEvent) {
    if case .jobQueued(let job) = event, let entry = changing, let item = entry.media, job.parentId == item.id,
      job.kind != "upscale", job.origin != "dream"
    {
      (changing, sent) = (nil, entry)
    }
    switch event {
    case .jobQueued(let job), .jobProgress(let job):
      if let parent = job.parentId, parents[job.id] != parent { parents[job.id] = parent }
    case .jobDone(let job), .jobFailed(let job), .jobCancelled(let job):
      if parents[job.id] != nil { parents[job.id] = nil }
    default: break
    }
  }
}
