import Foundation
import ImageIO
import Observation
import StudioKit

/// A job in the queue. Its progress and pictures change by themselves, so a step redraws only what shows them.
@Observable
final class QueuedJob: Identifiable {
  let id: Int
  fileprivate(set) var job: StoreJob {
    didSet { read() }
  }
  fileprivate(set) var progress: Int
  fileprivate(set) var phase: String?
  /// Each output so far, by its place.
  fileprivate(set) var pictures: [Int: CGImage] = [:]
  private(set) var title = ""
  /// Why it failed, in one plain sentence.
  private(set) var failure: String?
  /// Its place in Studio's line, counting from 1, and about when it starts.
  fileprivate(set) var place: Int?
  fileprivate(set) var starts: Date?
  /// How many of its items are in the gallery already.
  @ObservationIgnored fileprivate(set) var landed = 0

  /// Its latest moves, from which its pace comes.
  @ObservationIgnored private var marks: [(at: Date, progress: Int)] = []
  @ObservationIgnored fileprivate var wanted: [Int: Int] = [:]
  @ObservationIgnored fileprivate var reading: Set<Int> = []

  fileprivate init(_ job: StoreJob) {
    id = job.id
    self.job = job
    progress = job.progress
    phase = job.phase
    read()
  }

  var live: Bool { job.status == "running" || job.status == "cancelling" }
  var queued: Bool { job.status == "queued" }
  var failed: Bool { job.status == "failed" }
  var began: Date? { job.startedAt.map(Date.init(milliseconds:)) }

  /// When it starts, or tries again, counted down.
  func due(at now: Date) -> String? {
    func clock(_ date: Date) -> String { Duration.seconds(date.timeIntervalSince(now)).formatted(.time(pattern: .minuteSecond)) }
    if failed, let again = job.retryAt.map(Date.init(milliseconds:)) { return again > now ? "Retrying in \(clock(again))" : "Retrying…" }
    if queued, let starts, starts > now { return "~\(clock(starts))" }
    return nil
  }

  private func read() {
    title = job.shortTitle
    failure = failed ? job.reason : nil
  }

  fileprivate func move(to progress: Int, phase: String?) {
    if progress < self.progress { marks = [] }
    if progress > 0, progress != marks.last?.progress {
      marks.append((.now, progress))
      if marks.count > 5 { marks.removeFirst() }
    }
    if progress != self.progress { self.progress = progress }
    if phase != self.phase { self.phase = phase }
  }

  /// Seconds left at the median pace of its last few moves, or of its model's usual time until it has made three.
  func left(at now: Date, usually typical: Double?) -> Double? {
    if marks.count >= 4, let last = marks.last {
      let paces = zip(marks.dropFirst(), marks).map { $0.at.timeIntervalSince($1.at) / Double($0.progress - $1.progress) }.sorted()
      return max(1, Double(100 - last.progress) * paces[paces.count / 2] - now.timeIntervalSince(last.at))
    }
    guard let typical, let began else { return nil }
    let left = typical / 1000 - now.timeIntervalSince(began)
    return left > 0 ? left : nil
  }
}

/// The work waiting, running and failed, kept current by Studio's events.
@Observable
final class Queue {
  private(set) var sections: [QueueSection] = []
  private(set) var state: StoreQueueState?
  private(set) var loaded = false
  private(set) var problem: String?
  /// Files coming onto Radiance's disks, which administrators see.
  private(set) var downloads: [LibraryTitledDownload] = []
  private(set) var services: [HttpapiServiceDiagnostic] = []
  /// How new images share the GPUs, which administrators see.
  private(set) var gpuUse: PluginAppSetting?
  /// Each model's usual run time in milliseconds.
  private(set) var times: [String: Double] = [:]
  /// The running job oldest at work, whose progress shows wherever the person is.
  private(set) var running: QueuedJob?
  private(set) var waiting = 0
  private(set) var failures = 0
  /// The job Activity opens at, wherever it is shown.
  var opening: Int?

  /// The runs under way or waiting, a tile each in the gallery.
  private(set) var pending: [PendingRun] = []

