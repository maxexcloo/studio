import StudioKit
import SwiftUI

/// The work waiting, running and failed, with files on their way and how Studio's services are.
struct ActivityView: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @State private var stopping: Stopping?
  @State private var path: [Int] = []

  private var queue: Queue { session.queue }

  var body: some View {
    NavigationStack(path: $path) {
      List {
        notices
        if let last = session.composer.last { Section { LastRun(job: last) } }
        if !session.uploads.isEmpty {
          Section("Uploads") { ForEach(session.uploads) { UploadRow(upload: $0) } }
        }
        files("Downloads", queue.downloads.filter { $0.from == nil })
        files("Moves", queue.downloads.filter { $0.from != nil })
        ForEach(queue.sections) { QueueSectionView(section: $0, above: above($0), stopping: $stopping) }
        if queue.loaded { ServicesSection() }
        if session.notifications.offered, session.notifications.status != .denied { Section { NotifyToggle(title: "Notify This Device") } }
      }
      #if os(iOS)
        .listStyle(.insetGrouped)
      #endif
      .moves(with: queue.sections)
      .overlay { placeholder }
      .refreshable { queue.refresh() }
      .task {
        while !Task.isCancelled {
          await queue.readServices()
          try? await Task.sleep(for: .seconds(10))
        }
      }
      .task { if session.administrator { await queue.readGPUUse() } }
      // After the stack first shows, which empties its path.
      .task(id: queue.opening) {
        guard let job = queue.opening else { return }
        path = [job]
        queue.opening = nil
      }
      .navigationTitle("Activity")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        #if os(iOS)
          CloseButton()
        #endif
        ToolbarItemGroup(placement: .primaryAction) {
          if queue.state?.paused == true {
            Button("Resume", systemImage: "play.fill") { queue.pause(false) }.help("Start Waiting Work Again")
          } else {
            Button("Pause", systemImage: "pause.fill") { queue.pause(true) }.help("Hold Waiting Work")
          }
          Button("Stop All", systemImage: "stop.fill") { stopping = .all }
            .disabled(!session.administrator && queue.running == nil && queue.waiting == 0)
            .help("Stop All")
        }
      }
      .navigationDestination(for: Int.self) { JobView(id: $0) }
      .confirmationDialog(stopping?.title ?? "", isPresented: $stopping.presence(), titleVisibility: .visible, presenting: stopping) { stop in
        Button(stop.title, role: .destructive) { stop.run(on: queue) }
      } message: { stop in
        Text(stop.message(for: session))
      }
    }
    #if os(macOS)
      .frame(minWidth: 380, minHeight: 320)
    #endif
  }

  @ViewBuilder private func files(_ title: String, _ files: [LibraryTitledDownload]) -> some View {
    if !files.isEmpty { Section(title) { ForEach(files, id: \.id) { DownloadRow(file: $0) } } }
  }

  /// The waiting work a section can run ahead of. Dream's always waits last.
  private func above(_ section: QueueSection) -> QueueSection? {
    guard section.part == .waiting, section.kind != .dream else { return nil }
    let waiting = queue.sections.filter { $0.part == .waiting }
    return waiting.firstIndex { $0.id == section.id }.flatMap { $0 > 0 ? waiting[$0 - 1] : nil }
  }

  @ViewBuilder private var notices: some View {
    if session.offline {
      Label("Offline. What this device last saw still opens, and Activity updates when you reconnect.", systemImage: "icloud.slash")
        .foregroundStyle(.secondary)
    }
    if queue.state?.paused == true {
      HStack {
        Label("Paused. Resume to start waiting work.", systemImage: "pause.fill")
        Spacer()
        Button("Resume") { queue.pause(false) }.buttonStyle(.bordered)
      }
    }
    if queue.state?.held == true {
      HStack {
        Label("Paused by an administrator.", systemImage: "pause.fill").foregroundStyle(.secondary)
        if session.administrator {
          Spacer()
          Button("Open Workers") {
            router.leave(for: .web(.workers))
          }
          .buttonStyle(.bordered)
        }
      }
    }
  }

  @ViewBuilder private var placeholder: some View {
    if queue.isEmpty, session.uploads.isEmpty {
      if queue.loaded {
        EmptyList("No Activity", symbol: "checkmark.circle", about: "Work shows here while it runs.")
          .allowsHitTesting(false)
      } else if let problem = queue.problem {
        LoadFailure(message: problem) { queue.refresh() }
      } else {
        ProgressView()
      }
    }
  }
}

/// What Create last ran, to run once more without opening it.
private struct LastRun: View {
  @Environment(Session.self) private var session
  let job: HttpapiJobFormInput

