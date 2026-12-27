import Foundation
import Observation
import StudioKit

/// Every Iterate session, what is being made in them, and what is being typed: kept while signed in,
/// so a step being written survives leaving its session.
@Observable
final class IterateStore {
  /// What the prompt field holds: a change, a step's own prompt, or what to vary in one.
  enum Mode: Equatable {
    case change, editing
    case varying(String)
  }

  enum State: Equatable {
    case loading, ready
    case failed(String)
  }

  private(set) var trails: [TrailSummary] = []
  private(set) var state = State.loading
  /// Counts the changes to what is sent and being made, for open sessions to arrange themselves by.
  private(set) var changes = 0
  @ObservationIgnored private(set) var pending: [PendingStep] = [] { didSet { list() } }
  /// The sessions' jobs, by ID. Progress is `live`'s, so it never redraws a session.
  @ObservationIgnored private(set) var jobs: [Int: StoreJob] = [:] { didSet { list() } }
  /// The next step's prompt, references, LoRAs and settings, held as the composer holds a draft.
  @ObservationIgnored let next: Composer
  var draft: Draft {
    get { next.draft }
    set { next.draft = newValue }
  }
  var mode = Mode.change
  /// Why the last step came to nothing.
  var failure: String?
  /// The chat model chosen to rewrite changes; empty follows Studio's.
  var chosenWriter = UserDefaults.standard.string(forKey: "iterate.writer") ?? "" {
    didSet { UserDefaults.standard.set(chosenWriter, forKey: "iterate.writer") }
  }
  private(set) var writers: [(id: String, name: String)] = []

  @ObservationIgnored let live: LiveJobs
  @ObservationIgnored private unowned let session: Session
  @ObservationIgnored private var sets: [StoreGallerySet] = []
  @ObservationIgnored private var reading: Task<Void, Never>?
  @ObservationIgnored private var written: [Int: ChatTrailStepWritten] = [:]

  private static let mostVariations = 8

  init(session: Session) {
    self.session = session
    live = LiveJobs(session: session)
    next = Composer(session: session, keeps: false)
    _ = session.listen { [weak self] in self?.receive($0) }
  }

  /// The model that rewrites changes, empty where nothing can: a change is then sent as typed.
  var writer: String {
    guard session.catalogue.writes else { return "" }
    return writers.contains { $0.id == chosenWriter } ? chosenWriter : session.catalogue.writer
  }

  func trail(_ id: String) -> TrailSummary? { trails.first { $0.id == id } }

  /// Whether a session has a step still being written, which has no job to stop yet.
  func writing(_ id: String) -> Bool { pending.contains { $0.trail == id && $0.jobs.isEmpty } }

  // MARK: Reading

  func load() async {
    refresh()
    await reading?.value
  }

  private func refresh(after pause: Duration = .zero) {
    reading?.cancel()
    reading = Task {
      if pause != .zero { try? await Task.sleep(for: pause) }
      guard !Task.isCancelled else { return }
      await read()
    }
  }

  private func read() async {
    do {
      async let queued = queue()
      var all: [StoreGallerySet] = []
      var cursor: String?
      repeat {
        let page = try await session.send(API.getSets(cursor: cursor, kind: "image", limit: "100", originRefPrefix: Trail.prefix))
        all += page.items
        cursor = page.nextCursor.flatMap { $0.isEmpty ? nil : $0 }
      } while cursor != nil
      sets = all
      let mine = Set(pending.flatMap(\.jobs))
      var next = jobs.filter { mine.contains($0.key) }
      for job in try await queued where job.originRef?.hasPrefix(Trail.prefix) == true { next[job.id] = job }
      jobs = next
      state = .ready
    } catch is CancellationError {
    } catch {
      if trails.isEmpty { state = .failed(error.localizedDescription) }
    }
    if writers.isEmpty, session.catalogue.writes, let text = try? await session.send(API.getChatModels()) {
      writers = text.data.compactMap { model in
        model.fields["id"]?.text.map { ($0, model.fields["name"]?.text ?? $0) }
      }
    }
  }

  private func queue() async throws -> [StoreJob] {
    var all: [StoreJob] = []
    var cursor: String?
    repeat {
      let page = try await session.send(API.getJobs(cursor: cursor, limit: "100", status: "queued,running,cancelling,failed"))
      all += page.items
      cursor = page.nextCursor.flatMap { $0.isEmpty ? nil : $0 }
    } while cursor != nil
    return all
  }

  private func list() {
    changes += 1
    let next = TrailSummary.all(sets: sets, pending: pending, jobs: jobs)
    if next != trails { trails = next }
  }

