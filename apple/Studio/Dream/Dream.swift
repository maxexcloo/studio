import Foundation
import Observation
import StudioKit

/// Dream and Taste for the signed-in account, shared by their screens.
@Observable
final class Dream {
  /// The ready cards Studio counts, and when it was asked.
  struct Count: Equatable {
    var counts: DreamDeckCounts
    var asked: ContinuousClock.Instant
  }

  /// The models Studio groups together, by the name they show.
  struct Family: Identifiable, Equatable {
    let id: String
    let name: String
    let kind: String
  }

  /// Something done that can be taken back, or followed, for a few seconds.
  struct Notice: Identifiable {
    let id = UUID()
    let text: String
    var action = "Undo"
    var run: (() -> Void)?
  }

  @ObservationIgnored let state: Remote<DreamStateView>
  @ObservationIgnored let count: Remote<Count>
  @ObservationIgnored let morning: Remote<DreamMorning>
  @ObservationIgnored let inbox: Remote<[DreamProposal]>
  @ObservationIgnored let projects: Remote<[DreamProject]>
  @ObservationIgnored let rates: Remote<DreamLikeRates>
  @ObservationIgnored let taste: Remote<TasteProfile>
  @ObservationIgnored let characters: Remote<[StoreCharacter]>
  @ObservationIgnored let familyNames: Remote<[Family]>
  @ObservationIgnored private(set) lazy var deck = Deck(dream: self)
  /// Counts the changes to what Dream set aside, for the screens that page through it.
  private(set) var pastChanges = 0
  private(set) var projectChanges = 0
  /// Results seen among the discards, until they are accepted.
  var discarded: Set<Int> = []
  var notice: Notice?

  @ObservationIgnored unowned let session: Session
  /// The last change sent, which the next waits for, as each sends the whole of what it changes.
  @ObservationIgnored private var sending: Task<Void, Never>?

  init(session: Session) {
    self.session = session
    func read<Value, Answer>(
      after pause: Duration = .milliseconds(300), _ request: StudioRequest<Answer>, _ value: @escaping (Answer) -> Value
    ) -> Remote<Value> where Value: Equatable {
      Remote(after: pause) { [weak session] in
        guard let session else { throw CancellationError() }
        return value(try await session.send(request))
      }
    }
    // Each verdict changes these, so they are read once a run of them pauses rather than redrawn under a moving card.
    let judged = Duration.seconds(1)
    state = read(after: judged, API.getDreamState()) { $0 }
    morning = read(after: judged, API.getDreamMorning()) { $0 }
    projects = read(after: judged, API.getDreamProjects(), \.projects)
    taste = read(after: judged, API.getTasteProfile()) { $0 }
    count = Remote(after: judged) { [weak session] in
      guard let session else { throw CancellationError() }
      let asked = ContinuousClock.now
      return Count(counts: try await session.send(API.getDreamCount()), asked: asked)
    }
    inbox = read(API.getDreamInbox(status: "pending"), \.proposals)
    rates = read(API.getDreamLikeRates()) { $0 }
    characters = read(API.getCharacters()) { $0 }
    familyNames = read(API.getModels()) { answer in
      var seen: Set<String> = []
      return answer.data.compactMap { model in
        guard let key = model.family, !key.isEmpty, ["image", "video"].contains(model.capabilities.kind), seen.insert(key).inserted
        else { return nil }
        return Family(id: key, name: model.familyName ?? key, kind: model.capabilities.kind)
      }
    }
    _ = session.listen { [weak self] in self?.receive($0) }
  }

  var tastes: Bool { session.has(plugin: "taste") }

  /// Cards ready to judge, as Studio last counted them.
  var waiting: Int { count.value.map { [$0.counts.image, $0.counts.video].reduce(0) { $0 + $1.ready + $1.comparisons } } ?? 0 }

  /// Changes to accept or decline, Taste's tidy-ups among them.
  var suggestions: Int { (inbox.value?.count ?? 0) + (tastes ? taste.value?.suggestions.count ?? 0 : 0) }

  // MARK: Names

  func model(_ id: String, _ known: String? = nil) -> String {
    session.catalogue.model(id)?.name ?? known.flatMap { $0.isEmpty ? nil : $0 } ?? id
  }

  func lora(_ id: String, in media: StoreMedia? = nil) -> String {
    session.catalogue.loras[id]?.name ?? media?.loraNames[id] ?? id
  }

  func project(_ id: Int?) -> DreamProject? { projects.value?.first { $0.id == id } }

  // MARK: Changing things

  /// Shows a change at once, and puts back what was there if Studio refuses it.
  func change<Value: Equatable>(
    _ remote: Remote<Value>, _ edit: (inout Value) -> Void, sending: @escaping (Session) async throws -> Void
  ) {
    guard let before = remote.value else { return }
    var next = before
    edit(&next)
    remote.set(next)
    let (session, earlier) = (session, self.sending)
    self.sending = Task {
      await earlier?.value
      // One made since keeps what it shows until Studio's own copy arrives.
      if await !session.perform({ try await sending(session) }), remote.value == next { remote.set(before) }
      remote.changed()
    }
  }

