import Foundation
import Observation
import StudioKit

/// A model that makes media, on Radiance or in the cloud, as every picker lists it.
struct MediaModel: Identifiable, Hashable {
  let id: String
  let name: String
  let state: String
  var cloud = false
  let family: String
  let caps: QueueCapabilities
  /// The only shapes, qualities and resolutions it takes, where it lists them.
  var aspects: [String] = []
  var qualities: [String] = []
  var resolutions: [String] = []
  /// Whether it runs both alone and beside text, so its speed can be chosen.
  var twoWays = false
  /// No administrator has reviewed it, so choosers leave it out.
  var unreviewed = false

  static func == (a: Self, b: Self) -> Bool { a.id == b.id && a.state == b.state && a.name == b.name && a.caps == b.caps }
  func hash(into hasher: inout Hasher) { hasher.combine(id) }

  enum Status { case ready, loads, loading, failed, offline }

  var status: Status {
    switch state {
    case "resident": .ready
    case "loading": .loading
    case "cold", "closing", "parked": .loads
    case "failed": .failed
    default: .offline
    }
  }

  var statusName: String {
    switch status {
    case .ready: "Ready"
    case .loads: "Loads on Use"
    case .loading: "Loading"
    case .failed: "Failed"
    case .offline: "Offline"
    }
  }

  var runs: Bool { status != .failed && status != .offline }
  var provider: StoreProvider { cloud ? .cloud : .radiance }
}

/// A LoRA with what its Library record adds.
struct LoraInfo: Identifiable, Hashable {
  let id: String
  let name: String
  let summary: String
  let family: String
  let strength: Double
  let triggers: [String]
  /// A slider's word for each side its strength pulls to.
  var slider: (positive: String, negative: String)?
  var range: ClosedRange<Double>?
  var hidden = false
  var unreviewed = false
  /// What it is for, such as style or speed.
  var role = ""
  var source: URL?
  var cover: Int?

  static func == (a: Self, b: Self) -> Bool { a.id == b.id }
  func hash(into hasher: inout Hasher) { hasher.combine(id) }

  /// One the model takes that has no record.
  init(unrecorded id: String) {
    self.id = id
    name = id
    summary = ""
    family = ""
    strength = 0.8
    triggers = []
  }

  init(_ record: LibraryEntry) {
    let data = record.data.fields
    id = record.id
    name = record.name.isEmpty ? record.id : record.name
    summary = record.description
    family = data["family"]?.text ?? data["base"]?.text ?? ""
    strength = data["strength"]?.number ?? 0.8
    if let words = data["slider"]?.fields, !words.isEmpty {
      let pair = (positive: words["positive"]?.text ?? "", negative: words["negative"]?.text ?? "")
      slider = pair
      triggers = [pair.positive, pair.negative].filter { !$0.isEmpty }
    } else {
      triggers = data["triggers"]?.list.compactMap(\.text) ?? []
    }
    if let bounds = data["strengthRange"]?.list.compactMap(\.number), bounds.count == 2, bounds[0] < bounds[1] {
      range = bounds[0]...bounds[1]
    }
    role = data["role"]?.text ?? ""
    source = data["source"]?.text.flatMap(URL.init)
    cover = data["cover"]?.number.map(Int.init).flatMap { $0 > 0 ? $0 : nil }
    hidden = data["hidden"] == .bool(true)
    unreviewed = record.version > 0 && record.reviewed == nil
  }
}

// Drafts and the routes that carry them are compared by what they hold.
nonisolated extension JSONValue: @retroactive Hashable {
  public func hash(into hasher: inout Hasher) { hasher.combine("\(self)") }
}

nonisolated extension JSONValue {
  var fields: [String: JSONValue] { if case .object(let fields) = self { fields } else { [:] } }
  var list: [JSONValue] { if case .array(let list) = self { list } else { [] } }
  var text: String? { if case .string(let text) = self { text } else { nil } }
  var number: Double? { if case .number(let number) = self { number } else { nil } }
}