  private func receive(_ event: StudioEvent) {
    live.receive(event)
    switch event {
    case .jobQueued(let job), .jobProgress(let job), .jobCancelling(let job), .jobDone(let job), .jobFailed(let job),
      .jobCancelled(let job), .jobFallback(let job):
      guard job.originRef?.hasPrefix(Trail.prefix) == true else { return }
      let known = jobs[job.id]
      if known?.status != job.status || known?.setId != job.setId { jobs[job.id] = job }
      if !job.underWay { refresh(after: .milliseconds(400)) }
    case .mediaCreated(let item):
      if item.originRef?.hasPrefix(Trail.prefix) == true { refresh(after: .milliseconds(400)) }
    case .mediaDeleted, .galleryPurged: if !trails.isEmpty { refresh(after: .milliseconds(400)) }
    case .setUpdated(let set):
      if let at = sets.firstIndex(where: { $0.id == set.id }) {
        sets[at] = set
        list()
      }
    case .chatTrailStep(let step): settle(step)
    case .reset: refresh()
    default: break
    }
  }

  // MARK: Typing

  /// Puts a step's prompt in the field to rewrite.
  func edit(_ prompt: String) {
    var written = draft
    written.prompt = prompt
    // A change being typed can be put back; an edit or something to vary goes with its mode.
    if mode == .change, !draft.prompt.isEmpty { next.replace(with: written, why: "Draft replaced") } else { draft = written }
    mode = .editing
  }

  /// Puts back the change a prompt to edit took the place of.
  func undo() {
    next.undo()
    mode = .change
  }

  /// Has the field ask what to vary in a prompt.
  func vary(_ prompt: String) {
    if mode == .editing { draft.prompt = "" }
    mode = .varying(prompt)
  }

  /// Drops the prompt being edited or varied, so the field takes a change again.
  func cancelMode() {
    guard mode != .change else { return }
    next.settle()
    draft.prompt = ""
    mode = .change
  }

  /// The session last open, which a picture or another screen over it leaves as it was.
  @ObservationIgnored private var last: String?

  /// Tidies what the last session left as another opens: its finished steps, and a prompt being edited or varied.
  func opened(_ trail: String) {
    defer { last = trail }
    guard let last, last != trail else { return }
    let left = pending.filter { $0.jobs.isEmpty || $0.jobs.contains { jobs[$0]?.underWay ?? true } }
    if left != pending { pending = left }
    failure = nil
    cancelMode()
  }

  // MARK: Sending

  /// Sends one step; its tiles show at once and fill in as its results arrive. After the first step,
  /// what was typed is a change: Studio rewrites the last step's prompt with it and runs the step on
  /// that. A prompt being varied runs a job for each prompt written, all in one step.
  func send(to trail: String, after latest: String, on model: MediaModel, count: Int) async {
    let typed = draft.prompt.trimmingCharacters(in: .whitespacesAndNewlines)
    let (kept, mode) = (draft.prompt, mode)
    var request = draft.request(on: model, count: count, seconds: 0)
    var varying: String?
    if case .varying(let prompt) = mode { varying = prompt }
    // A step's prompt edited or varied is sent as written, though the guide's negative prompt still follows Follow Guides.
    if mode != .change {
      request.enhance = "off"
      request.enhanceAddOns = (draft.addOns ?? session.catalogue.preferences?.enhanceAddOns)?.filter { $0 == "guides" }
    }
    let base = varying ?? latest
    let writer = writer
    let writing = varying != nil || (mode != .editing && !base.isEmpty && !writer.isEmpty && !typed.isEmpty)
    let variants = count > 1 ? min(Self.mostVariations, count) : 4
    let sides = ModelProfile.sides(draft.size) ?? model.caps.defaultSize.flatMap(ModelProfile.sides)
    // Two in a millisecond would share a key.
    let key = max(Int(Date.now.timeIntervalSince1970 * 1000), (pending.first?.key ?? 0) + 1)
    let title = varying.map { _ in Self.title(typed) }
    pending.insert(
      PendingStep(
        key: key, trail: trail, writing: writing, prompt: varying ?? typed, change: title, count: varying == nil ? count : variants,
        ratio: sides.map { Double($0.w) / Double($0.h) } ?? 1, varied: varying != nil), at: 0)
    draft.prompt = ""
    next.settle()
    self.mode = .change
    failure = nil

    do {
      if writing {
        _ = try await session.send(
          API.postChatAssistantTrailStep(
            body: ChatTrailStepInputInput(
              basePrompt: base, change: typed.isEmpty ? nil : typed,
              job: ChatTrailJobInput(kind: "image", model: model.id, provider: model.provider, request: request), key: String(key),
              model: writer, title: title, trail: Trail.prefix + trail, variants: variants, vary: varying != nil)))
        steps[key] = (kept, mode)
        // Its event can come ahead of the answer.
        if let done = written.removeValue(forKey: key) { settle(done) }
      } else {
        let job = try await session.send(
          API.postJobs(
            body: HttpapiJobFormInput(
              kind: "image", model: model.id, provider: model.provider, request: request, trail: Trail.prefix + trail)))
        if jobs[job.id] == nil { jobs[job.id] = job }
        change(key) { $0.jobs = [job.id] }
      }
    } catch {
      drop(key)
      failed(error.localizedDescription, kept, mode)
    }
  }

