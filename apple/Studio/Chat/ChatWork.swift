import CoreGraphics
import Foundation
import ImageIO
import Observation
import StudioKit

/// One run a chat queued, which only the tiles waiting on it follow.
@Observable
final class ChatJob: Identifiable {
  let id: Int
  fileprivate(set) var job: StoreJob?
  /// Studio no longer has it, so nothing waits for it.
  fileprivate(set) var gone = false
  /// The picture so far of each result, as a running job steps.
  fileprivate(set) var previews: [Int: CGImage] = [:]

  init(id: Int) { self.id = id }

  var live: Bool { job.map { ["queued", "running", "cancelling"].contains($0.status) } ?? !gone }
  var stoppable: Bool { job.map { $0.status == "queued" || $0.status == "running" } ?? false }
  var results: [CallOutcome.Item] {
    guard let job, job.status == "done" else { return [] }
    return job.results.map { CallOutcome.Item(id: $0.id, kind: $0.kind, width: $0.width, height: $0.height) }
  }
}

/// One item a chat shows, which only its own tiles follow.
@Observable
final class ChatItem: Identifiable {
  let id: Int
  fileprivate(set) var media: StoreMedia?
  fileprivate(set) var gone = false

  init(id: Int) { self.id = id }
}

/// The runs and items chats show, read together in as few requests as they fit and kept current.
@Observable
final class ChatWork {
  @ObservationIgnored private unowned let session: Session
  @ObservationIgnored private var jobs: [Int: ChatJob] = [:]
  @ObservationIgnored private var items: [Int: ChatItem] = [:]
  @ObservationIgnored private var wantedJobs: Set<Int> = []
  @ObservationIgnored private var wantedItems: Set<Int> = []
  @ObservationIgnored private var reading: Task<Void, Never>?
  @ObservationIgnored private var previewing: [Int: Task<Void, Never>] = [:]
  /// Runs a person started from an item, by that item: they join the card it is on.
  private(set) var started: [Int: [Int]] = [:]

  private static let page = 100

  init(session: Session) { self.session = session }

  func job(_ id: Int) -> ChatJob {
    if let job = jobs[id] { return job }
    let job = ChatJob(id: id)
    jobs[id] = job
    wantedJobs.insert(id)
    read()
    return job
  }

  func item(_ id: Int) -> ChatItem {
    if let item = items[id] { return item }
    let item = ChatItem(id: id)
    items[id] = item
    wantedItems.insert(id)
    read()
    return item
  }

  func stop(_ job: ChatJob) {
    let before = job.job
    job.job?.status = "cancelling"
    Task {
      let done = await session.perform { job.job = try await session.send(API.deleteJobs(id: job.id)) }
      if !done { job.job = before }
    }
  }

  // MARK: Reading

  /// Asks once for everything wanted this moment, so a screen of cards is one request.
  private func read() {
    guard reading == nil else { return }
    reading = Task {
      await Task.yield()
      while !wantedJobs.isEmpty || !wantedItems.isEmpty {
        let (jobIDs, itemIDs) = (Self.take(&wantedJobs), Self.take(&wantedItems))
        async let jobs: Void = readJobs(jobIDs)
        async let items: Void = readItems(itemIDs)
        _ = await (jobs, items)
      }
      reading = nil
    }
  }

  private static func take(_ wanted: inout Set<Int>) -> [Int] {
    let ids = Array(wanted.sorted(by: >).prefix(page))
    wanted.subtract(ids)
    return ids
  }

  private func readJobs(_ ids: [Int]) async {
    guard !ids.isEmpty else { return }
    let cache = session.account.cache
    do {
      let page = try await session.send(API.getJobs(id: ids.map(String.init), limit: String(Self.page)))
      for job in page.items { show(job) }
      for id in ids where jobs[id]?.job == nil { jobs[id]?.gone = true }
      await cache.save(page.items.filter { $0.status == "done" })
    } catch {
      for job in await cache.jobs(ids) { show(job) }
      for id in ids where jobs[id]?.job == nil { jobs[id]?.gone = true }
    }
  }

  private func readItems(_ ids: [Int]) async {
    guard !ids.isEmpty else { return }
    let cache = session.account.cache
    do {
      let page = try await session.send(API.getMedia(id: ids.map(String.init), limit: String(Self.page)))
      for item in page.items { items[item.id]?.media = item }
      for id in ids where items[id]?.media == nil { items[id]?.gone = true }
      await cache.save(page.items)
    } catch {
      for id in ids {
        if let item = await cache.item(id) { items[id]?.media = item }
      }
    }
  }

  /// Asks again for what couldn't be read, or may have changed while the app was away.
  private func readAgain() {
    wantedJobs.formUnion(jobs.values.filter { $0.live || $0.gone }.map(\.id))
    wantedItems.formUnion(items.values.filter { $0.media == nil }.map(\.id))
    for job in jobs.values { job.gone = false }
    read()
  }

  // MARK: Events

  func receive(_ event: StudioEvent) {
    switch event {
    case .jobQueued(let job):
      show(job)
      // What a call queued has a card of its own; what a person started from a tile joins that tile's.
      if let parent = job.parentId, job.origin != "chat", items[parent] != nil, started[parent]?.contains(job.id) != true {
        started[parent, default: []].append(job.id)
      }
    case .jobProgress(let job), .jobDone(let job), .jobFailed(let job), .jobFallback(let job), .jobCancelled(let job),
      .jobCancelling(let job):
      show(job)
    case .jobStep(let step):
      guard let job = jobs[step.id], var next = job.job, next.progress != step.progress || next.phase != step.phase else { return }
      next.progress = step.progress
      next.phase = step.phase
      job.job = next
    case .jobPartial(let partial): preview(partial)
    case .mediaUpdated(let item), .mediaMarked(let item), .mediaVerdict(let item): items[item.id]?.media = item
    case .mediaDeleted(let removed): items[removed.id]?.gone = true
    case .galleryPurged(let removed): for id in removed.ids { items[id]?.gone = true }
    case .reset: readAgain()
    default: break
    }
  }

  private func show(_ job: StoreJob) {
    guard let box = jobs[job.id] else { return }
    if box.job != job { box.job = job }
    if job.status != "running", !box.previews.isEmpty { box.previews = [:] }
  }

  /// Reads a running job's newest picture; one that arrives late gives way to the next.
  private func preview(_ partial: QueuePartial) {
    guard let match = partial.url.firstMatch(of: /jobs\/(\d+)\/previews/), let id = Int(match.output.1), let box = jobs[id] else { return }
    previewing[id]?.cancel()
    previewing[id] = Task {
      let request = API.getJobsPreviews(id: String(id), index: String(partial.index))
      guard let data = try? await session.account.client.send(request), let image = await Self.decode(data), !Task.isCancelled else { return }
      if box.job?.status == "running" { box.previews[partial.index] = image }
    }
  }

  @concurrent private static func decode(_ data: Data) async -> CGImage? {
    let options = [kCGImageSourceShouldCacheImmediately: true, kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceThumbnailMaxPixelSize: 640] as CFDictionary
    return CGImageSourceCreateWithData(data as CFData, nil).flatMap { CGImageSourceCreateThumbnailAtIndex($0, 0, options) }
  }
}