  @ObservationIgnored private unowned let session: Session
  @ObservationIgnored private var jobs: [Int: QueuedJob] = [:]
  /// When each job that left was last heard of, so a slower, older copy doesn't bring it back.
  @ObservationIgnored private var gone: [Int: Int] = [:]
  /// Every job each run has shown, so its count and numbering outlast the finished ones.
  @ObservationIgnored private var seen: [Int: [Int: StoreJob]] = [:]
  /// The runs asked for here, whose end is said, with what has come of each.
  @ObservationIgnored private var awaited: [Int: [StoreJob]] = [:]
  @ObservationIgnored private var listening: UUID?
  @ObservationIgnored private var refreshing: Task<Void, Never>?
  @ObservationIgnored private var arranging = false
  @ObservationIgnored private var moving: Task<Void, Never>?

  init(session: Session) { self.session = session }

  func start() { listening = session.listen { [weak self] in self?.receive($0) } }

  func stop() {
    refreshing?.cancel()
    if let listening { session.unlisten(listening) }
  }

  subscript(id: Int) -> QueuedJob? { jobs[id] }

  /// The work waiting, running and failed on any of some items, newest first.
  func working(on items: Set<Int>) -> [QueuedJob] {
    // Read for its changes alone, as the jobs aren't watched.
    _ = sections
    return jobs.values.filter { $0.job.parentId.map(items.contains) ?? false }.sorted { $0.id > $1.id }
  }

  var isEmpty: Bool { sections.isEmpty && downloads.isEmpty }
  var paused: Bool { state?.paused == true || state?.held == true }

  /// The share done of the files coming down, while any are.
  var received: Double? {
    let coming = downloads.filter { $0.state == "downloading" && ($0.total ?? 0) > 0 }
    let total = coming.reduce(0) { $0 + ($1.total ?? 0) }
    return total > 0 ? Double(coming.reduce(0) { $0 + $1.received }) / Double(total) : nil
  }

  // MARK: Reading

  /// Reads the whole queue, as when Studio's events begin or were missed.
  func refresh() {
    refreshing?.cancel()
    refreshing = Task {
      do {
        async let state = session.send(API.getQueue())
        var found: [StoreJob] = []
        var cursor: String?
        repeat {
          let page = try await session.send(API.getJobs(cursor: cursor, limit: "100", status: "queued,running,cancelling,failed"))
          found += page.items
          cursor = page.nextCursor
        } while cursor?.isEmpty == false
        let read = Set(found.map(\.id))
        let now = Int(Date.now.timeIntervalSince1970 * 1000)
        // One queued while this was read isn't in it, and isn't gone.
        for (id, entry) in jobs where !read.contains(id) && now - entry.job.updatedAt > 10_000 { jobs[id] = nil }
        for job in found { take(job) }
        self.state = try await state
        problem = nil
        loaded = true
        arrange()
      } catch is CancellationError {
        return
      } catch {
        if !Task.isCancelled { problem = error.localizedDescription }
      }
      if let times = try? await session.send(API.getModelsTimes()) {
        self.times = times
        lineUp()
      }
      if session.administrator, let list = try? await session.send(API.getLibraryDownloads()) { downloads = list.downloads }
    }
  }

  func readServices() async {
    if let list = try? await session.send(API.getServicesStatus()) { services = list }
  }

  func readGPUUse() async {
    if let all = try? await session.send(API.getAdminSettings()) { gpuUse = all.first { $0.key == Self.gpuUseKey } }
  }

  private static let gpuUseKey = "radiance.gpu-use"

  private func receive(_ event: StudioEvent) {
    switch event {
    case .jobQueued(let job), .jobFailed(let job), .jobCancelling(let job), .jobFallback(let job), .jobProgress(let job),
      .jobDone(let job), .jobCancelled(let job):
      if take(job) { arrange() }
    case .jobStep(let step):
      jobs[step.id]?.move(to: step.progress, phase: step.phase)
      if waiting > 0, linedUp.timeIntervalSinceNow < -5 { lineUp() }
    case .jobPartial(let partial): show(partial)
    case .mediaCreated(let item): landed(item)
    case .queueMoved(let moved):
      moved.forEach { take($0) }
      arrange()
    case .queueState(let state):
      self.state = state
      arrange()
      if drifted { again() }
    case .queueCleared, .reset: again()
    case .libraryDownload(let download):
      if let before = downloads.first(where: { $0.id == download.id }), before.underWay { tell(download) }
      if let at = downloads.firstIndex(where: { $0.id == download.id }) { downloads[at] = download } else { downloads.insert(download, at: 0) }
    default: break
    }
  }