  var body: some View {
    let title = PlainPrompt.title(job.request.prompt ?? "")
    LabeledContent {
      Button(.runAgain) { Task { await session.composer.again() } }
        .labelStyle(.titleOnly)
        .buttonStyle(.bordered)
        .disabled(session.composer.sending)
    } label: {
      Text(title.isEmpty ? GalleryQuery.Kind(rawValue: job.kind)?.title ?? "" : title).lineLimit(2)
      if let model = session.catalogue.model(job.model)?.name { Text(model) }
    }
  }
}

/// What a person is asked about before it stops or goes.
enum Stopping {
  case all, run(Int), waiting(Int), failed([Int])

  var title: String {
    switch self {
    case .all: "Stop All Generations"
    case .run: "Stop Run"
    case .waiting: "Stop Waiting"
    case .failed: "Clear Failed"
    }
  }

  func message(for session: Session) -> String {
    switch self {
    case .all:
      (session.administrator ? "Stops waiting and running generations for every account" : "Stops your waiting and running generations")
        + (session.has(plugin: "dream") ? ", including Dream's" : "") + ". Results already saving are kept."
    case .run: "This run's waiting and running generations stop. Results already saving are kept."
    case .waiting: "This run's waiting generations won't start. What's running carries on."
    case .failed: "Removes these failed generations from Activity. This can't be undone."
    }
  }

  func run(on queue: Queue) {
    switch self {
    case .all: queue.stopAll()
    case .run(let group): queue.stop(group: group)
    case .waiting(let group): queue.stopWaiting(group: group)
    case .failed(let groups): queue.clearFailed(groups)
    }
  }
}

// MARK: Sections

private struct QueueSectionView: View {
  @Environment(Session.self) private var session
  let section: QueueSection
  let above: QueueSection?
  @Binding var stopping: Stopping?

  var body: some View {
    Section {
      ForEach(section.runs) { run in
        if run.total > 1 {
          RunRows(section: section, run: run, stopping: $stopping)
        } else {
          JobRow(entry: run.jobs[0], section: section, run: nil, said: "")
        }
      }
      .onMove(perform: moving)
    } header: {
      HStack {
        Text(section.title).lineLimit(1).fixedSize()
        Text(section.runs.reduce(0) { $0 + $1.jobs.count { section.part != .running || $0.live } }, format: .number).foregroundStyle(.secondary).monospacedDigit()
        Spacer()
        if let above {
          Button {
            session.queue.move(section.runs.flatMap { $0.jobs.map(\.id) }, before: above.runs.flatMap { $0.jobs.map(\.id) })
          } label: {
            Text("Move Up").hitArea()
          }
          .accessibilityLabel("Move \(section.kind.title) Up")
        }
        if section.part == .failed {
          let groups = section.runs.map(\.group)
          if section.runs.contains(where: { $0.jobs.contains { $0.job.retryable } }) {
            Button { session.queue.retryFailed(groups) } label: { Text("Retry All").hitArea() }
          }
          Button { stopping = .failed(groups) } label: { Text("Clear All").hitArea() }.padding(.leading, 8)
        }
      }
      .lineLimit(1)
      .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    }
  }

  private var moving: ((IndexSet, Int) -> Void)? {
    section.part == .waiting && section.runs.count > 1 ? { move(from: $0, to: $1) } : nil
  }

  private func move(from: IndexSet, to: Int) {
    let moving = from.flatMap { section.runs[$0].jobs.map(\.id) }
    if to < section.runs.count {
      session.queue.move(moving, before: section.runs[to].jobs.map(\.id))
    } else if let last = section.runs.last {
      session.queue.move(moving, after: last.jobs.map(\.id))
    }
  }
}

