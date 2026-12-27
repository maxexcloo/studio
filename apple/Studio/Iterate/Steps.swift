import Foundation
import StudioKit

/// How an Iterate session is named. A route holds its ID, then the item it starts from where it has
/// one; its results' origin reference is that after `trail:`.
nonisolated enum Trail {
  static let prefix = "trail:"

  static func fresh(from item: Int? = nil) -> String { UUID().uuidString.lowercased() + (item.map { ":\($0)" } ?? "") }

  /// The picture a session started from, which heads it as its first step.
  static func seed(of id: String) -> Int? { id.split(separator: ":").dropFirst().first.flatMap { Int($0) } }
}

/// A step sent from this device that has no results listed yet.
nonisolated struct PendingStep: Equatable {
  let key: Int
  /// The session it joins, whichever one shows.
  let trail: String
  /// Whether Studio is still writing its prompt, before it has any jobs.
  var writing: Bool
  var prompt: String
  /// The short change typed, which the writer turned into the prompt.
  var change: String?
  /// How many results it makes, and their shape, so its tiles hold their place.
  var count: Int
  let ratio: Double
  /// Its jobs so far: one, or one for each prompt of a varied step.
  var jobs: [Int] = []
  /// Whether its results each have a prompt of their own.
  var varied: Bool
}

/// A result still to come: the job making it, once sent, and which of that job's results it is.
nonisolated struct Slot: Identifiable, Equatable {
  let id: String
  let job: Int?
  let index: Int
}

/// One Generate in a session: its prompt, the change that wrote it, its results and what is still to come.
nonisolated struct Step: Identifiable, Equatable {
  let id: String
  var prompt: String
  var change: String?
  var items: [StoreMedia]
  var jobs: [StoreJob] = []
  /// Whether its pictures each have a prompt of their own, varied from one.
  var varied = false
  /// Whether its prompt is still being written, so its heading is the change typed.
  var writing = false
  var waiting: [Slot] = []
  var ratio: Double
  /// The session its picture came from, for the picture a session started from.
  var source: String?

  /// The picture a session started from belongs to the gallery or the session it came from, not this one.
  var isSeed: Bool { id.hasPrefix("from:") }

  /// A varied step goes by its change, as no one prompt of its pictures' describes them all.
  var heading: String { varied ? change.flatMap { $0.isEmpty ? nil : $0 } ?? "Variations" : prompt }

  /// The picture the step's own menu carries on from; a varied step's each have their own prompt.
  var picture: StoreMedia? { varied || isSeed ? nil : items.first { $0.kind == "image" } }

  var status: String {
    if !waiting.isEmpty { return "\(items.count) of \(items.count + waiting.count)" }
    if !jobs.isEmpty, jobs.allSatisfy({ $0.status == "failed" }) { return "Failed" }
    return jobs.contains { $0.status == "cancelled" } ? "Stopped" : ""
  }

  /// A session's steps, newest last: what Studio lists, joined with what this device sent and what is
  /// still being made. `listed` and `pending` are newest first.
  static func all(
    listed: [StoreMedia], pending: [PendingStep], jobs: [Int: StoreJob], trail: String, seed: StoreMedia?
  ) -> [Step] {
    var groups: [String: Step] = [:]
    var order: [String] = []
    // A clip animated from a step's picture shows in that step, after the step's own results.
    let sets = Dictionary(listed.map { ($0.id, $0.setId ?? $0.id) }) { first, _ in first }
    func parentSet(_ item: StoreMedia) -> Int? { item.action == "animate" ? item.parentId.flatMap { sets[$0] } : nil }
    for item in listed.filter({ parentSet($0) == nil }) + listed.filter({ parentSet($0) != nil }) {
      let key = "set:\(parentSet(item) ?? item.setId ?? item.id)"
      if groups[key] != nil {
        groups[key]!.items.append(item)
        // A result that just arrived may not carry its set's title yet.
        if groups[key]!.change?.isEmpty ?? true { groups[key]!.change = item.setTitle }
      } else {
        groups[key] = Step(id: key, prompt: item.prompt, change: item.setTitle, items: [item], ratio: item.ratio)
        order.append(key)
      }
    }
    for key in order { groups[key]!.varied = varies(groups[key]!.items) }

    let own = pending.filter { $0.trail == trail }
    let others = jobs.values.filter { $0.originRef == Trail.prefix + trail && $0.action == nil && $0.underWay }.sorted { $0.id > $1.id }
    var mySets: Set<Int> = []
    let sent = own.map { step -> Step in
      let made = step.jobs.compactMap { jobs[$0] }
      let set = made.lazy.compactMap(\.setId).first
      if let set { mySets.insert(set) }
      let before = set.flatMap { groups.removeValue(forKey: "set:\($0)") }
      let items = before?.items ?? []
      // A varied step, or one with wildcards, runs a job for each of its results; any other runs one
      // for them all. Studio answers wildcards with their first job, and the rest share its set.
      let rest = set.map { set in others.filter { $0.setId == set && !step.jobs.contains($0.id) } } ?? []
      let each = step.varied || !rest.isEmpty ? 1 : made.first?.requestSummary?.count ?? step.count
      let slots =
        (0..<(step.varied ? step.count : 1)).flatMap { at in
          let job = step.jobs.indices.contains(at) ? step.jobs[at] : nil
          return Self.slots(job.flatMap { jobs[$0] }, id: job.map(String.init) ?? "sent \(step.key) \(at)", count: each, items: items)
        } + rest.flatMap { Self.slots($0, id: "\($0.id)", count: $0.requestSummary?.count ?? 1, items: []) }
      return Step(
        id: "sent:\(step.key)", prompt: step.varied ? step.prompt : before?.prompt ?? step.prompt,
        change: before?.change ?? step.change, items: items, jobs: made + rest, varied: step.varied || varies(items),
        writing: step.writing, waiting: slots, ratio: step.ratio)
    }

    // The jobs of one run, such as a varied step's, share a set and so a step.
    let mine = Set(own.flatMap(\.jobs))
    var runs: [(key: String, jobs: [StoreJob])] = []
    for job in others where !mine.contains(job.id) && !(job.setId.map(mySets.contains) ?? false) {
      let key = job.setId.map { "set:\($0)" } ?? "job:\(job.id)"
      if let at = runs.firstIndex(where: { $0.key == key }) { runs[at].jobs.insert(job, at: 0) } else { runs.append((key, [job])) }
    }
    let running = runs.map { run -> Step in
      let before = groups.removeValue(forKey: run.key)
      let items = before?.items ?? []
      return Step(
        id: run.key, prompt: before?.prompt ?? run.jobs[0].prompt ?? "", change: before?.change, items: items, jobs: run.jobs,
        varied: varies(items, run.jobs),
        waiting: run.jobs.flatMap { slots($0, id: "\($0.id)", count: $0.requestSummary?.count ?? 1, items: items) },
        ratio: run.jobs[0].ratio)
    }
    let start = seed.map {
      Step(
        id: "from:\($0.id)", prompt: $0.prompt, items: [$0], ratio: $0.ratio,
        source: $0.originRef.flatMap { $0.hasPrefix(Trail.prefix) ? String($0.dropFirst(Trail.prefix.count)) : nil })
    }
    return (sent + running + order.compactMap { groups[$0] } + (start.map { [$0] } ?? [])).reversed()
  }

  /// Whether a step's pictures, with the jobs still making them, have more than one prompt.
  private static func varies(_ items: [StoreMedia], _ jobs: [StoreJob] = []) -> Bool {
    Set(items.filter { $0.action != "animate" }.map(\.prompt) + jobs.map { $0.prompt ?? "" }).count > 1
  }

  /// What a job, or one not sent yet, still has to make beyond the results listed.
  private static func slots(_ job: StoreJob?, id: String, count: Int, items: [StoreMedia]) -> [Slot] {
    if let job, !job.underWay { return [] }
    let made = job.map { job in items.count { $0.prompt == job.prompt } } ?? 0
    return (made..<max(made, count)).map { Slot(id: "\(id) \($0)", job: job?.id, index: $0) }
  }
}