  /// Says a file that was on its way has come, or hasn't.
  private func tell(_ file: LibraryTitledDownload) {
    if file.state == "done" { session.say("\(file.shownTitle) \(file.from == nil ? "is ready" : "moved")", .finished) }
    if file.state == "failed" { session.say("\(file.shownTitle) didn't \(file.from == nil ? "download" : "move")", .failed) }
  }

  /// Takes a job's news unless later news came first. Returns whether the list changes shape.
  @discardableResult private func take(_ job: StoreJob) -> Bool {
    if let known = jobs[job.id]?.job.updatedAt ?? gone[job.id], known > job.updatedAt { return false }
    guard ["queued", "running", "cancelling", "failed"].contains(job.status) else {
      gone[job.id] = job.updatedAt
      if job.status == "done" { awaited[job.groupId]?.append(job) }
      guard let entry = jobs.removeValue(forKey: job.id) else { return false }
      // A screen still open on it says how it ended.
      entry.job = job
      return true
    }
    guard let entry = jobs[job.id] else {
      jobs[job.id] = QueuedJob(job)
      return true
    }
    let before = entry.job
    if before != job { entry.job = job }
    entry.move(to: job.progress, phase: job.phase)
    return before.status != job.status || before.line != job.line || before.groupId != job.groupId || before.model != job.model
  }

  /// Whether the jobs here disagree with Studio's counts, as after a retry replaces a failure without its own event.
  private var drifted: Bool {
    guard loaded, let state else { return false }
    let all = jobs.values
    return all.count { $0.queued } != state.queued || all.count { $0.live } != state.running
      || all.count { $0.failed } != state.failed
  }

  @ObservationIgnored private var asking: Task<Void, Never>?
  private func again() {
    asking?.cancel()
    asking = Task {
      guard (try? await Task.sleep(for: .milliseconds(300))) != nil else { return }
      refresh()
    }
  }

  /// Lists the jobs again once whatever arrived together has been taken in.
  private func arrange() {
    guard !arranging else { return }
    arranging = true
    Task {
      arranging = false
      for entry in jobs.values { seen[entry.job.groupId, default: [:]][entry.id] = entry.job }
      let groups = Dictionary(grouping: jobs.values, by: \.job.groupId)
      seen = seen.filter { groups[$0.key] != nil }
      for (group, shown) in seen {
        // One that left while waiting was stopped, and a failure that left was cleared: neither is done.
        for (id, job) in shown where jobs[id] == nil && job.status != "running" { seen[group]?[id] = nil }
      }
      let next = QueueSection.all(jobs.values, seen: seen, state: state)
      if next != sections { sections = next }
      let live = jobs.values.filter(\.live).min { $0.id < $1.id }
      if live !== running { running = live }
      let counts = (jobs.values.count { $0.queued }, jobs.values.count { $0.failed && !$0.job.stale })
      if waiting != counts.0 { waiting = counts.0 }
      if failures != counts.1 { failures = counts.1 }
      line(up: groups)
      tellWhatCame(groups)
      lineUp()
    }
  }

  // MARK: Runs under way

  /// Lists each run's tile: what is running first, then what waits, in Studio's line.
  private func line(up groups: [Int: [QueuedJob]]) {
    let runs = groups.values.compactMap(PendingRun.init).sorted { $0.jobs[0].job.precedes($1.jobs[0].job) }
    let next = runs.filter { $0.jobs[0].live } + runs.filter { !$0.jobs[0].live }
    if next != pending { pending = next }
  }

  /// Takes the place of a run's tile the moment its last item arrives, rather than when its job then ends.
  private func landed(_ item: StoreMedia) {
    let entry = pending.lazy.flatMap(\.jobs).first {
      $0.live && $0.job.kind == item.kind && $0.job.origin == item.origin && ($0.job.setId == nil || $0.job.setId == item.setId)
        && $0.job.model == item.model && $0.landed < ($0.job.requestSummary?.count ?? 1)
    }
    guard let entry else { return }
    entry.landed += 1
    pending = pending.compactMap { PendingRun($0.jobs) }
  }

  /// Follows jobs just asked for here, to say when they have come.
  func await(_ jobs: [StoreJob]) {
    for job in jobs where awaited[job.groupId] == nil { awaited[job.groupId] = [] }
  }

