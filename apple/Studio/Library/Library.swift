import Foundation
import Observation
import StudioKit

/// The models, LoRAs and collections this Studio has, read when a Library screen first shows and kept
/// current from then on.
@Observable
final class Library {
  private(set) var models: [LibraryRow] = [] { didSet { revision += 1 } }
  private(set) var loras: [LibraryRow] = [] { didSet { revision += 1 } }
  /// Goes up as the rows or ratings change, which says so without comparing them.
  private(set) var revision = 0
  private var named: [LibraryRow.Group: [String: LibraryRow]] = [:]
  /// The LoRAs liked together again and again.
  private(set) var liked: [LibraryLikedStack] = []
  private(set) var collections: [StoreCollection] = []
  /// The newest item in each collection, by its ID.
  private(set) var covers: [String: StoreMedia] = [:]
  /// The LoRAs liked (true) and disliked in Taste.
  private(set) var ratings: [String: Bool] = [:] { didSet { revision += 1 } }
  private(set) var loaded = false
  private(set) var problem: String?

  @ObservationIgnored private unowned let session: Session
  @ObservationIgnored private var listening: UUID?
  @ObservationIgnored private var reading: Task<Void, Never>?
  @ObservationIgnored private var taste: TastePreferences?
  /// The rating last sent, which the next waits for, as each sends the whole list.
  @ObservationIgnored private var rating: Task<Void, Never>?
  @ObservationIgnored private var unsent = 0
  /// How many items each cover was read for, so a changed collection reads it again.
  @ObservationIgnored private var covered: [String: Int] = [:]

  init(session: Session) { self.session = session }

  func row(_ group: LibraryRow.Group, _ id: String) -> LibraryRow? {
    named[group]?[id]
  }

  /// Whether the account's group may use LoRAs; Studio refuses the rest theirs.
  var usesLoras: Bool { session.me?.access.features["loras"] != false }

  func start() async {
    guard listening == nil else { return }
    listening = session.listen { [weak self] in self?.receive($0) }
    await load()
  }

  func load() async {
    reading?.cancel()
    let task = Task { await read() }
    reading = task
    await task.value
  }

  private func read() async {
    do {
      async let collections = session.send(API.getGalleryCollections())
      async let records = self.records("models")
      async let guides = self.records("guides")
      async let loras = usesLoras ? self.records("loras") : []
      async let cards = session.send(API.getLibraryModels())
      async let models = session.send(API.getModels())
      async let uses = try? session.send(API.getLibraryLorasUsage())
      async let runs = try? session.send(API.getUsageStatistics(days: "30", owner: session.me.map { String($0.id) }))
      async let cloud = session.has(plugin: "cloud") ? try? session.send(API.getCloudModels()) : nil
      async let taste = session.has(plugin: "taste") ? try? session.send(API.getTasteProfile()) : nil
      self.collections = try await Self.sorted(collections)
      let source = try await LibrarySources(
        models: models.data, cards: cards.data, records: records, guides: guides, loras: loras, uses: uses?.items ?? [],
        runs: runs ?? [], cloud: cloud?.data ?? [], administrator: session.administrator)
      liked = await uses?.stacks ?? []
      rate(await taste?.preferences)
      let rows = await source.rows()
      try Task.checkCancellation()
      if self.models != rows.models { self.models = rows.models }
      if self.loras != rows.loras { self.loras = rows.loras }
      named = rows.named
      (loaded, problem) = (true, nil)
    } catch is CancellationError {
    } catch {
      problem = error.localizedDescription
    }
  }

  private func records(_ kind: String) async throws -> [LibraryEntry] {
    var after: String?
    var all: [LibraryEntry] = []
    repeat {
      let page = try await session.send(API.getLibraryItems(kind: kind, after: after))
      all += page.items
      after = page.nextCursor.isEmpty ? nil : page.nextCursor
    } while after != nil
    return all
  }

  private func receive(_ event: StudioEvent) {
    switch event {
    case .libraryItemSaved, .libraryItemDeleted, .libraryAdapterChanged, .libraryFleetChanged, .civitaiUpdatesChecked,
      .tasteChanged, .reset:
      again()
    case .galleryCollectionSaved(let saved):
      collections.removeAll { $0.id == saved.id }
      collections = Self.sorted(collections + [saved])
      Task { await cover(saved) }
    case .galleryCollectionDeleted(let gone): collections.removeAll { $0.id == gone.id }
    default: break
    }
  }

