import StudioKit
import SwiftUI

/// One job in the queue: its picture so far, what it is and where it is up to, with its main action beside it.
struct JobRow: View {
  @Environment(\.dynamicTypeSize) private var type
  @Environment(Session.self) private var session
  let entry: QueuedJob
  let section: QueueSection
  /// The run it is listed in, which already says who asked and on which model.
  let run: QueueRun?
  /// The reason to wait its run's heading gives for every job.
  let said: String

  private var job: StoreJob { entry.job }
  private var model: String { session.catalogue.model(job.model)?.name ?? "" }

  /// Whether its run's heading says all there is to say but its title, so it takes one line.
  private var short: Bool { run != nil && entry.queued && detail.isEmpty && job.fallback?.isEmpty != false && job.enhanceSkipped != true }

  var body: some View {
    NavigationLink(value: entry.id) {
      HStack(spacing: 12) {
        JobPicture(entry: entry).frame(width: 48, height: short ? 28 : 48).clipShape(.thumbnail)
        VStack(alignment: .leading, spacing: 3) {
          Text(run?.title(of: entry, model: model) ?? entry.title).font(.subheadline).lineLimit(type.isAccessibilitySize ? 3 : 1)
          if !detail.isEmpty { Text(detail).font(.caption).foregroundStyle(.secondary).monospacedDigit().lineLimit(type.isAccessibilitySize ? 3 : 1) }
          if entry.live { JobProgress(entry: entry) }
          if let failure = entry.failure { Text(failure).font(.caption).foregroundStyle(.red) }
          JobRemarks(job: job).font(.caption)
          if entry.failed { FlowLayout(spacing: 8) { Recovery(job: job) }.buttonStyle(.bordered).controlSize(.small) }
        }
        Spacer(minLength: 0)
        if entry.starts != nil || (entry.failed && job.retryAt != nil) {
          TimelineView(.periodic(from: .now, by: 1)) { time in
            if let due = entry.due(at: time.date) {
              Text(due).font(.caption).foregroundStyle(.secondary).monospacedDigit()
                .accessibilityLabel(entry.queued ? "Starts in \(due)" : due)
            }
          }
        }
        action.labelStyle(.iconOnly).buttonStyle(.borderless)
      }
    }
    .swipeActions(edge: .trailing) {
      Button(entry.failed ? "Clear" : "Stop", systemImage: entry.failed ? "xmark" : "stop.fill", role: .destructive) {
        session.queue.cancel(entry.id)
      }
    }
    .swipeActions(edge: .leading) {
      if entry.failed, job.retryable {
        Button("Retry", systemImage: "arrow.clockwise") { session.queue.retry(entry.id) }.tint(.accentColor)
      } else if entry.queued, section.runs.count > 1 || run != nil {
        Button("Move to Front", systemImage: "arrow.up.to.line") { toFront() }.tint(.accentColor)
      }
    }
    .contextMenu {
      if entry.queued, section.runs.count > 1 || run != nil {
        Button("Move to Front", systemImage: "arrow.up.to.line") { toFront() }
        Button("Move to Back", systemImage: "arrow.down.to.line") { toBack() }
      }
      JobMenu(entry: entry)
    }
    .accessibilityElement(children: .combine)
  }

  @ViewBuilder private var action: some View {
    if entry.failed {
      if job.retryable { Button("Retry", systemImage: "arrow.clockwise") { session.queue.retry(entry.id) }.help("Retry") }
      Button("Clear", systemImage: "xmark") { session.queue.cancel(entry.id) }.help("Clear")
    } else {
      Button("Stop", systemImage: "stop.fill") { session.queue.cancel(entry.id) }
        .disabled(job.status == "cancelling")
        .help("Stop")
    }
  }

  private func toFront() {
    if let first = section.runs.lazy.flatMap(\.waiting).first, first.id != entry.id { session.queue.move([entry.id], before: [first.id]) }
  }

  private func toBack() {
    if let last = section.runs.last(where: { !$0.waiting.isEmpty })?.waiting.last, last.id != entry.id { session.queue.move([entry.id], after: [last.id]) }
  }

