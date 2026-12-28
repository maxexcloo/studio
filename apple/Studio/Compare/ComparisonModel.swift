import Foundation
import Observation
import StudioKit

/// A comparison as it shows and changes.
@Observable
final class ComparisonModel {
  enum State: Equatable {
    case loading, ready, gone
    case failed(String)
  }

  let id: Int
  private(set) var state = State.loading
  private(set) var comparison: CompareComparison?
  private(set) var sides: [Side] = []
  private(set) var matrix: Matrix?
  /// The settings its sides differ in.
  private(set) var differs: [String] = []
  /// The sides' shape on average, which one without a result takes too.
  private(set) var ratio = 1.0

  @ObservationIgnored let jobs: LiveJobs
  @ObservationIgnored private let session: Session
  @ObservationIgnored private var reading: Task<Void, Never>?
  @ObservationIgnored private var stale = false

  init(id: Int, session: Session) {
    self.id = id
    self.session = session
    jobs = LiveJobs(session: session)
  }

  var archived: Bool { comparison?.archivedAt != nil }
  var results: [StoreMedia] { sides.compactMap(\.media) }
  var canPick: Bool { !archived && results.count > 1 }
  var kind: GalleryQuery.Kind { comparison?.variants.first?.kind == "video" ? .video : .image }

  var title: String {
    guard let comparison else { return "Comparison" }
    if !comparison.title.isEmpty, comparison.title != "Comparison" { return comparison.title }
    return differs.contains("Prompt") || comparison.prompt.isEmpty ? "Comparison" : comparison.prompt
  }

  var summary: String {
    guard let comparison else { return "" }
    let held = comparison.variants.count { $0.status == "held" }
    return [
      differs.isEmpty ? "" : "Differs in \(differs.formatted(.list(type: .and).locale(Locale(identifier: "en_AU"))))",
      count(comparison.variants.count, "Variant"),
      held > 0 ? "\(held) Waiting for Your Pick" : "",
      comparison.winnerId == nil ? "" : "Winner Picked",
      archived ? "Archived" : comparison.status == "running" ? "Running" : "",
      comparison.seed.map { "Seed \($0)" } ?? "",
    ].filter { !$0.isEmpty }.joined(separator: " · ")
  }

  // MARK: Reading

  func load() async {
    refresh()
    await reading?.value
  }

  /// Reads it again, once more after a read under way that may predate the change.
  private func refresh() {
    stale = true
    guard reading == nil else { return }
    reading = Task {
      while stale {
        stale = false
        await read()
      }
      reading = nil
    }
  }

  private func read() async {
    do {
      let next = try await session.send(API.getCompareComparisons(id: id))
      for variant in next.variants {
        if let job = variant.jobId, !["queued", "running", "cancelling"].contains(variant.status) {
          jobs.settle(job, status: variant.status, progress: variant.progress, error: variant.error)
        }
      }
      show(next)
      state = .ready
    } catch is CancellationError {
    } catch StudioError.refused(404, _, _) {
      state = .gone
    } catch {
      if comparison == nil { state = .failed(error.localizedDescription) }
    }
  }

  /// Names the sides again, as when the models or LoRAs they name have loaded.
  func rename() { if let comparison { arrange(comparison) } }

  private func show(_ next: CompareComparison) {
    guard next != comparison else { return }
    comparison = next
    arrange(next)
  }

  private func arrange(_ next: CompareComparison) {
    let catalogue = session.catalogue
    let sides = next.sides(modelName: { catalogue.model($0)?.name }, loraName: { catalogue.loras[$0]?.name })
    if sides != self.sides { self.sides = sides }
    let matrix = next.matrix(sides)
    if matrix != self.matrix { self.matrix = matrix }
    differs = next.firstResults.map { Contrast($0).labels } ?? []
    let shapes = sides.compactMap(\.media?.ratio)
    ratio = shapes.isEmpty ? 1 : shapes.reduce(0, +) / Double(shapes.count)
  }

