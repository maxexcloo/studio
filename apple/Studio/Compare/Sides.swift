import Foundation
import StudioKit

/// One side of a comparison: a result of a variant, or the variant alone while it has none.
nonisolated struct Side: Identifiable, Equatable {
  let id: String
  let variant: CompareVariant
  var media: StoreMedia?
  /// What sets it apart, lettered where two would share a name and numbered where a variant made several.
  let label: String
  /// What else its result differs in from the others'.
  var facts: String?
}

/// A comparison's prompts and seeds down the side, its models across and the sides each pair made.
nonisolated struct Matrix: Equatable {
  struct Row: Identifiable, Equatable {
    let id: String
    let name: String
    let prompt: String
    var cells: [[Side]]
  }

  let models: [String]
  let rows: [Row]
  /// How many images of each model wait to be chosen.
  let held: [String: Int]
}

/// The one LoRA and strength a label stored as "lora-id 0.8" names.
nonisolated struct LoraStrength: Equatable {
  let name: String
  let strength: Double

  init(name: String, strength: Double) {
    self.name = name
    self.strength = strength
  }

  init?(label: String) {
    guard let match = label.wholeMatch(of: /(.+) (-?\d+(?:\.\d+)?)/), let strength = Double(match.2) else { return nil }
    self.init(name: String(match.1), strength: strength)
  }
}

