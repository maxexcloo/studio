import Foundation
import StudioKit

/// What a job makes, as the queue keeps its lines apart.
enum QueueKind: String, CaseIterable {
  case image, video, audio, upscale, dream

  var title: String {
    switch self {
    case .image: "Images"
    case .video: "Videos"
    case .audio: "Audio"
    case .upscale: "Upscales"
    case .dream: "Dream"
    }
  }
}

/// A run's jobs in one part of the queue. `done` and `total` count every job the run has shown.
struct QueueRun: Identifiable, Equatable {
  let id: String
  let group: Int
  let jobs: [QueuedJob]
  let done: Int
  let total: Int
  /// Its jobs' IDs in the order they came, finished ones too.
  let order: [Int]
  /// Asked for one request on different models; a job that switched after a failure compares nothing.
  let comparison: Bool
  /// Its jobs were asked for different things, so its heading can't name what it makes.
  let varied: Bool
  let held: Bool
  let heldModels: [StoreHeldModel]
  /// Its jobs' titles without the opening words most of them share, for those that open so.
  var told: [Int: String] = [:]

  static func == (a: Self, b: Self) -> Bool {
    a.id == b.id && a.jobs.map(\.id) == b.jobs.map(\.id) && a.done == b.done && a.total == b.total && a.comparison == b.comparison
      && a.varied == b.varied && a.held == b.held && a.heldModels == b.heldModels && a.told == b.told
  }

  var first: StoreJob { jobs[0].job }
  /// Its jobs still in Studio's line.
  var waiting: [QueuedJob] { jobs.filter(\.queued) }

  /// Why most of its waiting jobs wait, which its heading says once. Its own running job is no news.
  func reason(loading: (StoreJob) -> Bool, named: (String) -> String) -> String {
    let reasons = waiting.map { $0.job.reasonToWait(loading: loading($0.job)) }
    guard let most = reasons.first(where: { one in !one.isEmpty && reasons.count { $0 == one } * 2 > reasons.count }) else { return "" }
    return jobs.contains { $0.live && !named($0.job.model).isEmpty && most.contains(named($0.job.model)) } ? "" : most
  }

  private static let opening = 12

  /// What tells a run's titles apart: each without its leading words that at least half the others open with too, in any
  /// order. Three words or more go, and something must be left.
  static func apart(_ jobs: some Collection<StoreJob>) -> [Int: String] {
    guard jobs.count > 1 else { return [:] }
    func plain(_ word: String) -> String { word.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: ",.:;")) }
    let words = Dictionary(uniqueKeysWithValues: jobs.map { ($0.id, ($0.title ?? "").split(whereSeparator: \.isWhitespace).map(String.init)) })
    var opens: [String: Int] = [:]
    for all in words.values { for word in Set(all.prefix(opening).map(plain)) { opens[word, default: 0] += 1 } }
    var told: [Int: String] = [:]
    for (id, all) in words {
      let lead = all.prefix(opening).prefix { ((opens[plain($0)] ?? 0) - 1) * 2 >= jobs.count - 1 }.count
      let rest = all.dropFirst(lead).joined(separator: " ").split { ",.".contains($0) }.first?.trimmingCharacters(in: .whitespaces) ?? ""
      if lead >= 3, !rest.isEmpty { told[id] = rest.prefix(1).uppercased() + rest.dropFirst() }
    }
    return told
  }

  /// Who asked, what it makes and how many.
  var title: String {
    let job = first
    let what =
      if comparison { "Comparison" }  else if let action = job.actionName { "\(action) ×\(total)" } else {
        "\(total) \(job.kind == "video" ? "Videos" : job.kind == "audio" ? "Clips" : "Images")"
      }
    let who = job.origin == "dream" ? job.originDetail ?? "" : job.asker
    let subject = job.setTitle ?? (who.isEmpty && !varied && job.title?.isEmpty == false ? jobs[0].title : "")
    return [who, subject, what].filter { !$0.isEmpty }.joined(separator: " · ")
  }

  /// What tells one of its jobs from the others.
  func title(of entry: QueuedJob, model: String) -> String {
    if comparison, !model.isEmpty { return model }
    if varied || !entry.job.asker.isEmpty, entry.job.title?.isEmpty == false { return told[entry.id] ?? entry.title }
    let place = total - order.count + (order.firstIndex(of: entry.id) ?? 0) + 1
    return "\(entry.job.kind == "video" ? "Video" : entry.job.kind == "audio" ? "Clip" : "Image") \(place)"
  }
}