extension StorePreferences {
  fileprivate func changed(by change: StorePreferencesInput) -> Self {
    func fields(_ value: some Encodable) -> [String: JSONValue]? {
      try? JSONDecoder().decode([String: JSONValue].self, from: JSONEncoder().encode(value))
    }
    guard let now = fields(self), let change = fields(change),
      let next = try? JSONDecoder().decode(Self.self, from: JSONEncoder().encode(now.merging(change) { $1 }))
    else { return self }
    return next
  }
}

/// The models, LoRAs, templates and choices that making something draws on, read once and kept current.
@Observable
final class Catalogue {
  private(set) var models: [GalleryQuery.Kind: [MediaModel]] = [:]
  private(set) var loaded = false
  private(set) var problem: String?
  private(set) var work: StoreWorkDefaults?
  private(set) var preferences: StorePreferences?
  /// Studio's own copy, and the changes it hasn't answered yet.
  @ObservationIgnored private var saved: StorePreferences?
  @ObservationIgnored private var unsaved: [StorePreferencesInput] = []
  private(set) var upscalers: [QueueUpscaleEngine] = []
  private(set) var templates: [String: [LibraryTemplate]] = [:]
  private(set) var loras: [String: LoraInfo] = [:]
  /// The text model that writes prompts, empty without one.
  private(set) var writer = ""

  @ObservationIgnored private unowned let session: Session
  private var fits: [String: [String]] = [:]
  /// How large each LoRA a model takes is, as a model holds only so much at full strength.
  private var ranks: [String: [String: Double]] = [:]
  @ObservationIgnored private var listening: UUID?
  @ObservationIgnored private var refreshing: Task<Void, Never>?

  init(session: Session) { self.session = session }

  func start() {
    listening = session.listen { [weak self] in self?.receive($0) }
    refresh()
  }

  func stop() {
    refreshing?.cancel()
    if let listening { session.unlisten(listening) }
  }

  func refresh() {
    refreshing?.cancel()
    refreshing = Task {
      async let models: Void = readModels()
      async let work = session.send(API.getSettingsWork())
      async let preferences = session.send(API.getPreferences())
      async let upscalers = session.send(API.getUpscale())
      _ = await models
      if let work = try? await work { self.work = work }
      if let preferences = try? await preferences { take(preferences) }
      if let engines = try? await upscalers { self.upscalers = engines.engines }
      await readWriting()
    }
  }

  /// Reads the models' states again, which change without an event.
  func readModels() async {
    do {
      async let local = session.send(API.getModels())
      let cloud = session.has(plugin: "cloud") ? (try? await session.send(API.getCloudModels()))?.data ?? [] : []
      let all =
        try await local.data.map {
          MediaModel(
            id: $0.id, name: $0.name, state: $0.state, family: $0.familyName ?? "Other", caps: $0.capabilities,
            twoWays: $0.twoWays ?? false, unreviewed: $0.unreviewed ?? false)
        }
        + cloud.map {
          MediaModel(
            id: $0.id, name: $0.name, state: "resident", cloud: true, family: "Cloud", caps: $0.capabilities,
            aspects: $0.aspects, qualities: $0.qualities, resolutions: $0.resolutions, unreviewed: $0.unreviewed ?? false)
        }
      var next: [GalleryQuery.Kind: [MediaModel]] = [:]
      for model in all {
        if let kind = GalleryQuery.Kind(rawValue: model.caps.kind) { next[kind, default: []].append(model) }
      }
      if next != models { models = next }
      problem = nil
      loaded = true
    } catch is CancellationError {
    } catch {
      problem = error.localizedDescription
    }
  }

  private func readWriting() async {
    for kind in ["change", "animate", "improve"] {
      if let list = try? await session.send(API.getLibraryTemplates(kind: kind)) { templates[kind] = list.items }
    }
    if session.has(plugin: "chat"), let text = try? await session.send(API.getChatModels()) {
      writer = preferences?.uncensoredWriting == true && !text.uncensored.isEmpty ? text.uncensored : text.default
      if writer.isEmpty { writer = text.automatic }
    }
    await readLoras()
  }