nonisolated extension CompareComparison {
  /// The variants' first results, once each has one.
  var firstResults: [StoreMedia]? {
    let firsts = variants.compactMap(\.media.first)
    return firsts.count > 1 && firsts.count == variants.count ? firsts : nil
  }

  /// The LoRA and strength a side ran at, where another side ran the same LoRA at a different one.
  func strength(of media: Int?) -> LoraStrength? {
    guard let media, let at = variants.firstIndex(where: { $0.media.contains { $0.id == media } }) else { return nil }
    let ran = variants.map { LoraStrength(label: $0.label) }
    guard let won = ran[at], won.strength != 0 else { return nil }
    return ran.contains { $0?.name == won.name && $0?.strength != won.strength } ? won : nil
  }

  func sides(modelName: (String) -> String?, loraName: (String) -> String?) -> [Side] {
    let labels = names(modelName: modelName, loraName: loraName)
    let shown = variants.flatMap(\.media)
    let differences = shown.count > 1 ? Dictionary(zip(shown.map(\.id), Contrast(shown).parts)) { first, _ in first } : [:]
    return zip(variants, labels).flatMap { variant, label -> [Side] in
      if variant.media.isEmpty { return [Side(id: "v\(variant.position)", variant: variant, label: label)] }
      return variant.media.enumerated().map { index, media in
        Side(
          id: "m\(media.id)", variant: variant, media: media,
          label: variant.media.count > 1 ? "\(label) · \(index + 1)" : label,
          facts: Self.facts(differences[media.id] ?? [], beside: label))
      }
    }
  }

  /// A side's differences, less those its label already names.
  private static func facts(_ parts: [Difference], beside label: String) -> String? {
    let lower = label.lowercased()
    let left = parts.filter { part in
      if lower.contains(part.short.lowercased()) { return false }
      if part.label == "LoRA" {
        if label == "Without", part.value == "None" { return false }
        if let named = LoraStrength(label: part.value), lower.contains(named.name.lowercased()), lower.contains(plain(named.strength)) {
          return false
        }
      }
      return true
    }
    return left.isEmpty ? nil : left.map(\.text).joined(separator: " · ")
  }

  private func names(modelName: (String) -> String?, loraName: (String) -> String?) -> [String] {
    let differ = firstResults.map { Contrast($0).names } ?? []
    let own = Self.distinct(variants.map(\.label))
    let all = variants.indices.map { index -> String in
      let variant = variants[index]
      let label = Self.loraLabel(own[index]) { loraName($0) ?? variant.media.first?.loraNames[$0] }
      // A model axis stores the model's ID as its label.
      if !label.isEmpty { return label == variant.model ? modelName(label) ?? variant.media.first?.modelName ?? "Variant" : label }
      if differ.indices.contains(index), !differ[index].isEmpty { return differ[index] }
      return modelName(variant.model) ?? "Variant"
    }
    let counts = Dictionary(all.map { ($0, 1) }, uniquingKeysWith: +)
    return all.enumerated().map { counts[$1] == 1 ? $1 : "\($1) \(Self.letter($0))" }
  }

  /// Labels without the parts every one of them holds, so each says only what differs.
  static func distinct(_ labels: [String]) -> [String] {
    let parts = labels.map { $0.components(separatedBy: " · ") }
    guard labels.count > 1, let first = parts.first else { return labels }
    let shared = Set(first.filter { part in parts.allSatisfy { $0.contains(part) } })
    return zip(labels, parts).map { label, parts in
      let own = parts.filter { !shared.contains($0) }.joined(separator: " · ")
      return own.isEmpty ? label : own
    }
  }

  /// "lora-id 0.8" as "0.8 · Detail Tweaker", the strength first so a narrow side never cuts it off.
  private static func loraLabel(_ label: String, title: (String) -> String?) -> String {
    let parts = label.components(separatedBy: " + ").map(LoraStrength.init(label:))
    let named = parts.compactMap { part in part.flatMap { part in title(part.name).map { (part.strength, $0) } } }
    guard named.count == parts.count else { return label }
    let on = named.filter { $0.0 != 0 }
    return on.isEmpty ? "Without" : on.map { "\(plain($0.0)) · \($0.1)" }.joined(separator: " + ")
  }

  /// A to Z, then AA to AZ, BA and on.
  static func letter(_ index: Int) -> String {
    var name = ""
    var number = index + 1
    while number > 0 {
      number -= 1
      name = String(UnicodeScalar(UInt8(65 + number % 26))) + name
      number /= 26
    }
    return name
  }

  /// The matrix a comparison makes, or nothing where it varies only its models or only something else.
  func matrix(_ sides: [Side]) -> Matrix? {
    var models: [String] = []
    var prompts: [String] = []
    for variant in variants {
      if !models.contains(variant.model) { models.append(variant.model) }
      if !prompts.contains(variant.prompt) { prompts.append(variant.prompt) }
    }
    func key(_ variant: CompareVariant) -> String {
      "\(prompts.firstIndex(of: variant.prompt) ?? 0):\(variant.seed.map(String.init) ?? "")"
    }
    var firsts: [(key: String, variant: CompareVariant)] = []
    var shared = false
    for variant in variants {
      let key = key(variant)
      if let first = firsts.first(where: { $0.key == key }) {
        shared = shared || first.variant.model != variant.model
      } else {
        firsts.append((key, variant))
      }
    }
    // Its models share prompts and seeds, where existing images compared as they are share neither.
    guard firsts.count > 1, shared else { return nil }
    let cells = Dictionary(grouping: sides) { "\(key($0.variant)) \($0.variant.model)" }
    let rows = prompts.enumerated().flatMap { number, prompt -> [Matrix.Row] in
      let own = firsts.filter { $0.variant.prompt == prompt }
      return own.enumerated().map { nth, first in
        let name = [prompts.count > 1 ? "Prompt \(number + 1)" : "", own.count > 1 ? "Image \(nth + 1)" : ""]
        return Matrix.Row(
          id: first.key, name: name.filter { !$0.isEmpty }.joined(separator: " · "), prompt: prompt,
          cells: models.map { cells["\(first.key) \($0)"] ?? [] })
      }
    }
    let held = Dictionary(variants.filter { $0.status == "held" }.map { ($0.model, 1) }, uniquingKeysWith: +)
    return Matrix(models: models, rows: rows, held: held)
  }
}

/// How many columns show the most of `count` cells of one shape inside a box, each under a label, and
/// a cell's width. Cells never go under the least width: the grid scrolls instead.
nonisolated func fitted(_ count: Int, in size: CGSize, ratio: Double, gap: Double, label: Double, least: Double = 150) -> (columns: Int, width: Double) {
  func across(_ columns: Int) -> Double { (size.width - gap * Double(columns - 1)) / Double(columns) }
  var best = (columns: 1, width: 0.0)
  for columns in 1...max(count, 1) {
    let rows = (Double(count) / Double(columns)).rounded(.up)
    let tall = (size.height - gap * (rows - 1)) / rows - label
    let width = min(across(columns), tall * ratio).rounded(.down)
    if width > best.width { best = (columns, width) }
  }
  if best.width >= least { return best }
  let columns = min(max(count, 1), max(1, Int((size.width + gap) / (least + gap))))
  return (columns, max(1, across(columns).rounded(.down)))
}