  private var detail: String {
    let model = session.catalogue.model(job.model)
    let why = job.reasonToWait(loading: model?.status == .loading)
    var parts: [String] = []
    if !why.isEmpty { if why != said { parts.append(why) } } else if run == nil || (run?.comparison == false && job.model != run?.first.model) {
      parts.append(model?.name ?? "")
    }
    guard run == nil else { return parts.joined(separator: " · ") }
    if let speed = job.speedName(twoWays: model?.twoWays == true) { parts.append(speed) }
    if entry.queued, session.queue.holds(job) { parts.append("Paused") }
    if entry.queued, let usual = session.queue.times[job.model] { parts.append("Usually \(about(usual / 1000).lowercasedFirst)") }
    parts.append(job.asker)
    return parts.filter { !$0.isEmpty }.joined(separator: " · ")
  }
}

extension String {
  fileprivate var lowercasedFirst: String { prefix(1).lowercased() + dropFirst() }
}

/// What Studio changed about a job by itself.
private struct JobRemarks: View {
  let job: StoreJob

  var body: some View {
    if let fallback = job.fallback, !fallback.isEmpty { Text(fallback).foregroundStyle(.secondary) }
    if job.enhanceSkipped == true { Text("Enhance failed, so the prompt ran as written.").foregroundStyle(.secondary) }
  }
}

/// Other ways to make what failed, where the reason leaves one.
private struct Recovery: View {
  @Environment(Session.self) private var session
  let job: StoreJob

  var body: some View {
    if job.retryable {
      if job.errorCode == "memory", job.requestSummary?.size != nil {
        Button("Retry Smaller", systemImage: "arrow.down.right.and.arrow.up.left") { session.queue.retrySmaller(job.id) }
          .labelStyle(.titleAndIcon)
      }
      if job.provider == .cloud, job.kind == "video", session.catalogue.offered(.video).contains(where: { !$0.cloud }) {
        Button("Make With Local Video", systemImage: "film") { session.queue.makeLocally(job.id) }.labelStyle(.titleAndIcon)
      }
    }
  }
}

/// A job's picture as it forms, its place in line while it waits, else a symbol of what it makes.
struct JobPicture: View {
  let entry: QueuedJob

  var body: some View {
    if let image = entry.pictures[0] ?? entry.pictures.values.first {
      Color.clear.overlay { Image(decorative: image, scale: 1).resizable().scaledToFill() }.clipped()
    } else {
      Rectangle().fill(.quaternary).overlay {
        if entry.queued, let place = entry.place {
          Text(place, format: .number).font(.headline).monospacedDigit().minimumScaleFactor(0.5).foregroundStyle(.secondary).padding(4)
            .accessibilityLabel("Number \(place) in Line")
        } else {
          Image(systemName: symbol).foregroundStyle(entry.failed ? AnyShapeStyle(.red) : AnyShapeStyle(.secondary))
        }
      }
    }
  }

  private var symbol: String {
    if entry.failed { return "exclamationmark.circle" }
    return entry.job.kind == "video" ? "film" : entry.job.kind == "audio" ? "waveform" : "photo"
  }
}

/// How far a running job is, how long it has run and what is left.
struct JobProgress: View {
  @Environment(\.dynamicTypeSize) private var type
  @Environment(Session.self) private var session
  let entry: QueuedJob

  var body: some View {
    VStack(alignment: .leading, spacing: 3) {
      ProgressView(value: Double(min(100, max(0, entry.progress))), total: 100)
      TimelineView(.periodic(from: .now, by: 1)) { time in
        Text(state(at: time.date)).font(.caption).foregroundStyle(.secondary).monospacedDigit().lineLimit(type.isAccessibilitySize ? 3 : 1)
      }
    }
  }

  private func state(at now: Date) -> String {
    let job = entry.job
    if job.status == "cancelling" { return "Stopping" }
    let ran = entry.began.map { Duration.seconds(max(0, now.timeIntervalSince($0))).formatted(.time(pattern: .minuteSecond)) }
    let usual = session.queue.times[job.model]
    let after = entry.phase == "decoding" ? "Decoding" : entry.phase == "encoding" ? "Encoding" : entry.progress >= 100 ? "Finishing" : nil
    var parts: [String?]
    if let after {
      parts = [after, ran]
    } else if entry.progress <= 0 {
      if let waiting = job.waiting, !waiting.isEmpty { return waiting }
      parts = [session.catalogue.model(job.model)?.status == .loading ? "Loading Model" : "Starting…"]
    } else {
      let steps = job.requestSummary?.steps ?? session.catalogue.model(job.model)?.caps.defaultSteps ?? 20
      let step = max(1, Int((Double(entry.progress) / 100 * Double(steps)).rounded()))
      parts = ["Step \(step) of \(steps)", ran, entry.left(at: now, usually: usual).map { "\(about($0)) Left" }]
    }
    if let usual, let began = entry.began, now.timeIntervalSince(began) > 2 * usual / 1000 { parts.append("Slower Than Usual") }
    return parts.compactMap { $0 }.joined(separator: " · ")
  }
}

