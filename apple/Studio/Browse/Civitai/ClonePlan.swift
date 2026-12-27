import Foundation
import StudioKit

/// What cloning a Civitai item runs here: which of its LoRAs a model takes, and Studio's request.
nonisolated enum ClonePlan {
  /// A LoRA an item used: its installed record here, else the Civitai version to install.
  struct Lora: Identifiable, Hashable {
    let id: String
    let name: String
    let base: String
    let strength: Double
    var installed: String?
    var version: Int?
    var triggers: [String]?
  }

  /// The LoRAs an item used, matched to those installed here by Civitai's version, else by name.
  static func loras(_ made: CivitaiGeneration?, named: [CivitaiUsedResource], library: [LibraryEntry]) -> [Lora] {
    (made?.resources ?? []).enumerated().compactMap { index, used in
      let ref = used.versionId.flatMap { $0 > 0 ? String($0) : nil } ?? used.hash ?? ""
      let model = ref.isEmpty ? nil : named.first { $0.ref == ref }
      let type = (model?.type ?? used.type ?? "").lowercased()
      guard ["lora", "locon", "dora", "lyco"].contains(where: type.hasPrefix) else { return nil }
      let own =
        model == nil ? BrowsePrompt.lora(used.name, among: library) : library.first { $0.installed == true && $0.id == model?.libraryId }
      let names = [model?.name, own?.name, used.name].compactMap(\.self).filter { !$0.isEmpty }
      let bases = [model?.baseModel, own?.data.fields["base"]?.text, own?.source?.baseModel].compactMap(\.self).filter { !$0.isEmpty }
      return Lora(
        id: "\(index):\(ref.isEmpty ? used.name ?? "" : ref)", name: names.first ?? "Not Listed by Civitai", base: bases.first ?? "",
        strength: used.weight.flatMap { $0 == 0 ? nil : $0 } ?? 1, installed: own?.id, version: model?.versionId,
        triggers: model.flatMap { $0.triggers.isEmpty ? nil : $0.triggers })
    }
  }

  /// Studio's request for an item on a model: its prompt and shape, and its steps and guidance where
  /// the `same` model made it. The post's prompt runs as its creator wrote it.
  static func request(_ item: CivitaiItem, on caps: QueueCapabilities, loras: [Lora], same: Bool, character: StoreCharacter?) -> StoreJobInputInput {
    let made = item.generation
    let video = caps.kind == "video"
    func some(_ text: String?) -> String? { text.flatMap { $0.isEmpty ? nil : $0 } }
    var prompt = BrowsePrompt.stripped(made?.prompt ?? "")
    var request = StoreJobInputInput()
    if caps.negative == true { request.negative = some(made?.negative) }
    if item.width > 0, item.height > 0 {
      request.size = ModelProfile.size(ModelProfile.aspect(item.width, item.height), pixels: ModelProfile.usualPixels(caps), caps)
    }
    request.seed = made?.seed.flatMap(UInt64.init)
    if same {
      if (caps.fixedSteps ?? 0) == 0 { request.steps = made?.steps.flatMap(Int.init).flatMap { $0 > 0 ? $0 : nil } }
      request.guidance = made?.guidance.flatMap(Double.init).flatMap { $0 > 0 ? $0 : nil }
    }
    if !video { request.count = 1 }
    let own = loras.compactMap { lora in lora.installed.map { StoreLoRAInput(name: $0, strength: lora.strength, triggers: nil) } }
    if !own.isEmpty { request.loras = own }
    if let character {
      let appearance = character.appearance.trimmingCharacters(in: .whitespacesAndNewlines)
      if !appearance.isEmpty, !prompt.contains(appearance) {
        prompt = "\(appearance)\n\n\(prompt)".trimmingCharacters(in: .whitespacesAndNewlines)
      }
      // A video's frames aren't references.
      let pictures = video ? [] : [character.face, character.turnaround, character.body, character.angle].compactMap(\.self)
        .filter { $0 > 0 }.prefix(min(2, caps.references ?? 0))
      if !pictures.isEmpty { request.references = pictures.map { StoreReferenceInput(id: $0, role: "reference") } }
    }
    request.prompt = prompt
    request.enhance = "off"
    request.enhanceAddOns = []
    return request
  }
}