  /// Reads everything again once a burst of changes settles.
  private func again() {
    reading?.cancel()
    reading = Task {
      try? await Task.sleep(for: .milliseconds(500))
      if !Task.isCancelled { await read() }
    }
  }

  // MARK: Ratings

  private func rate(_ preferences: TastePreferences?) {
    taste = preferences
    // Those still on their way show already.
    guard unsent == 0 else { return }
    var next: [String: Bool] = [:]
    for ref in preferences?.dislikes.refs ?? [] where ref.kind == "loras" { next[ref.id] = false }
    for ref in preferences?.likes.refs ?? [] where ref.kind == "loras" { next[ref.id] = true }
    ratings = next
  }

  /// Likes or dislikes a LoRA in Taste; the same again clears it.
  func rate(_ lora: String, _ liked: Bool) {
    guard taste != nil else { return }
    let next = ratings[lora] == liked ? nil : liked
    ratings[lora] = next
    func side(_ side: TasteSide, holds: Bool) -> TasteSideInput {
      var refs = side.refs.filter { $0.kind != "loras" || $0.id != lora }
        .map { TasteRefInput(always: $0.always, id: $0.id, kind: $0.kind, never: $0.never) }
      if holds { refs.append(TasteRefInput(id: lora, kind: "loras")) }
      return TasteSideInput(refs: refs, text: side.text)
    }
    unsent += 1
    rating = Task { [rating] in
      await rating?.value
      if let taste {
        let edit = TastePreferenceEditInput(
          dislikes: side(taste.dislikes, holds: next == false), likes: side(taste.likes, holds: next == true))
        await session.perform { self.taste = try await session.send(API.patchTasteProfile(body: edit)).preferences }
      }
      unsent -= 1
      // What Studio holds, which leaves out one it refused.
      rate(taste)
    }
  }

  // MARK: Collections

  private static func sorted(_ list: [StoreCollection]) -> [StoreCollection] {
    list.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
  }

  /// Reads a collection's newest item for its cover, once for as many as it holds.
  func cover(_ collection: StoreCollection) async {
    guard covered[collection.id] != collection.count else { return }
    covered[collection.id] = collection.count
    guard collection.count > 0 else { return covers[collection.id] = nil }
    let page = try? await session.send(API.getMedia(collection: collection.id, limit: "1"))
    if let page { covers[collection.id] = page.items.first } else { covered[collection.id] = nil }
  }

  func addCollection(_ name: String) async {
    await session.perform {
      session.tell(.galleryCollectionSaved(try await session.send(API.postGalleryCollections(body: HttpapiCollectionFormInput(name: name)))))
    }
  }

  func rename(_ collection: StoreCollection, to name: String) {
    let before = collections
    var next = collection
    next.name = name
    collections = Self.sorted(collections.map { $0.id == next.id ? next : $0 })
    Task {
      let saved = await session.perform {
        _ = try await session.send(API.putGalleryCollections(collection: collection.id, body: HttpapiCollectionFormInput(name: name)))
      }
      if !saved { collections = before }
    }
  }

  func delete(_ collection: StoreCollection) {
    let before = collections
    collections.removeAll { $0.id == collection.id }
    Task {
      if await !session.perform({ _ = try await session.send(API.deleteGalleryCollections(collection: collection.id)) }) {
        collections = before
      }
    }
  }

  // MARK: Using

  /// The composer's draft with a model or LoRA put in it, on what that makes.
  func draft(_ row: LibraryRow) -> ComposerStart? {
    guard let kind = row.kind.flatMap(GalleryQuery.Kind.init) else { return nil }
    var draft = current(kind)
    if row.group == .models {
      if draft.model != row.id, let model = session.catalogue.model(row.id) { draft.move(to: model) }
      draft.model = row.id
    } else {
      add([Draft.Lora(name: row.id, strength: row.strength)], of: row.family, to: &draft, kind)
    }
    return .draft(kind, draft)
  }

  func draft(_ loras: [StoreLoRA]) -> ComposerStart {
    let first = loras.lazy.compactMap { self.row(.loras, $0.name) }.first
    let kind = first?.kind.flatMap(GalleryQuery.Kind.init) ?? .image
    var draft = current(kind)
    add(
      loras.map { Draft.Lora(name: $0.name, strength: $0.strength, triggers: $0.triggers.isEmpty ? nil : $0.triggers) },
      of: first?.family, to: &draft, kind)
    return .draft(kind, draft)
  }