/// Everything a job in the queue can be told to do.
private struct JobMenu: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  let entry: QueuedJob

  var body: some View {
    let job = entry.job
    if let kind = GalleryQuery.Kind(rawValue: job.kind) {
      Button(.create) { session.recreate(job, as: kind) }
    }
    if let origin = job.origin(in: session) {
      Button(origin.title, systemImage: "arrow.up.forward") { router.leave(for: origin.route) }
    }
    if entry.queued {
      let held = session.queue.state?.heldGroups.contains(job.groupId) == true
      Button(held ? "Resume" : "Pause", systemImage: held ? "play.fill" : "pause.fill") { session.queue.pause(group: job.groupId, !held) }
      SpeedMenu(job: job)
    }
    if entry.failed {
      if job.retryable { Button("Retry", systemImage: "arrow.clockwise") { session.queue.retry(entry.id) } }
      Button("Clear", systemImage: "xmark") { session.queue.cancel(entry.id) }
    } else {
      Button("Stop", systemImage: "stop.fill", role: .destructive) { session.queue.cancel(entry.id) }
        .disabled(job.status == "cancelling")
    }
  }
}

extension Session {
  /// Opens a job's own request in the composer.
  func recreate(_ job: StoreJob, as kind: GalleryQuery.Kind) {
    Task {
      await perform {
        let sent = try await send(API.getJobsSettings(id: job.id))
        var draft = Draft(settings: sent.settings, prompt: job.prompt ?? "", model: job.model, kind: kind)
        draft.mask = sent.mask
        if job.status == "failed" { draft.replaces = job.id }
        router.sheet = .composer(.draft(kind, draft))
      }
    }
  }
}

