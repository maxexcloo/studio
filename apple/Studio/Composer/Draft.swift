import Foundation
import StudioKit

/// What the composer holds for one output, kept on this device until it is sent or cleared.
nonisolated struct Draft: Codable, Hashable {
  struct Lora: Codable, Hashable, Identifiable {
    var name: String
    var strength: Double
    var enabled = true
    /// The trigger words added; nil adds them all.
    var triggers: [String]?

    var id: String { name }
  }

  struct Reference: Codable, Hashable, Identifiable {
    var item: Int
    var role: ReferenceRole
    var index = 0
    /// A clip sent without its sound.
    var muted = false

    var id: String { "\(role.rawValue) \(index)" }
  }

  var prompt = ""
  var negative = ""
  /// Empty follows Studio's default, then the first model ready.
  var model = ""
  /// Empty makes the model's own size, or one shaped like the picture it works from.
  var size = ""
  /// 0 follows the defaults.
  var count = 0
  var seconds = 0
  var steps: Int?
  var guidance: Double?
  var seed: UInt64?
  var sampler: String?
  var rebalance: JSONValue?
  /// How far an edit moves from its first picture.
  var strength: Double?
  /// A mask's soft edge in pixels.
  var feather: Int?
  var quality: String?
  var resolution: String?
  var sound = true
  var transparent = false
  var speed: String?
  var loras: [Lora] = []
  /// The failed job it is sent in place of, which goes once this runs.
  var replaces: Int?
  var references: [Reference] = []
  /// Fills a video model's reference media rather than its frames, where it takes either.
  var media = false
  /// A PNG data URL, white where the first picture is repainted.
  var mask: String?
  var upscale = false
  var upscaleModel: String?
  var upscaleSize: String?
  /// The Enhance level and add-ons; nil follows Settings.
  var enhance: String?
  var addOns: [String]?
  /// How speech is spoken or, for music, its style.
  var instructions = ""
  var voice = ""
  var guideFrame: Int?
  var parent: Int?

  /// Whether Clear would take anything away.
  var isEmpty: Bool { self == Draft() }

  func reference(_ slot: ReferenceSlot) -> Reference? {
    references.first { $0.role == slot.role && $0.index == slot.index }
  }

  mutating func fill(_ slot: ReferenceSlot, with item: Int) {
    empty(slot)
    references.append(Reference(item: item, role: slot.role, index: slot.index))
  }

  mutating func empty(_ slot: ReferenceSlot) {
    // A mask is painted over the first picture, so it goes when that does.
    if slot.index == 0, slot.role == .reference { mask = nil }
    references.removeAll { $0.role == slot.role && $0.index == slot.index }
  }

  /// Exchanges what two places hold, either of which may be free.
  mutating func swap(_ a: ReferenceSlot, _ b: ReferenceSlot) {
    guard a.id != b.id else { return }
    if [a, b].contains(where: { $0.role == .reference && $0.index == 0 }) { mask = nil }
    for at in references.indices {
      if references[at].role == a.role, references[at].index == a.index {
        (references[at].role, references[at].index) = (b.role, b.index)
      } else if references[at].role == b.role, references[at].index == b.index {
        (references[at].role, references[at].index) = (a.role, a.index)
      }
    }
  }

  /// Whether any of a model's own settings has been changed.
  func isTuned(on model: MediaModel) -> Bool {
    steps != nil || guidance != nil || seed != nil || sampler != nil || rebalance != nil || strength != nil || feather != nil
      || (quality ?? model.qualities.first) != model.qualities.first || speed != nil || !sound || transparent || upscale
  }

  /// Puts the model's own settings back, keeping the words, size, references and LoRAs.
  mutating func untune(on model: MediaModel) {
    (steps, guidance, seed, sampler, rebalance, strength, feather) = (nil, nil, nil, nil, nil, nil, nil)
    (quality, speed, sound, transparent) = (model.qualities.first, nil, true, false)
    (upscale, upscaleModel, upscaleSize) = (false, nil, nil)
  }

  /// The references a model takes, in its order; the rest wait in the draft for one that does.
  func sent(to caps: QueueCapabilities) -> [Reference] { caps.slots(media: media).compactMap(reference) }

  /// An item's or job's recorded settings as a draft.
  init(settings: StoreSettings, prompt: String, model: String, kind: GalleryQuery.Kind) {
    self.prompt = prompt
    self.model = model
    negative = settings.negative ?? ""
    size = settings.size ?? ""
    count = settings.count ?? 1
    seconds = kind == .image ? 0 : Int((settings.seconds ?? 0).rounded())
    steps = settings.steps
    guidance = settings.guidance
    seed = settings.seed.flatMap { $0 == 0 ? nil : $0 }
    sampler = settings.sampler
    rebalance = settings.rebalance
    strength = settings.strength
    feather = settings.feather
    quality = settings.quality
    resolution = settings.resolution
    sound = settings.sound ?? true
    transparent = settings.background == "transparent"
    loras = settings.loras.map { Lora(name: $0.name, strength: $0.strength, triggers: $0.triggers.isEmpty ? nil : $0.triggers) }
    instructions = settings.instructions ?? ""
    voice = settings.voice ?? ""
    guideFrame = settings.guideFrame
    var counts: [ReferenceRole: Int] = [:]
    for reference in settings.references {
      let role = ReferenceRole(rawValue: reference.role) ?? (kind == .video ? .start : .reference)
      references.append(
        Reference(item: reference.id, role: role, index: counts[role, default: 0], muted: reference.muted ?? false))
      counts[role, default: 0] += 1
    }
    media = kind == .video && counts[.start] == nil && counts[.end] == nil && !references.isEmpty
  }

  init() {}

  /// Puts the draft on another model, keeping its words, references and LoRAs; the model's own
  /// settings replace the rest, and a chosen size keeps its shape.
  mutating func move(to model: MediaModel) {
    self.model = model.id
    (steps, guidance, sampler, rebalance, strength, feather) = (nil, nil, nil, nil, nil, nil)
    (resolution, seconds, sound, quality) = (nil, 0, true, model.qualities.first)
    if let sides = ModelProfile.sides(size) {
      let next = ModelProfile.size(ModelProfile.aspect(sides.w, sides.h), tier: nil, model.caps)
      size = next == model.caps.defaultSize ? "" : next
    }
    if model.caps.inpaint != true { mask = nil }
  }

  /// Studio's request for the draft, with only what the model takes and the draft changed.
  func request(on model: MediaModel, count: Int, seconds: Int) -> StoreJobInputInput {
    let caps = model.caps
    let video = caps.kind == "video"
    let prompt = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
    func some(_ text: String) -> String? {
      let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
      return text.isEmpty ? nil : text
    }
    var request = StoreJobInputInput(prompt: prompt)
    if caps.kind == "audio" {
      if caps.instructions == true { request.instructions = some(instructions) }
      if caps.voice == true || caps.voiceLibrary == true { request.voice = some(voice) }
      request.seconds = self.seconds > 0 ? Double(self.seconds) : nil
      request.seed = seed
      return request
    }
    let used = sent(to: caps)
    request.references =
      used.isEmpty ? nil : used.map { StoreReferenceInput(id: $0.item, muted: $0.muted ? true : nil, role: $0.role.rawValue) }
    request.size = some(size)
    request.enhance = enhance
    request.enhanceAddOns = addOns
    request.seconds = video && seconds > 0 ? Double(seconds) : nil
    if model.cloud {
      request.count = !video && count > 1 ? count : nil
      if !model.aspects.isEmpty, let sides = ModelProfile.sides(size) {
        request.aspect = ModelProfile.aspect(
          sides.w, sides.h, among: ModelProfile.aspects(video: video, listed: model.aspects))
      }
      request.quality = quality.flatMap { model.qualities.contains($0) ? $0 : nil }
      request.resolution = resolution.flatMap { resolutions(of: model).contains($0) ? $0 : nil }
      if video, caps.audio == true, !sound { request.sound = false }
      return request
    }
    if caps.negative == true { request.negative = some(negative) }
    request.count = video ? nil : count
    if (caps.fixedSteps ?? 0) == 0 { request.steps = steps }
    request.guidance = guidance
    request.seed = seed
    request.sampler = sampler.flatMap { caps.samplers.contains($0) ? $0 : nil }
    request.rebalance = rebalance.flatMap { caps.rebalance.contains($0) ? $0 : nil }
    if caps.strength == true, !used.isEmpty { request.strength = strength }
    if caps.feather == true, mask != nil { request.feather = feather }
    if caps.transparent == true, transparent { request.background = "transparent" }
    if model.twoWays, !video { request.speed = speed }
    if used.contains(where: { $0.role == .song }) {
      // Never past the clip's end, as after choosing a shorter length.
      let end = Int((Double(seconds) * (caps.length?.fps ?? 0)).rounded())
      request.guideFrame = guideFrame.map { end > 0 ? min($0, end) : $0 }
    }
    if caps.loras == true {
      let on = loras.filter(\.enabled)
      if !on.isEmpty { request.loras = on.map { StoreLoRAInput(name: $0.name, strength: $0.strength, triggers: $0.triggers) } }
    }
    if caps.inpaint == true { request.mask = mask }
    if !video, upscale {
      request.upscaleAfter = true
      request.upscaleModel = upscaleModel
      request.upscaleSize = upscaleSize
    }
    return request
  }

  /// A cloud model's resolutions for this draft: a video that ends on a picture makes at most 720p.
  func resolutions(of model: MediaModel) -> [String] {
    let ends = model.caps.kind == "video" && sent(to: model.caps).contains { $0.role == .end }
    return ends ? model.resolutions.filter { $0 != "1080p" } : model.resolutions
  }
}