/// Part of the queue: what runs, waits or failed, each kind of work by itself.
struct QueueSection: Identifiable, Equatable {
  enum Part: String { case running = "Running", waiting = "Waiting", failed = "Failed" }

  let part: Part
  let kind: QueueKind
  let title: String
  var runs: [QueueRun]

  var id: String { part.rawValue + kind.rawValue }

  /// Running work oldest first with what waits in the same runs, waiting work in Studio's line, then failures newest
  /// first. Dream's comes last in each.
  static func all(_ jobs: some Collection<QueuedJob>, seen: [Int: [Int: StoreJob]], state: StoreQueueState?) -> [Self] {
    let counts = Dictionary(grouping: jobs, by: \.job.groupId).mapValues(\.count)
    let live = jobs.filter(\.live).sorted { $0.id < $1.id }
    let waiting = jobs.filter(\.queued).sorted { $0.job.precedes($1.job) }
    let under = Set(live.map(\.job.groupId))
    let parts: [(Part, [QueuedJob])] = [
      (.running, live + waiting.filter { under.contains($0.job.groupId) }),
      (.waiting, waiting.filter { !under.contains($0.job.groupId) }),
      (.failed, jobs.filter(\.failed).sorted { $0.job.updatedAt > $1.job.updatedAt }),
    ]
    return parts.flatMap { part, jobs in
      var kinds: [QueueKind] = []
      var groups: [QueueKind: [Int]] = [:]
      var runs: [Int: [QueuedJob]] = [:]
      for job in jobs {
        let group = job.job.groupId
        if runs[group] == nil {
          let kind = job.job.queueKind
          if groups[kind] == nil { kinds.append(kind) }
          groups[kind, default: []].append(group)
        }
        runs[group, default: []].append(job)
      }
      kinds = kinds.filter { $0 != .dream } + kinds.filter { $0 == .dream }
      return kinds.map { kind in
        Self(
          part: part, kind: kind,
          title: kinds.count > 1 || kind == .dream ? "\(part.rawValue) · \(kind.title)" : part.rawValue,
          runs: (groups[kind] ?? []).map { group in
            let shown = seen[group] ?? [:]
            let here = counts[group] ?? 0
            let total = max(shown.count, here + (state?.done[String(group)] ?? 0))
            return QueueRun(
              id: "\(part.rawValue) \(group)", group: group, jobs: runs[group] ?? [], done: total - here, total: total,
              order: shown.keys.sorted(), comparison: Set(shown.values.filter { $0.fallback?.isEmpty != false }.map(\.model)).count > 1,
              varied: Set(shown.values.map(\.shortTitle)).count > 1, held: state?.heldGroups.contains(group) == true,
              heldModels: part == .failed ? [] : state?.heldModels.filter { $0.group == group } ?? [], told: QueueRun.apart(shown.values))
          })
      }
    }
  }
}

nonisolated extension Date {
  init(milliseconds: Int) { self.init(timeIntervalSince1970: Double(milliseconds) / 1000) }
}

/// A rough length of time, as "About 40 s" or "About 12 min".
nonisolated func about(_ seconds: Double) -> String {
  let near = Int((max(1, seconds) / 5).rounded(.up)) * 5
  if near < 60 { return "About \(near) s" }
  return near < 3600 ? "About \(Int((Double(near) / 60).rounded())) min" : "About \(Int((Double(near) / 3600).rounded())) h"
}