  /// What was typed for each step still being written, to put back if it comes to nothing.
  @ObservationIgnored private var steps: [Int: (typed: String, mode: Mode)] = [:]

  private static func title(_ typed: String) -> String {
    if typed.isEmpty { return "Vary" }
    return typed.firstMatch(of: /^(vary|random|different)/.ignoresCase()) == nil ? "Vary \(typed)" : typed
  }

  private func settle(_ done: ChatTrailStepWritten) {
    guard let key = Int(done.key), pending.contains(where: { $0.key == key }) else { return }
    guard let sent = steps.removeValue(forKey: key) else { return written[key] = done }
    if let error = done.error, !error.isEmpty {
      drop(key)
      return failed(error, sent.typed, sent.mode)
    }
    change(key) {
      $0.jobs = done.jobIds
      $0.writing = false
      if let prompt = done.prompt { $0.prompt = prompt }
      $0.change = done.change
      $0.varied = done.varied
      if done.varied { $0.count = done.jobIds.count }
    }
    refresh()
  }

  private func failed(_ message: String, _ typed: String, _ mode: Mode) {
    failure = message
    guard draft.prompt.isEmpty, self.mode == .change else { return }
    draft.prompt = typed
    self.mode = mode
  }

  private func change(_ key: Int, _ edit: (inout PendingStep) -> Void) {
    guard let at = pending.firstIndex(where: { $0.key == key }) else { return }
    edit(&pending[at])
  }

  private func drop(_ key: Int) { pending.removeAll { $0.key == key } }

  func drop(_ step: Step) { if step.id.hasPrefix("sent:"), let key = Int(step.id.dropFirst(5)) { drop(key) } }

  // MARK: Organising

  func pin(_ trail: TrailSummary) async {
    await update(trail, HttpapiSetFormInput(pinned: !trail.pinned)) { $0.pinned = !trail.pinned }
  }

  func rename(_ trail: TrailSummary, to title: String) async {
    await update(trail, HttpapiSetFormInput(title: title)) { if !title.isEmpty { $0.name = title } }
  }

  private func update(_ trail: TrailSummary, _ form: HttpapiSetFormInput, showing edit: (inout StoreGallerySet) -> Void) async {
    guard let first = trail.first, let at = sets.firstIndex(where: { $0.id == first }) else { return }
    let before = sets[at]
    edit(&sets[at])
    list()
    let done = await session.perform { _ = try await session.send(API.putSets(set: first, body: form)) }
    if done {
      refresh()
    } else if let at = sets.firstIndex(where: { $0.id == first }) {
      sets[at] = before
      list()
    }
  }

  // MARK: Deleting

  /// Stops a step's jobs, then deletes its results and the clips animated from them.
  func delete(_ step: Step) async {
    let pictures = Set(step.items.map(\.id))
    await session.perform {
      var stopping = Dictionary(step.jobs.map { ($0.id, $0) }) { first, _ in first }
      for job in try await queue() where job.setId.map({ "set:\($0)" }) == step.id || job.parentId.map(pictures.contains) == true {
        stopping[job.id] = job
      }
      let saved = await stop(Array(stopping.values))
      let ids = Set(step.items.map(\.id) + saved)
      if !ids.isEmpty { await session.delete(ids.sorted()) }
      drop(step)
      for job in stopping.keys { jobs[job] = nil }
    }
    refresh()
  }

  func delete(_ ids: Set<String>) async {
    pending.removeAll { ids.contains($0.trail) }
    await session.perform {
      let refs = Set(ids.map { Trail.prefix + $0 })
      _ = await stop(try await queue().filter { refs.contains($0.originRef ?? "") })
      jobs = jobs.filter { !refs.contains($0.value.originRef ?? "") }
      for ref in refs {
        let all = try await session.send(API.getMedia(ids: "true", originRef: ref, review: "any", verdict: "any")).ids
        // The most items one request takes.
        for start in stride(from: 0, to: all.count, by: 100) {
          await session.delete(Array(all[start..<min(start + 100, all.count)]))
        }
      }
    }
    refresh()
  }

  /// Stops jobs still making results, and clears failed ones so they don't run again by themselves.
  /// Returns the results of jobs already saving theirs, once saved, as those can't be stopped.
  private func stop(_ jobs: [StoreJob]) async -> [Int] {
    var saved: [Int] = []
    for job in jobs where ["queued", "running", "failed"].contains(job.status) {
      do {
        _ = try await session.send(API.deleteJobs(id: job.id))
      } catch StudioError.refused(409, _, _) {
        saved += await results(of: job.id)
      } catch {}
    }
    return saved
  }

  private func results(of id: Int) async -> [Int] {
    for _ in 0..<60 {
      guard let job = try? await session.send(API.getJobs(id: id)) else { return [] }
      if !["queued", "running", "cancelling"].contains(job.status) { return job.results.map(\.id) }
      guard (try? await Task.sleep(for: .seconds(1))) != nil else { return [] }
    }
    return []
  }
}