/// A job by itself: its pictures as they form, how it is going and what it was sent with.
struct JobView: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.dismiss) private var dismiss
  let id: Int
  /// Kept once it leaves the queue, so the screen says how it ended rather than emptying.
  @State private var last: QueuedJob?

  var body: some View {
    // Read for its changes alone, as the queue may still be on its way.
    let _ = session.queue.sections
    let entry = session.queue[id] ?? last
    List {
      if let entry { content(entry, here: session.queue[id] != nil) }
    }
    .overlay {
      if entry == nil {
        if session.queue.loaded { NotFound(thing: "Job", symbol: "checkmark.circle") } else { ProgressView() }
      }
    }
    .navigationTitle(entry?.title ?? "")
    #if os(iOS)
      .navigationBarTitleDisplayMode(.inline)
    #endif
    .onChange(of: session.queue[id]?.id, initial: true) { last = session.queue[id] ?? last }
  }

  @ViewBuilder private func content(_ entry: QueuedJob, here: Bool) -> some View {
    let job = entry.job
    if !job.results.isEmpty {
      Section {
        LazyVGrid(columns: Array(repeating: GridItem(spacing: 8), count: job.results.count > 1 ? 2 : 1), spacing: 8) {
          ForEach(job.results, id: \.id) { result in
            Button {
              router.close()
              router.open(.item(ItemRoute(id: result.id, ids: job.results.map(\.id))))
            } label: {
              GeometryReader { area in MediaImage(id: result.id, variant: .display, size: area.size) }
                .aspectRatio(Double(max(1, result.width)) / Double(max(1, result.height)), contentMode: .fit)
                .clipShape(.thumbnail)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Open Result")
          }
        }
        .listRowBackground(Color.clear)
        .listRowInsets(EdgeInsets())
      }
    } else if !entry.pictures.isEmpty {
      Section {
        let places = entry.pictures.keys.sorted()
        LazyVGrid(columns: Array(repeating: GridItem(spacing: 8), count: places.count > 1 ? 2 : 1), spacing: 8) {
          ForEach(places, id: \.self) { place in
            if let image = entry.pictures[place] {
              Image(image, scale: 1, label: Text("Output \(place + 1) So Far"))
                .resizable()
                .scaledToFit()
                .frame(maxHeight: 360)
                .clipShape(.thumbnail)
            }
          }
        }
        .listRowBackground(Color.clear)
        .listRowInsets(EdgeInsets())
      }
    }
    Section {
      if !here {
        if job.status == "done" {
          Label("Finished", systemImage: "checkmark.circle.fill").foregroundStyle(.green)
        } else if entry.failed {
          Label("Tried Again or Cleared", systemImage: "arrow.clockwise").foregroundStyle(.secondary)
        } else {
          Label("Stopped", systemImage: "stop.circle").foregroundStyle(.secondary)
        }
      } else if entry.live {
        JobProgress(entry: entry)
      } else if let failure = entry.failure {
        Label(failure, systemImage: "exclamationmark.circle").foregroundStyle(.red)
      } else {
        Label(job.waiting ?? "Waiting", systemImage: "clock")
        if let place = entry.place { Text("Number \(place) in Line").foregroundStyle(.secondary) }
      }
      if here, entry.starts != nil || job.retryAt != nil {
        TimelineView(.periodic(from: .now, by: 1)) { time in
          if let due = entry.due(at: time.date) { Text(entry.queued ? "Starts in \(due)" : due).foregroundStyle(.secondary).monospacedDigit() }
        }
      }
      JobRemarks(job: job)
    }
    if here { Section { actions(entry) } }
    Section("Sent") {
      if let prompt = job.prompt, !prompt.isEmpty {
        Text(prompt).textSelection(.enabled)
        Button(.copy, "Copy Prompt") { session.copy("Prompt", prompt) }
      }
      if let negative = job.requestSummary?.negativePrompt, !negative.isEmpty { LabeledContent("Negative", value: negative) }
      ForEach(settings(job), id: \.0) { LabeledContent($0.0, value: $0.1) }
      if let references = job.requestSummary?.references, !references.isEmpty {
        ScrollView(.horizontal) {
          HStack {
            ForEach(references, id: \.self) {
              MediaImage(id: $0, size: CGSize(width: 56, height: 56)).clipShape(.thumbnail).accessibilityLabel("Reference")
            }
          }
        }
      }
    }
  }

  @ViewBuilder private func actions(_ entry: QueuedJob) -> some View {
    let job = entry.job
    if entry.failed {
      if job.retryable {
        Button("Retry", systemImage: "arrow.clockwise") { session.queue.retry(id) }
        Recovery(job: job)
      }
    }
    if let kind = GalleryQuery.Kind(rawValue: job.kind) {
      Button(.create) { session.recreate(job, as: kind) }
    }
    if let origin = job.origin(in: session) {
      Button(origin.title, systemImage: "arrow.up.forward") { router.leave(for: origin.route) }
    }
    if entry.queued {
      let held = session.queue.state?.heldGroups.contains(job.groupId) == true
      Button(held ? "Resume" : "Pause", systemImage: held ? "play.fill" : "pause.fill") { session.queue.pause(group: job.groupId, !held) }
    }
    SpeedMenu(job: job)
    if entry.failed {
      Button("Clear", systemImage: "xmark") { session.queue.cancel(id); dismiss() }
    } else {
      Button("Stop", systemImage: "stop.fill", role: .destructive) { session.queue.cancel(id); dismiss() }
        .disabled(job.status == "cancelling")
    }
  }

  private func settings(_ job: StoreJob) -> [(String, String)] {
    let sent = job.requestSummary
    let loras = (sent?.loras ?? []).map { raw in
      guard let split = raw.lastIndex(of: ":") else { return session.catalogue.loras[raw]?.name ?? raw }
      let id = String(raw[..<split])
      return "\(session.catalogue.loras[id]?.name ?? id) (\(raw[raw.index(after: split)...]))"
    }
    let rows: [(String, String?)] = [
      ("Model", session.catalogue.model(job.model)?.name),
      ("Images", sent?.count.flatMap { $0 > 1 ? String($0) : nil }),
      ("Shape", sent?.aspectRatio),
      ("Size", sent?.size?.replacingOccurrences(of: "x", with: " × ")),
      ("Length", sent?.seconds.map { "\($0) s" }),
      ("Steps", sent?.steps.map(String.init)),
      ("Seed", sent?.seed),
      ("LoRAs", loras.isEmpty ? nil : loras.joined(separator: ", ")),
    ]
    return rows.compactMap { name, value in value.flatMap { $0.isEmpty ? nil : (name, $0) } }
  }
}