/// A run of several jobs, which opens to show each. Its heading says what they share, with its main action in view
/// and the rest under More.
private struct RunRows: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  let section: QueueSection
  let run: QueueRun
  @Binding var stopping: Stopping?
  @State private var open = true

  private var failed: Bool { section.part == .failed }
  private var retryable: Bool { run.jobs.contains { $0.job.retryable } }
  private var dreams: Bool { run.first.origin == "dream" }

  var body: some View {
    let reason = reason
    DisclosureGroup(isExpanded: $open) {
      ForEach(run.jobs) { entry in
        JobRow(entry: entry, section: section, run: run, said: reason).moveDisabled(!entry.queued)
      }
      .onMove(perform: run.waiting.count > 1 ? { move(from: $0, to: $1) } : nil)
    } label: {
      VStack(alignment: .leading, spacing: 8) {
        HStack(spacing: 12) {
          VStack(alignment: .leading, spacing: 2) {
            Text(run.title).font(.subheadline.weight(.medium)).lineLimit(2)
            Text(detail(reason)).font(.caption).foregroundStyle(.secondary).monospacedDigit().contentTransition(.numericText()).moves(with: run.done)
          }
          Spacer(minLength: 0)
          Group {
            if failed {
              if retryable { Button("Retry Failed", systemImage: "arrow.clockwise", action: retry).help("Retry Failed") }
            } else if !run.waiting.isEmpty, !dreams {
              Button(run.held ? "Resume Run" : "Pause Run", systemImage: run.held ? "play.fill" : "pause.fill") {
                session.queue.pause(group: run.group, !run.held)
              }
              .help(run.held ? "Resume Run" : "Pause Run")
            } else if !dreams {
              Button("Stop Run", systemImage: "stop.fill") { stopping = .run(run.group) }.help("Stop Run")
            }
            Menu(.more) { menu }.menuIndicator(.hidden).help("More")
          }
          .hitArea()
        }
        .labelStyle(.iconOnly)
        .buttonStyle(.borderless)
        if !run.heldModels.isEmpty { held }
      }
      .contextMenu { menu }
    }
    .swipeActions(edge: .trailing, allowsFullSwipe: false) {
      if failed {
        Button("Clear", systemImage: "xmark") { stopping = .failed([run.group]) }.tint(.red)
      } else if !dreams {
        Button("Stop", systemImage: "stop.fill") { stopping = .run(run.group) }.tint(.red)
      }
    }
    .swipeActions(edge: .leading) {
      if failed, retryable {
        Button("Retry", systemImage: "arrow.clockwise", action: retry).tint(.accentColor)
      } else if section.part == .waiting, section.runs.first?.id != run.id {
        Button("Move to Front", systemImage: "arrow.up.to.line", action: toFront).tint(.accentColor)
      }
    }
  }

  private func retry() { session.queue.retryFailed([run.group]) }
  private func toFront() { session.queue.move(run.jobs.map(\.id), before: section.runs[0].jobs.map(\.id)) }

  private var reason: String {
    run.reason { session.catalogue.model($0.model)?.status == .loading } named: { session.catalogue.model($0)?.name ?? "" }
  }

  private func detail(_ reason: String) -> String {
    let model = run.comparison ? "" : session.catalogue.model(run.first.model)?.name ?? ""
    let speeds = Set(run.jobs.compactMap { $0.job.speedName(twoWays: session.catalogue.model($0.job.model)?.twoWays == true) })
    let speed = speeds.count == 1 ? speeds.first ?? "" : ""
    return ["\(run.done) of \(run.total) Done", run.held ? "Paused" : reason, reason.contains(model) ? "" : model, speed]
      .filter { !$0.isEmpty }.joined(separator: " · ")
  }

  private var held: some View {
    VStack(alignment: .leading, spacing: 8) {
      ForEach(run.heldModels, id: \.model) { held in
        let reason = HeldReason(kind: run.first.kind, error: held.error).reason
        Text("\(session.catalogue.model(held.model)?.name ?? "A model") failed twice, so the rest wait. \(reason)")
          .font(.caption)
          .foregroundStyle(.red)
      }
      HStack {
        Button("Try Again") { session.queue.retryHeld(group: run.group, switching: false) }
        Button("Switch Model") { session.queue.retryHeld(group: run.group, switching: true) }
      }
      .buttonStyle(.bordered)
      .controlSize(.small)
    }
  }

  @ViewBuilder private var menu: some View {
    if let origin = run.first.origin(in: session) {
      Button(origin.title, systemImage: "arrow.up.forward") { router.leave(for: origin.route) }
    }
    if section.part == .waiting, section.runs.count > 1 {
      Button("Move to Front", systemImage: "arrow.up.to.line", action: toFront).disabled(section.runs.first?.id == run.id)
      Button("Move to Back", systemImage: "arrow.down.to.line") {
        session.queue.move(run.jobs.map(\.id), after: section.runs.last?.jobs.map(\.id) ?? [])
      }
    }
    if let waiting = run.waiting.first {
      SpeedMenu(job: waiting.job)
      if section.part == .running { Button("Stop Waiting", systemImage: "stop") { stopping = .waiting(run.group) } }
    }
    if failed {
      Button("Clear Failed", systemImage: "xmark", role: .destructive) { stopping = .failed([run.group]) }
    } else if !dreams {
      Button("Stop Run", systemImage: "stop.fill", role: .destructive) { stopping = .run(run.group) }
    }
  }

  /// Only what waits moves, and never ahead of what runs.
  private func move(from: IndexSet, to: Int) {
    let moving = from.map { run.jobs[$0] }.filter(\.queued).map(\.id)
    if let next = run.jobs.dropFirst(to).first(where: \.queued) {
      session.queue.move(moving, before: [next.id])
    } else if let last = run.waiting.last {
      session.queue.move(moving, after: [last.id])
    }
  }
}