  private func tellWhatCame(_ groups: [Int: [QueuedJob]]) {
    for (group, done) in awaited {
      let left = groups[group] ?? []
      // One that will try again by itself isn't over.
      guard loaded, !left.contains(where: { !$0.failed || $0.job.retryAt != nil }), !done.isEmpty || !left.isEmpty else { continue }
      awaited[group] = nil
      let ids = done.flatMap { job in job.action == "upscale" ? [job.parentId].compactMap(\.self) : job.results.map(\.id) }
      if let first = ids.first, let kind = done.first?.kind {
        let what = done[0].action == "upscale" ? "Upscale" : kind == "video" ? "Video" : kind == "audio" ? "Audio" : "Image"
        session.say(ids.count == 1 ? "\(what) Ready" : "\(ids.count) \(what)\(kind == "audio" ? "" : "s") Ready", .finished, action: "View") { [session] in
          session.router.leave(for: .item(ItemRoute(id: first, ids: ids)))
        }
      } else if let failed = left.first {
        session.say(failed.failure ?? failed.job.reason, .failed, action: "View") { [session, self] in session.router.show(job: failed.id, in: self) }
      }
    }
  }

  @ObservationIgnored private var linedUp = Date.distantPast

  /// Works out each waiting job's place and about when it starts. Local and cloud work each keep a line, and work
  /// that is held lets the rest past.
  private func lineUp() {
    let now = Date.now
    linedUp = now
    func usual(_ job: StoreJob) -> Double {
      times[job.model].map { $0 / 1000 } ?? (job.kind == "video" ? 90 : job.kind == "audio" ? 30 : 20)
    }
    var ahead: [Bool: Double] = [:]
    for entry in jobs.values where entry.live {
      let left = entry.left(at: now, usually: usual(entry.job) * 1000) ?? (entry.began == nil ? usual(entry.job) : 0)
      let cloud = entry.job.provider == .cloud
      ahead[cloud] = min(ahead[cloud] ?? left, left)
    }
    // Behind work stuck for a card, memory or storage there is no telling when the rest starts.
    var stuck: Set<Bool> = []
    for (index, entry) in jobs.values.filter(\.queued).sorted(by: { $0.job.precedes($1.job) }).enumerated() {
      let cloud = entry.job.provider == .cloud
      let wait = ahead[cloud] ?? 0
      let held = holds(entry.job)
      if entry.job.stuck, !held, ahead[cloud] == nil { stuck.insert(cloud) }
      let starts = paused || held || wait < 1 || stuck.contains(cloud) ? nil : now.addingTimeInterval(wait)
      if entry.place != index + 1 { entry.place = index + 1 }
      // A second or two either way isn't worth drawing the row again.
      if (starts == nil) != (entry.starts == nil) || abs(starts?.timeIntervalSince(entry.starts ?? now) ?? 0) > 3 { entry.starts = starts }
      if !held { ahead[cloud] = wait + usual(entry.job) }
    }
  }

  /// Whether a job's run is paused, or its model is held there after failing.
  func holds(_ job: StoreJob) -> Bool {
    guard let state else { return false }
    return state.heldGroups.contains(job.groupId) || state.heldModels.contains { $0.group == job.groupId && $0.model == job.model }
  }

  // MARK: Pictures so far

  private func show(_ partial: QueuePartial) {
    guard let match = partial.url.firstMatch(of: /jobs\/(\d+)\/previews/), let id = Int(match.1), let entry = jobs[id] else { return }
    entry.wanted[partial.index] = partial.step
    guard entry.reading.insert(partial.index).inserted else { return }
    // A step arriving while one is read waits for it, so quick steps don't pile up.
    Task {
      while let step = entry.wanted.removeValue(forKey: partial.index), jobs[id] != nil {
        _ = step
        if let data = try? await session.account.client.send(API.getJobsPreviews(id: String(id), index: String(partial.index))),
          let image = await Self.picture(data)
        {
          entry.pictures[partial.index] = image
        }
      }
      entry.reading.remove(partial.index)
    }
  }