  private func readLoras() async {
    var after: String?
    var all: [String: LoraInfo] = [:]
    repeat {
      guard let page = try? await session.send(API.getLibraryItems(kind: "loras", after: after)) else { return }
      for record in page.items { all[record.id] = LoraInfo(record) }
      after = page.nextCursor.isEmpty ? nil : page.nextCursor
    } while after != nil
    loras = all
  }

  /// The LoRAs a model takes, by ID.
  func loras(for model: String) async throws -> [String] {
    if let known = fits[model] { return known }
    let cards = try await session.send(API.getLibraryLoras(model: model)).data.compactMap(\.self)
    let ids = cards.compactMap { $0["id"]?.text }
    ranks[model] = Dictionary(cards.compactMap { card in card["id"]?.text.flatMap { id in card["rank"]?.number.map { (id, $0) } } }) { $1 }
    fits[model] = ids
    return ids
  }

  /// Whether LoRAs, with those a model always runs, are more than it holds at full strength.
  func crowds(_ loras: [String], on model: MediaModel) -> Bool {
    guard !loras.isEmpty, let most = model.caps.loraRank, most > 0, let ranks = ranks[model.id] else { return false }
    return Set(loras + model.caps.defaultLoras).reduce(0) { $0 + (ranks[$1] ?? 0) } > Double(most)
  }

  /// The LoRAs a model takes, once they have been read.
  func known(for model: String) -> [String]? { fits[model] }

  /// How many of a model's LoRAs a chooser leaves out until they are reviewed.
  func unreviewed(among ids: [String]?, keeping kept: Set<String>) -> Int {
    (ids ?? []).count { !kept.contains($0) && loras[$0].map { $0.unreviewed && !$0.hidden } == true }
  }

  /// The models a chooser offers: reviewed ones, and any already in use.
  func offered(_ kind: GalleryQuery.Kind, keeping kept: String = "") -> [MediaModel] {
    (models[kind] ?? []).filter { !$0.unreviewed || $0.id == kept }
  }

  func model(_ id: String) -> MediaModel? { models.values.joined().first { $0.id == id } }

  /// Whether Studio's assistant can write prompts here.
  var writes: Bool {
    !writer.isEmpty && session.has(plugin: "chat") && session.me?.access.features["promptAssistant"] != false
  }

  /// Shows a changed choice at once, and puts it back if Studio refuses it. Changes go one at a time, so quick ones
  /// land in the order they were made.
  func save(_ change: StorePreferencesInput) {
    unsaved.append(change)
    preferences = preferences?.changed(by: change)
    guard unsaved.count == 1 else { return }
    Task {
      while let next = unsaved.first {
        var answer: StorePreferences?
        await session.perform { answer = try await session.send(API.patchPreferences(body: next)) }
        unsaved.removeFirst()
        if let answer = answer ?? saved { take(answer) }
      }
    }
  }

  /// Takes Studio's copy, with the changes still on their way to it on top.
  private func take(_ answer: StorePreferences) {
    saved = answer
    let next = unsaved.reduce(answer) { $0.changed(by: $1) }
    if next != preferences { preferences = next }
  }

  /// The model new work starts on when nobody chose one: never the cloud's, which is paid for.
  static func first(_ list: [MediaModel]) -> MediaModel? {
    let local = list.filter { !$0.cloud && !$0.unreviewed }
    return local.first { $0.status == .ready } ?? local.first
  }

  private func receive(_ event: StudioEvent) {
    switch event {
    case .preferencesChanged(let changed): take(changed)
    case .modelLoading, .modelsPaused, .libraryFleetChanged:
      fits = [:]
      Task { await readModels() }
    case .libraryItemSaved, .libraryItemDeleted, .libraryAdapterChanged:
      fits = [:]
      Task { await readWriting() }
    case .accountChanged, .groupChanged, .groupDefault, .reset:
      fits = [:]
      refresh()
    default: break
    }
  }
}