/// How waiting images share the GPUs, where their model runs both ways.
struct SpeedMenu: View {
  @Environment(Session.self) private var session
  let job: StoreJob

  var body: some View {
    if job.status == "queued", job.kind == "image", session.catalogue.model(job.model)?.twoWays == true {
      Picker(
        "Speed", systemImage: "gauge.with.dots.needle.67percent",
        selection: Binding { job.speed ?? "automatic" } set: { session.queue.speed(group: job.groupId, $0) }
      ) {
        Text("Automatic").tag("automatic")
        Text("Full Speed").tag("full-speed")
        Text("Side by Side").tag("side-by-side")
      }
      .pickerStyle(.menu)
    }
  }
}

extension StoreJob {
  /// Where it was asked for: its chat, comparison, Dream project or Iterate trail.
  func origin(in session: Session) -> (title: String, route: Route)? {
    guard let ref = originRef, !ref.isEmpty else { return nil }
    if ref.hasPrefix(Trail.prefix) { return ("Open Session", .trail(String(ref.dropFirst(Trail.prefix.count)))) }
    let found: (String, Route)? =
      switch origin {
      case "chat": ("Open Chat", .chat(ref))
      case "compare": Int(ref).map { ("Open Comparison", .comparison($0)) }
      case "dream": Int(ref).map { ("Open Project", .dreamProject($0)) }
      default: nil
      }
    return found.flatMap { session.offers($0.1) ? $0 : nil }
  }
}

// MARK: Services

/// Whether Studio can make things now, and each service's own state for administrators.
private struct ServicesSection: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router

  private var active: [HttpapiServiceDiagnostic] {
    let order = ["images", "videos", "cloud", "text"]
    return session.queue.services.filter { $0.state != "disabled" }
      .sorted { order.firstIndex(of: $0.id) ?? 9 < order.firstIndex(of: $1.id) ?? 9 }
  }

  var body: some View {
    Section {
      if session.administrator {
        ForEach(active, id: \.id) { service in
          Button {
            router.leave(for: .web(.workers))
          } label: {
            row(names[service.id] ?? service.id, state(service), colour(service))
          }
          .buttonStyle(.plain)
          .accessibilityHint("Opens Workers")
        }
        if let setting = session.queue.gpuUse { gpuUse(setting) }
      } else if !active.isEmpty {
        row("Studio", overall.0, overall.1)
      }
    } header: {
      if !active.isEmpty { Text("Services") }
    }
  }

  /// Studio's own setting, which its file or environment may fix.
  private func gpuUse(_ setting: PluginAppSetting) -> some View {
    let chosen = [setting.value, setting.default].compactMap { $0?.text }.first { !$0.isEmpty } ?? "automatic"
    return Picker("GPU Use", selection: Binding { chosen } set: { session.queue.use(gpu: $0) }) {
      Text("Automatic").tag("automatic")
      Text("Full Speed").tag("full-speed")
      Text("Side by Side").tag("side-by-side")
    }
    .disabled(setting.source == "env" || (setting.source == "file" && setting.writable != true))
  }

  private var names: [String: String] { ["images": "Images", "videos": "Videos", "cloud": "Cloud", "text": "Text"] }

  private func row(_ name: String, _ state: String, _ colour: Color) -> some View {
    LabeledContent {
      Text(state)
    } label: {
      Label { Text(name) } icon: { Image(systemName: "circle.fill").font(.system(size: 8)).foregroundStyle(colour) }
    }
  }

  private func state(_ service: HttpapiServiceDiagnostic) -> String {
    let serving = service.state == "ready" || service.state == "configured"
    let word =
      if service.paused == true { "Paused" } else if serving && service.running + service.queued > 0 { "Busy" } else if serving
        && service.loading > 0
      { "Loading" } else {
        switch service.state {
        case "configured", "ready": "Idle"
        case "failed": "Failed"
        case "offline": "Offline"
        case "unavailable": "Stopped"
        default: service.state.capitalized
        }
      }
    return service.queued > 0 ? "\(word) · \(service.queued) Waiting" : word
  }

  private func colour(_ service: HttpapiServiceDiagnostic) -> Color {
    if service.paused == true { return .orange }
    return switch service.state {
    case "configured", "ready": .green
    case "failed", "offline": .red
    default: .gray
    }
  }

  private var overall: (String, Color) {
    if active.contains(where: { $0.state == "failed" || $0.state == "offline" }) { return ("Unavailable", .red) }
    if active.allSatisfy({ $0.paused == true }) { return ("Paused", .orange) }
    if active.contains(where: { $0.running + $0.queued > 0 }) { return ("Busy", .green) }
    return (active.contains { $0.loading > 0 } ? "Loading" : "Ready", .green)
  }
}