  func receive(_ event: StudioEvent) {
    jobs.receive(event)
    switch event {
    case .compareChanged(let change): if change.id == id { refresh() }
    case .jobDone(let job), .jobFailed(let job), .jobCancelled(let job):
      if comparison?.variants.contains(where: { $0.jobId == job.id }) == true { refresh() }
    case .mediaUpdated(let item), .mediaMarked(let item), .mediaVerdict(let item): change(item)
    case .mediaDeleted(let removed): forget([removed.id])
    case .galleryPurged(let removed): forget(removed.ids)
    case .reset: refresh()
    default: break
    }
  }

  private func change(_ item: StoreMedia) {
    guard var next = comparison else { return }
    for variant in next.variants.indices {
      if let at = next.variants[variant].media.firstIndex(where: { $0.id == item.id }) {
        next.variants[variant].media[at] = item
      }
    }
    show(next)
  }

  private func forget(_ ids: [Int]) {
    guard results.contains(where: { ids.contains($0.id) }) else { return }
    refresh()
  }

  // MARK: Changing

  /// Likes a side as the winner, taking the like from the rest, or clears the pick. Shown at once.
  func pick(_ item: StoreMedia?) async -> Bool {
    guard let before = comparison else { return false }
    var next = before
    next.winnerId = item?.id
    for variant in next.variants.indices {
      for at in next.variants[variant].media.indices {
        let media = next.variants[variant].media[at]
        if media.id == item?.id {
          next.variants[variant].media[at].verdict = GalleryQuery.Rating.star.rawValue
        } else if media.liked, item != nil || media.id == before.winnerId {
          next.variants[variant].media[at].verdict = GalleryQuery.Rating.neutral.rawValue
        }
      }
    }
    show(next)
    let picked = await session.perform {
      _ = try await session.send(API.putCompareComparisonsWinner(id: id, body: ComparePickFormInput(mediaId: item?.id)))
    }
    if !picked { show(before) }
    return picked
  }

  func rename(to title: String) async {
    guard let before = comparison else { return }
    var next = before
    next.title = title
    show(next)
    let renamed = await session.perform {
      _ = try await session.send(API.patchCompareComparisons(id: id, body: CompareTitleFormInput(title: title)))
    }
    if !renamed { show(before) }
  }

  func retry(_ side: Side) async {
    await change { try await session.send(API.postCompareComparisonsVariantsRetry(id: id, position: String(side.variant.position))) }
  }

  /// Makes the rest of the models kept after a scout round, and drops what waits for the others.
  func resume(_ models: [String]) async {
    await change { try await session.send(API.postCompareComparisonsContinue(id: id, body: CompareResumeFormInput(models: models))) }
  }

  /// Adds the first variant's run again, on another model or a new seed.
  func add(_ model: MediaModel? = nil) async {
    await change {
      guard let base = try await session.send(API.getCompareComparisonsRecreate(id: id)).variants.first else { return nil }
      var settings = StoreJobInputInput(base.settings)
      if model == nil { settings.seed = .random(in: 0..<(1 << 31)) } else { settings.loras = nil }
      let variant = CompareVariantInputInput(
        kind: base.kind, label: model?.name ?? "Seed \(settings.seed ?? 0)", model: model?.id ?? base.model,
        provider: model?.provider ?? base.provider, settings: settings)
      return try await session.send(API.postCompareComparisonsVariants(id: id, body: CompareVariantsFormInput(variants: [variant])))
    }
  }

  func archive(_ archive: Bool) async -> Bool {
    let done = await session.perform {
      _ = try await session.send(archive ? API.deleteCompareComparisons(id: id) : API.postCompareComparisonsRestore(id: id))
    }
    if done { refresh() }
    if done, archive { session.say("Comparison Archived", undoes: "Archive Comparison") { Task { _ = await self.archive(false) } } }
    return done
  }

  private func change(_ work: () async throws -> CompareSubmission?) async {
    if await session.perform({ _ = try await work() }) { refresh() }
  }
}

nonisolated extension StoreJobInputInput {
  /// The settings a run was recorded with, to run again.
  init(_ settings: StoreJobInput?) {
    let data = settings.flatMap { try? JSONEncoder().encode($0) }
    self = data.flatMap { try? JSONDecoder().decode(Self.self, from: $0) } ?? StoreJobInputInput()
  }
}