  /// What is being written already, where it makes the same thing.
  private func current(_ kind: GalleryQuery.Kind) -> Draft {
    session.composer.kind == kind ? session.composer.draft : Draft()
  }

  /// Adds LoRAs beside those the draft has, moving it to a model that can load them if its own can't.
  private func add(_ loras: [Draft.Lora], of family: String?, to draft: inout Draft, _ kind: GalleryQuery.Kind) {
    draft.loras.removeAll { had in loras.contains { $0.name == had.name } }
    draft.loras += loras
    guard let family else { return }
    let models = session.catalogue.offered(kind).filter { $0.family == family && $0.caps.loras == true }
    let usual = kind == .video ? session.catalogue.work?.videoModel : session.catalogue.work?.imageModel
    let now = draft.model.isEmpty ? usual : draft.model
    if !models.contains(where: { $0.id == now }), let next = Catalogue.first(models) { draft.move(to: next) }
  }
}

/// Everything the Library's rows are made from.
private nonisolated struct LibrarySources: Sendable {
  let models: [HttpapiModelEntry]
  let cards: [LibraryModelSummary]
  let records: [LibraryEntry]
  let guides: [LibraryEntry]
  let loras: [LibraryEntry]
  let uses: [LibraryLoraUse]
  let runs: [StoreUsageRecord]
  let cloud: [CloudGenerationModel]
  let administrator: Bool

  @concurrent func rows() async -> (models: [LibraryRow], loras: [LibraryRow], named: [LibraryRow.Group: [String: LibraryRow]]) {
    func described(_ rows: [LibraryRow]) -> [LibraryRow] {
      rows.map { row in
        var row = row
        row.describe()
        return row
      }
    }
    func named(_ rows: [LibraryRow]) -> [String: LibraryRow] { Dictionary(rows.map { ($0.id, $0) }) { first, _ in first } }
    let models = described(modelRows() + cloudRows())
    let loras = described(loraRows())
    return (models, loras, [.models: named(models), .loras: named(loras)])
  }

  /// The words Studio uses for what a model does, in the order one that does several is known by.
  private static let types = [
    ("chat", "Text"), ("embedding", "Embedding"), ("video", "Video"), ("audio", "Audio"), ("image", "Image"),
    ("image_mask", "Mask"), ("mask", "Mask"), ("upscale", "Upscale"), ("embed", "Embedding"), ("lora", "LoRA"),
  ]

  private static let states = [
    "resident": "Ready", "loading": "Loading", "cold": "Loads on Use", "closing": "Loads on Use", "parked": "Loads on Use",
    "failed": "Failed",
  ]

  private var guideTexts: [String: (name: String, text: String)] {
    Dictionary(guides.map { ($0.id, ($0.name, $0.data.fields["instruction"]?.text ?? "")) }) { $1 }
  }

  private func review(_ record: LibraryEntry?) -> String {
    guard administrator else { return "" }
    guard let record, record.version > 0 else { return "Reviewed" }
    guard let review = record.reviewed else { return "Not Reviewed" }
    return review.changed == true ? "Changed" : "Reviewed"
  }

  private func modelRows() -> [LibraryRow] {
    let named = Dictionary(models.map { ($0.id, $0) }) { $1 }
    let saved = Dictionary(records.map { ($0.id, $0) }) { $1 }
    let guides = guideTexts
    var used: [String: (runs: Int, failed: Int, liked: Int, rated: Int)] = [:]
    for day in runs {
      let was = used[day.model] ?? (0, 0, 0, 0)
      used[day.model] = (was.runs + day.completed + day.failed, was.failed + day.failed, was.liked + day.starred, was.rated + day.marked)
    }
    let rows = cards.compactMap { summary -> LibraryRow? in
      let card = summary.model.fields
      guard let id = card["id"]?.text else { return nil }
      let entry = named[id]
      let record = saved[id]
      let can = card["capabilities"]?.fields ?? [:]
      func does(_ key: String) -> Bool { can[key].map { $0 != .bool(false) && $0 != .null } ?? false }
      // Only administrators see the models that only serve others.
      let makes = ["chat", "image_generation", "video_generation", "audio_generation"].contains { can[$0] == .bool(true) }
      guard administrator || can.isEmpty || makes else { return nil }
      let name = [entry?.name, summary.name].compactMap(\.self).first { !$0.isEmpty } ?? id
      var row = LibraryRow(id: id, group: .models, name: name)
      let about = record?.description.trimmed ?? ""
      row.about = about == name ? "" : about
      row.type = Self.types.first { does($0.0) || does("\($0.0)_generation") }?.1 ?? "Other"
      row.family = entry?.familyName ?? "Other"
      row.uncensored = summary.uncensored ?? false
      row.review = review(record)
      row.status = Self.states[card["state"]?.text ?? ""] ?? "Offline"
      if row.status == "Failed" || row.status == "Loading" { row.alert = row.status }
      row.pinned = card["pinned"] == .bool(true)
      (row.savedAt, row.version) = (record?.savedAt ?? 0, record?.version ?? 0)
      row.kind = ["image", "video", "audio"].first { does("\($0)_generation") }
      // A guide is filed under the model's family, or its own ID without one.
      row.guide = guides[entry?.family.flatMap { $0.isEmpty ? nil : $0 } ?? id]
      row.source = entry?.civitai.flatMap(URL.init)
      row.facts = facts(entry?.capabilities, type: row.type, context: card["max_model_len"]?.number)
      if let use = used[id], use.runs > 0 {
        row.usage = [
          LibraryRow.Fact("Runs", use.runs.formatted()),
          LibraryRow.Fact("Failed", use.failed > 0 ? Self.percent(use.failed, of: use.runs) : nil),
          LibraryRow.Fact("Liked", use.rated > 0 ? Self.percent(use.liked, of: use.rated) : nil),
        ].compactMap(\.self)
      }
      row.words = [id, name, row.type, about, row.family, row.guide?.name ?? "", row.status, row.uncensored ? "Uncensored" : "Censored"]
        .joined(separator: " ")
      return row
    }
    return administrator ? rows : Self.withoutVariants(rows)
  }

  private static func percent(_ part: Int, of all: Int) -> String {
    (Double(part) / Double(all)).formatted(.percent.precision(.fractionLength(0)))
  }

  /// One row for each model a person picks, without its other sizes on disk.
  private static func withoutVariants(_ rows: [LibraryRow]) -> [LibraryRow] {
    let names = Set(rows.map { $0.name.trimmed.lowercased() })
    let ids = Set(rows.map { $0.id.lowercased() })
    return rows.filter { row in
      if let match = row.name.trimmed.wholeMatch(of: /(.+?)\s+\([^)]*\d[^)]*\)/), names.contains(match.1.trimmingCharacters(in: .whitespaces).lowercased()) {
        return false
      }
      let variant = /(.+?)-(?:bf16|fp16|fp8|fp4|i8g?|iq\d+[a-z]*|q\d+[a-z0-9_]*|fast|\d+step(?:-[a-z0-9]+)?)/.ignoresCase()
      if let match = row.id.wholeMatch(of: variant), ids.contains(match.1.lowercased()) { return false }
      return true
    }
  }

  private func facts(_ caps: QueueCapabilities?, type: String, context: Double?) -> [LibraryRow.Fact] {
    guard let caps else { return [] }
    func yes(_ value: Bool?) -> String { value == true ? "Yes" : "No" }
    let all: [LibraryRow.Fact?]
    switch caps.kind {
    case "image":
      let fixed = (caps.fixedSteps ?? 0) > 0
      let steps = fixed ? caps.fixedSteps! : caps.defaultSteps ?? 0
      all = [
        .init("Edit", yes(caps.edit)),
        .init("References", (caps.references ?? 0) > 0 ? caps.references!.formatted() : nil),
        .init("Steps", steps > 0 ? "\(steps)\(fixed ? " (Fixed)" : "")" : nil),
        .init("Guidance", (caps.guidance ?? 0) > 0 ? caps.guidance!.formatted() : "None"),
        .init("Negative Prompt", yes(caps.negative)),
        .init("LoRAs", yes(caps.loras)),
        .init("Transparent", caps.transparent == true ? "Yes" : nil),
      ]
    case "video":
      let length = caps.length.flatMap { length -> String? in
        guard length.fps > 0 else { return nil }
        func seconds(_ frames: Int) -> String { (Double(frames) / length.fps).formatted(.number.precision(.fractionLength(1))) }
        return "\(seconds(length.minFrames))–\(seconds(length.maxFrames)) s at \(Int(length.fps.rounded())) fps"
      }
      all = [
        .init("Length", length), .init("Start Frame", yes(caps.startFrame)), .init("Sound", yes(caps.audio)),
        .init("LoRAs", yes(caps.loras)),
      ]
    case "chat":
      all = [.init("Reads Images", yes(caps.vision)), .init("Context", context.map { "\(Int($0).formatted()) Tokens" })]
    default: all = []
    }
    return all.compactMap(\.self)
  }

  /// A cloud model offering images and videos is listed under each kind it makes by its own entry.
  private func cloudRows() -> [LibraryRow] {
    let saved = Dictionary(records.map { ($0.id, $0) }) { $1 }
    let guides = guideTexts
    return cloud.map { model in
      var row = LibraryRow(id: model.id, group: .models, name: model.name)
      row.about = saved[model.id]?.description.trimmed ?? ""
      row.type = Self.types.first { $0.0 == model.kind }?.1 ?? "Other"
      row.family = "Cloud"
      row.status = "Ready"
      row.cloud = true
      row.kind = model.kind
      row.review = review(saved[model.id])
      row.guide = guides[model.family]
      row.facts = facts(model.capabilities, type: row.type, context: nil)
      row.words = [model.name, row.type, row.about, "Cloud", model.familyName ?? ""].joined(separator: " ")
      return row
    }
  }

  private func loraRows() -> [LibraryRow] {
    var kinds: [String: Set<String>] = [:]
    var names: [String: String] = [:]
    for model in models {
      guard let family = model.family, !family.isEmpty else { continue }
      kinds[family, default: []].insert(model.capabilities.kind)
      if let name = model.familyName { names[family] = name }
    }
    let uses = Dictionary(self.uses.map { ($0.name, $0) }) { $1 }
    return loras.map { record in
      let data = record.data.fields
      var row = LibraryRow(id: record.id, group: .loras, name: record.name.isEmpty ? record.id : record.name)
      row.about = record.description.trimmed
      let family = data["family"]?.text ?? ""
      row.kind = ["image", "video"].first { kinds[family]?.contains($0) == true }
      row.type = row.kind?.capitalized ?? "Other"
      row.family = family.isEmpty ? "Other" : names[family] ?? family
      row.cover = data["cover"]?.number.map(Int.init) ?? uses[record.id]?.latest
      if row.cover == 0 { row.cover = nil }
      row.uncensored = record.uncensored
      row.review = review(record)
      // A Studio that can't see Radiance's files doesn't say, so only a LoRA known to be missing is.
      row.installed = record.installed != false
      row.update = record.outdated == true ? record.latest?.name ?? "" : nil
      row.status = record.installed.map { $0 ? "Installed" : "Available" } ?? ""
      if record.unloadable == true { row.alert = "No model can load it." }
      (row.savedAt, row.version) = (record.savedAt ?? 0, record.version)
      row.role = data["role"]?.text ?? ""
      if let slider = data["slider"]?.fields, !slider.isEmpty {
        row.triggers = [slider["positive"]?.text ?? "", slider["negative"]?.text ?? ""].filter { !$0.isEmpty }
      } else {
        row.triggers = data["triggers"]?.list.compactMap(\.text) ?? []
      }
      row.strength = data["strength"]?.number ?? 0.8
      row.range = data["strengthRange"]?.list.compactMap(\.number)
      row.tags = data["tags"]?.list.compactMap(\.text) ?? []
      row.source = data["source"]?.text.flatMap(URL.init)
      if let guidance = data["guidance"]?.text, !guidance.trimmed.isEmpty { row.guide = ("", guidance) }
      row.facts = [
        LibraryRow.Fact("Strength", row.strength.formatted()),
        LibraryRow.Fact("Range", row.range.flatMap { $0.count == 2 ? "\($0[0].formatted())–\($0[1].formatted())" : nil }),
        LibraryRow.Fact("Role", row.role.capitalized), LibraryRow.Fact("Update Available", row.update),
      ].compactMap(\.self)
      if let use = uses[record.id], use.uses > 0 { row.usage = [LibraryRow.Fact("Used", use.uses.formatted())].compactMap(\.self) }
      row.words = ([row.name, record.id, row.about, row.family] + row.triggers + row.tags).joined(separator: " ")
      return row
    }
  }
}