// MARK: Files

/// A file being imported, or one that couldn't be.
private struct UploadRow: View {
  @Environment(Session.self) private var session
  let upload: Upload

  var body: some View {
    HStack(spacing: 12) {
      VStack(alignment: .leading, spacing: 4) {
        Text(upload.name).font(.subheadline).lineLimit(1)
        Text(upload.problem ?? (upload.sending ? "Uploading" : "Waiting"))
          .font(.caption).foregroundStyle(upload.problem == nil ? AnyShapeStyle(.secondary) : AnyShapeStyle(.red)).lineLimit(2)
      }
      Spacer()
      if upload.sending {
        ProgressView().controlSize(.small)
        Button("Stop", systemImage: "stop.fill") { session.stop(upload) }.labelStyle(.iconOnly).buttonStyle(.borderless)
      } else {
        Group {
          if upload.problem != nil { Button("Retry", systemImage: "arrow.clockwise") { session.retry(upload) } }
          Button("Clear", systemImage: "xmark") { session.uploads.removeAll { $0.id == upload.id } }
        }
        .labelStyle(.iconOnly)
        .buttonStyle(.borderless)
      }
    }
  }
}

/// A file coming onto Radiance's disks, or moving between them.
private struct DownloadRow: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.openURL) private var openURL
  let file: LibraryTitledDownload

  private var stopped: Bool { file.state == "cancelled" && file.from == nil }
  private var share: Double { Double(file.received) / Double(max(1, file.total ?? 1)) }

  var body: some View {
    HStack(spacing: 12) {
      VStack(alignment: .leading, spacing: 4) {
        HStack {
          Text(file.shownTitle).font(.subheadline).lineLimit(1)
          Spacer()
          Text(state).font(.caption).monospacedDigit().foregroundStyle(file.state == "failed" ? .red : .secondary)
        }
        if file.state != "done" { ProgressView(value: min(1, share)) }
        Text(detail).font(.caption).foregroundStyle(.secondary).monospacedDigit().lineLimit(1)
      }
      Group {
        if file.underWay {
          Button("Stop", systemImage: "stop.fill") { session.queue.stopDownload(file.id) }
        } else {
          if file.state == "done" {
            if file.from == nil {
              Button("Review", systemImage: "checkmark.seal") {
                router.close()
                router.open(.web(file.directory == "models" ? .models : .loras))
              }
            }
          } else {
            if let page = file.page.flatMap(URL.init) { Button("Open Source Page", systemImage: "safari") { openURL(page) } }
            Button(stopped ? "Resume" : "Retry", systemImage: stopped ? "play.fill" : "arrow.clockwise") { session.queue.again(file) }
          }
          Button(stopped ? "Discard" : "Clear", systemImage: stopped ? "trash" : "xmark") { session.queue.stopDownload(file.id) }
        }
      }
      .labelStyle(.iconOnly)
      .buttonStyle(.borderless)
    }
  }

  private var state: String {
    if file.reconnecting == true { return "Reconnecting" }
    return switch file.state {
    case "downloading": share.formatted(.percent.precision(.fractionLength(0)))
    case "checking": "Checking"
    case "copied": "Finishing"
    case "cancelled": "Stopped"
    case "done": "Done"
    case "failed": "Failed"
    case "queued": "Waiting"
    default: file.state.capitalized
    }
  }

  private var detail: String {
    if let error = file.error, !error.isEmpty { return error }
    if file.state == "failed" { return file.from == nil ? "Couldn't download this." : "Couldn't move this." }
    var parts = ["\(file.received.formatted(.byteCount(style: .file))) of \((file.total ?? 0).formatted(.byteCount(style: .file)))"]
    if file.state == "downloading", let rate = file.rate, rate > 0 {
      parts.append("\(rate.formatted(.byteCount(style: .file)))/s")
      if let total = file.total { parts.append("\(about(Double(total - file.received) / Double(rate))) Left") }
    }
    if file.from == nil { parts.append(file.directory == "models" ? "Models" : "LoRAs") } else if let to = file.modelDir { parts.append("To \(to)") }
    return parts.joined(separator: " · ")
  }
}