  @concurrent private nonisolated static func picture(_ data: Data) async -> CGImage? {
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceThumbnailMaxPixelSize: 1200,
    ]
    return CGImageSourceCreateWithData(data as CFData, nil).flatMap { CGImageSourceCreateThumbnailAtIndex($0, 0, options as CFDictionary) }
  }

  // MARK: Acting

  func cancel(_ id: Int) {
    act {
      let job = try await self.session.send(API.deleteJobs(id: id))
      if self.take(job) { self.arrange() }
      self.again()
    }
  }
  func retry(_ id: Int) { act { _ = try await self.session.send(API.postJobsRetry(id: id)) } }
  func retrySmaller(_ id: Int) { act { _ = try await self.session.send(API.postJobsSmaller(id: id)) } }
  func makeLocally(_ id: Int) { act { _ = try await self.session.send(API.postJobsLocal(id: id)) } }
  func stopAll() { act { _ = try await self.session.send(API.postQueueCancel()) } }
  func clearFailed(_ groups: [Int]) {
    act { for group in groups { _ = try await self.session.send(API.deleteQueueGroupsFailed(group: group)) } }
  }
  func retryFailed(_ groups: [Int]) {
    act {
      var outcomes: [QueueRetryOutcome] = []
      for group in groups { outcomes += try await self.session.send(API.postQueueGroupsRetryFailed(group: group)) }
      self.report(outcomes)
    }
  }
  func pause(_ paused: Bool) { act { self.state = try await self.session.send(API.putQueue(body: HttpapiPauseFormInput(paused: paused))) } }
  func pause(group: Int, _ paused: Bool) {
    act {
      self.state = try await self.session.send(paused ? API.postQueueGroupsPause(group: group) : API.postQueueGroupsResume(group: group))
    }
  }
  func stop(group: Int) { act { _ = try await self.session.send(API.postQueueGroupsCancel(group: group)) } }
  func stopWaiting(group: Int) { act { _ = try await self.session.send(API.postQueueGroupsCancelWaiting(group: group)) } }
  func retryHeld(group: Int, switching: Bool) {
    act {
      self.report(try await self.session.send(API.postQueueGroupsRetryHeld(group: group, body: HttpapiHeldFormInput(switch: switching))))
    }
  }
  func use(gpu use: String) {
    let before = gpuUse
    gpuUse?.value = .string(use)
    Task {
      let saved = await session.perform {
        let all = try await session.send(API.putAdminSettings(key: Self.gpuUseKey, body: PluginSettingChangeInput(value: .string(use))))
        gpuUse = all.first { $0.key == Self.gpuUseKey }
      }
      if !saved { gpuUse = before }
    }
  }
  func speed(group: Int, _ speed: String) {
    act { _ = try await self.session.send(API.putQueueGroupsSpeed(group: group, body: HttpapiSpeedFormInput(speed: speed))) }
  }

  /// Puts waiting jobs before or after others in Studio's line, here at once and then there.
  func move(_ ids: [Int], before: [Int] = [], after: [Int] = []) {
    let line = jobs.values.filter(\.queued).sorted { $0.job.precedes($1.job) }.map(\.id)
    let rest = line.filter { !ids.contains($0) }
    let place =
      before.compactMap(rest.firstIndex).min() ?? after.compactMap(rest.firstIndex).max().map { $0 + 1 } ?? 0
    var next = rest
    next.insert(contentsOf: ids, at: place)
    for (at, id) in next.enumerated() { jobs[id]?.job.line = at + 1 }
    arrange()
    let earlier = moving
    moving = Task {
      // Each place counts from the line the last move left.
      await earlier?.value
      let moved = await session.perform {
        for job in try await session.send(API.patchQueuePosition(body: HttpapiMoveFormInput(ids: ids, position: place))) { take(job) }
        arrange()
      }
      if !moved { refresh() }
    }
  }

  func stopDownload(_ id: String) {
    act {
      _ = try await self.session.send(API.deleteLibraryDownloads(id: id))
      self.downloads = try await self.session.send(API.getLibraryDownloads()).downloads
    }
  }

  /// Starts a download or a move again; its checksum lets a stopped download pick up where it left off.
  func again(_ file: LibraryTitledDownload) {
    act {
      if let from = file.from {
        _ = try await self.session.send(API.postLibraryMoves(body: AgentMoveInput(from: from, name: file.name, to: file.modelDir ?? "")))
      } else {
        _ = try await self.session.send(
          API.postLibraryFiles(
            body: LibraryDownloadFormInput(
              directory: file.directory, modelDir: file.modelDir, name: file.name, sha256: file.sha256, url: file.url)))
      }
      self.downloads = try await self.session.send(API.getLibraryDownloads()).downloads
    }
  }

  private func act(_ work: @escaping () async throws -> Void) { Task { await session.perform(work) } }

  /// A job Studio refused to retry stays failed, so its reason shows.
  private func report(_ outcomes: [QueueRetryOutcome]) {
    if let refused = outcomes.lazy.compactMap(\.error).first { session.problem = refused }
  }
}