nonisolated extension StoreJob {
  /// A failure older than a day stops being called out, though the queue keeps it.
  var stale: Bool { status == "failed" && Date.now.timeIntervalSince(Date(milliseconds: updatedAt)) > 86_400 }

  /// Why it waits: Studio's reason, or its model loading.
  func reasonToWait(loading: Bool) -> String {
    guard status == "queued" else { return "" }
    if let waiting, !waiting.isEmpty { return waiting }
    return loading ? "Loading Model" : ""
  }

  /// Whether it waits for something no estimate covers.
  var stuck: Bool { ["Waiting for a Graphics Card", "Waiting for Memory", "Waiting for Storage"].contains(waiting) }

  /// Whether it comes first in Studio's line; one just sent has no place yet, which puts it last.
  func precedes(_ other: Self) -> Bool {
    let (a, b) = (line.flatMap { $0 > 0 ? $0 : nil } ?? .max, other.line.flatMap { $0 > 0 ? $0 : nil } ?? .max)
    return a == b ? id < other.id : a < b
  }

  /// The first clause of what its prompt describes, past one-word leads that name only a style.
  var shortTitle: String {
    let clauses = (title ?? "").split { $0 == "," || $0 == "." }.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
    return clauses.first { $0.contains(" ") } ?? clauses.first
      ?? (kind == "video" ? "Untitled Video" : kind == "audio" ? "Untitled Clip" : "Untitled Image")
  }

  static let origins = [
    "chat": "Chat", "civitai": "Civitai", "compare": "Compare", "composer": "Create", "dream": "Dream", "import": "Import",
    "iterate": "Iterate", "mcp": "MCP", "reddit": "Reddit", "share": "Share", "upload": "Upload",
  ]

  /// Who asked for it, when it wasn't the composer.
  var asker: String {
    if origin == "composer" { return originRef?.isEmpty == false ? "Iterate" : "" }
    return [Self.origins[origin] ?? origin, originDetail ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")
  }

  /// How local work under way or waiting shares the GPUs, where its model runs both ways.
  func speedName(twoWays: Bool) -> String? {
    guard status == "running" || status == "queued", provider != .cloud else { return nil }
    if speed == "full-speed" { return "Full Speed" }
    if speed == "side-by-side" || sideBySide == true { return "Side by Side" }
    return twoWays ? "Full Speed" : nil
  }

  var actionName: String? {
    switch action {
    case "animate": "Animate"
    case "edit": "Edit"
    case "extend": "Extend"
    case "frame": "Frame"
    case "recreate": "Recreate"
    case "upscale": "Upscale"
    case "video-edit": "Video Edit"
    default: nil
    }
  }
}

/// Something Studio was asked to make, which says in plain words why it failed.
nonisolated protocol Failing {
  var kind: String { get }
  var error: String? { get }
}

/// Why a model is held in a run.
nonisolated struct HeldReason: Failing {
  let kind: String
  let error: String?
}

nonisolated extension StoreJob: Failing {}
nonisolated extension CompareVariant: Failing {}

nonisolated extension Failing {
  /// Why it failed, in the words Studio gives.
  var reason: String {
    if let error, !error.isEmpty { return error }
    return "Couldn't make this \(kind == "video" ? "video" : kind == "audio" ? "clip" : "image")."
  }
}

nonisolated extension StoreJob {
  var queueKind: QueueKind {
    if origin == "dream" { return .dream }
    if action == "upscale" { return .upscale }
    return kind == "video" ? .video : kind == "audio" ? .audio : .image
  }
}

nonisolated extension LibraryTitledDownload {
  var underWay: Bool { ["queued", "downloading", "copied", "checking"].contains(state) }
  var shownTitle: String { title.flatMap { $0.isEmpty ? nil : $0 } ?? (name as NSString).deletingPathExtension }
}