nonisolated extension StoreJob {
  var underWay: Bool { status == "queued" || status == "running" }

  fileprivate var ratio: Double { requestSummary?.aspectRatio.map(ModelProfile.ratio) ?? 1 }
}

/// A session as its list shows it, named by its first step.
nonisolated struct TrailSummary: Identifiable, Equatable {
  /// The ID its route holds.
  let id: String
  var name: String
  var steps = 0
  /// When its newest result or step arrived, in milliseconds.
  var latest: Int
  /// How long ago that was, in words.
  var ago: String { Self.ago(latest) }
  /// Its newest steps' pictures, newest first.
  var covers: [Int] = []
  /// Its first step's set, whose title names it; none until that step has a result.
  var first: Int?
  /// Every step's name and prompt, which a search matches.
  var text = ""
  var making = false
  var pinned = false
  var videos = false
  var models: [String] = []

  static func ago(_ milliseconds: Int) -> String {
    Date(timeIntervalSince1970: Double(milliseconds) / 1000).formatted(.relative(presentation: .named))
  }

  /// Every session from its steps' sets, newest first, with the steps under way.
  static func all(sets: [StoreGallerySet], pending: [PendingStep], jobs: [Int: StoreJob]) -> [TrailSummary] {
    var found: [String: TrailSummary] = [:]
    for set in sets {
      guard let ref = set.originRef, ref.hasPrefix(Trail.prefix) else { continue }
      let id = String(ref.dropFirst(Trail.prefix.count))
      var trail = found[id] ?? TrailSummary(id: id, name: set.name, latest: set.latest)
      trail.name = set.name
      trail.first = set.id
      trail.steps += 1
      if let cover = set.cover, trail.covers.count < 3 { trail.covers.append(cover) }
      trail.text += "\n\(set.name)\n\(set.prompt ?? "")"
      trail.pinned = trail.pinned || set.pinned == true
      trail.videos = trail.videos || set.hasVideo
      if !set.model.isEmpty, !trail.models.contains(set.model) { trail.models.append(set.model) }
      found[id] = trail
    }
    let mine = Set(pending.flatMap(\.jobs))
    let making =
      pending.filter { $0.jobs.isEmpty || $0.jobs.contains { jobs[$0]?.underWay ?? true } }.map { ($0.trail, $0.prompt, $0.key) }
      + jobs.values.compactMap { job -> (String, String, Int)? in
        guard let ref = job.originRef, ref.hasPrefix(Trail.prefix), job.action == nil, job.underWay, !mine.contains(job.id) else { return nil }
        return (String(ref.dropFirst(Trail.prefix.count)), job.prompt ?? "", job.createdAt)
      }
    let listed = Set(found.keys)
    for (id, name, at) in making.sorted(by: { $0.2 < $1.2 }) {
      var trail = found[id] ?? TrailSummary(id: id, name: name, latest: at)
      if !listed.contains(id) { trail.steps += 1 }
      trail.latest = max(trail.latest, at)
      trail.text += "\n\(name)"
      trail.making = true
      found[id] = trail
    }
    return found.values.sorted { ($0.latest, $0.id) > ($1.latest, $1.id) }
  }
}