  /// Accepts discards at once, and discards them again if Studio refuses. One already accepted elsewhere has gone from there.
  func accept(_ ids: [Int]) {
    discarded.subtract(ids)
    let session = session
    Task {
      for id in ids {
        do {
          _ = try await session.send(API.postDreamDiscardedAccept(id: id))
        } catch StudioError.refused(404, _, _) {
        } catch {
          discarded.insert(id)
          session.problem = error.localizedDescription
        }
      }
    }
  }

  func pause(_ paused: Bool) {
    change(state) { $0.paused = paused } sending: { _ = try await $0.send(paused ? API.postDreamPause() : API.postDreamResume()) }
  }

  func resetLimit(_ kind: String) async {
    await session.perform { _ = try await session.send(API.postDreamResetLimit(body: DreamKindFormInput(kind: kind))) }
    state.changed()
  }

  func withdrawFailed() async {
    await session.perform { _ = try await session.send(API.postDreamFailedWithdraw()) }
    state.changed()
  }

  func save(_ project: DreamProject, _ edit: (inout DreamProject) -> Void) {
    var next = project
    edit(&next)
    change(projects) { all in
      if let index = all.firstIndex(where: { $0.id == next.id }) { all[index] = next }
    } sending: { [next, weak self] in
      _ = try await $0.send(API.putDreamProjects(id: next.id, body: remade(next)))
      self?.projectChanges += 1
    }
  }

  func delete(_ project: DreamProject) {
    change(projects) { $0.removeAll { $0.id == project.id } } sending: {
      _ = try await $0.send(API.deleteDreamProjects(id: project.id))
    }
  }

  func save(_ edit: @escaping (inout TastePreferences) -> Void) {
    guard let before = taste.value?.preferences else { return }
    var next = before
    edit(&next)
    // Only what changed is sent, so a change made elsewhere to the rest stays.
    let patch = TastePreferenceEditInput(
      areas: next.areas == before.areas ? nil : next.areas, cast: next.cast == before.cast ? nil : next.cast,
      dislikes: next.dislikes == before.dislikes ? nil : remade(next.dislikes),
      likes: next.likes == before.likes ? nil : remade(next.likes))
    change(taste) { $0.preferences = next } sending: { _ = try await $0.send(API.patchTasteProfile(body: patch)) }
  }

  func dismiss(_ ask: TasteAsk) {
    change(taste) { $0.asks.removeAll { $0.id == ask.id } } sending: { _ = try await $0.send(API.deleteTasteAsks(id: ask.id)) }
  }

  // MARK: Live updates

  private func receive(_ event: StudioEvent) {
    switch event {
    case .dreamCard(let card):
      deck.receive(card)
      if card.status != nil { [projects.changed, morning.changed, state.changed].forEach { $0() } }
      if card.status != nil { count.changed() }
      let judged = card.galleryAdded != nil || card.galleryRemoved != nil
      if judged { rates.changed() }
      if judged || card.status == nil { pastChanges += 1 }
    case .dreamProject:
      projects.changed()
      projectChanges += 1
    case .dreamProposal: inbox.changed()
    case .dreamQuota(let change):
      state.edit { state in
        if let allocation = change.allocation { state.allocation = allocation }
        if let quota = change.quota {
          if change.kind == "image" { state.image = quota }
          if change.kind == "video" { state.video = quota }
        }
      }
    case .dreamState(let change):
      state.edit { state in
        state.status = change.status
        state.error = change.error
        state.resumesAt = change.resumesAt
        if let paused = change.paused { state.paused = paused }
        if let settings = change.settings { state.settings = remade(settings) }
        if let effective = change.effective { state.effective = remade(effective) }
        if let defaults = change.defaults { state.defaults = remade(defaults) }
      }
      if change.effective != nil { count.changed() }
    case .tasteChanged, .tasteVectors: taste.changed()
    case .characterSaved, .characterDeleted: characters.changed()
    case .jobQueued, .jobProgress, .jobDone, .jobFailed, .jobCancelled: deck.receive(job: event)
    case .mediaUpdated(let item): deck.receive(item)
    case .mediaDeleted, .galleryPurged:
      deck.page.changed()
      pastChanges += 1
      projectChanges += 1
    case .reset:
      [state.changed, count.changed, morning.changed, inbox.changed, projects.changed, rates.changed].forEach { $0() }
      taste.changed()
      characters.changed()
      deck.page.changed()
      pastChanges += 1
      projectChanges += 1
    default: break
    }
  }
}

/// One of Studio's shapes as another with the same fields, such as an answer sent back changed.
func remade<From: Encodable, To: Decodable>(_ value: From) -> To {
  // Both come from Studio's own contract, whose inputs take every field its answers carry.
  try! JSONDecoder().decode(To.self, from: JSONEncoder().encode(value))
}
