import Foundation
import StudioKit

/// What a new comparison varies, and the values it varies that over.
nonisolated struct Comparing: Codable, Hashable {
  enum Axis: String, Codable, CaseIterable, Identifiable {
    case lora, model, prompt, matrix, size, seed

    var id: Self { self }

    var title: String {
      switch self {
      case .lora: "LoRA"
      case .model: "Model"
      case .prompt: "Prompt"
      case .matrix: "Prompt & Model"
      case .size: "Resolution"
      case .seed: "Seed"
      }
    }

    var symbol: String {
      switch self {
      case .lora: "slider.horizontal.3"
      case .model: "cube"
      case .prompt: "text.quote"
      case .matrix: "square.grid.3x3"
      case .size: "aspectratio"
      case .seed: "dice"
      }
    }
  }

  struct Lora: Codable, Hashable, Identifiable {
    var name: String
    var strengths: [Double]
    var id: String { name }
  }

  /// A run's compared LoRAs at their strengths.
  typealias Mix = [LoraStrength]

  var axis = Axis.model
  var models: [String] = []
  var prompts: [String] = []
  var sizes: [String] = []
  var seeds: [UInt64] = []
  /// Images of each prompt on each model.
  var count = 4
  var scout = true
  var loras: [Lora] = []
  var mix = false
  var without = false

  static func randomSeeds(_ count: Int) -> [UInt64] { (0..<count).map { _ in .random(in: 0..<(1 << 31)) } }

  /// Strengths to compare a LoRA at: five across its suggested range in tenths, else 0.4 to 1.
  static func sweep(_ range: ClosedRange<Double>?) -> [Double] {
    guard let range, range.upperBound > range.lowerBound else { return [0.4, 0.6, 0.8, 1] }
    let step = (range.upperBound - range.lowerBound) / 4
    let all = (0...4).map { ((range.lowerBound + step * Double($0)) * 10).rounded() / 10 }
    return all.reduce(into: []) { if !$0.contains($1) { $0.append($1) } }
  }

  /// The compared LoRAs in each run: each alone at its strengths, or mixed, then none of them for Without.
  var mixes: [Mix] {
    guard !loras.isEmpty else { return [] }
    let runs: [Mix] =
      mix
      ? loras.reduce([[]]) { all, lora in all.flatMap { run in lora.strengths.map { run + [LoraStrength(name: lora.name, strength: $0)] } } }
      : loras.flatMap { lora in lora.strengths.map { [LoraStrength(name: lora.name, strength: $0)] } }
    return without ? runs + [[]] : runs
  }

  /// How many runs it makes; none until a LoRA comparison has its LoRA.
  var runs: Int {
    switch axis {
    case .lora: mixes.count
    case .matrix: max(prompts.count, 1) * models.count * count
    case .model: models.count
    case .prompt: prompts.count
    case .size: sizes.count
    case .seed: seeds.count
    }
  }

  /// Why it can't run, or nothing. `model` is the one a comparison of anything else runs on.
  @MainActor func problem(on model: MediaModel?, all: [MediaModel], prompt: String) -> String? {
    if axis == .lora, loras.isEmpty { return "Choose a LoRA to compare." }
    if axis == .matrix, models.isEmpty { return "Choose the models to compare." }
    if runs < 2 { return "Add at least two values to compare." }
    if axis != .prompt, prompt.isEmpty, axis != .matrix || prompts.isEmpty { return "Write a prompt." }
    let used = axis == .model || axis == .matrix ? all.filter { models.contains($0.id) } : [model].compactMap(\.self)
    if used.isEmpty { return "Choose a model." }
    return used.first { !$0.runs }.map { "\($0.name) is \($0.statusName.lowercased())." }
  }

  /// Studio's request for the comparison, whose runs share everything else in `base`.
  func input(_ base: CompareVariantInputInput, prompt: String) -> CompareRunInputInput {
    var base = base
    base.settings?.count = 1
    switch axis {
    case .matrix:
      let prompts = prompts.isEmpty ? [prompt] : prompts
      return CompareRunInputInput(
        matrix: CompareMatrixInput(base: base, count: count, models: models, prompts: prompts, scout: scout), prompt: prompts[0])
    case .lora:
      // The compared LoRAs go on top of the rest of the stack, every run on one seed.
      let stack = base.settings?.loras ?? []
      let compared = Set(loras.map(\.name))
      let seed = base.settings?.seed ?? Self.randomSeeds(1)[0]
      let variants = mixes.map { run in
        var variant = base
        variant.label = run.isEmpty ? "Without" : run.map { "\($0.name) \(plain($0.strength))" }.joined(separator: " + ")
        variant.settings?.seed = seed
        variant.settings?.loras =
          stack.filter { !compared.contains($0.name) }
          + run.map { run in
            StoreLoRAInput(name: run.name, strength: run.strength, triggers: stack.first { $0.name == run.name }?.triggers)
          }
        return variant
      }
      return CompareRunInputInput(prompt: prompt, variants: variants)
    case .model: return vary(base, models.map(JSONValue.string), prompt)
    case .prompt: return vary(base, prompts.map(JSONValue.string), prompts.first ?? prompt)
    case .size: return vary(base, sizes.map(JSONValue.string), prompt)
    case .seed: return vary(base, seeds.map { .number(Double($0)) }, prompt)
    }
  }

  private func vary(_ base: CompareVariantInputInput, _ values: [JSONValue], _ prompt: String) -> CompareRunInputInput {
    CompareRunInputInput(prompt: prompt, vary: CompareVariationInput(axis: axis.rawValue, base: base, values: values))
  }

  init() {}

  /// What a comparison varied, to set it up again.
  init?(_ run: CompareRunInput) {
    // A variant leaves out the prompt it shares with the comparison.
    let variants = run.variants.map { variant in
      (model: variant.model, settings: variant.settings, prompt: variant.settings?.prompt ?? run.prompt)
    }
    guard variants.count > 1, variants.allSatisfy({ $0.model != "" }) else { return nil }
    func distinct<V: Hashable>(_ values: [V?]) -> [V] {
      var seen: Set<V> = []
      return values.compactMap(\.self).filter { seen.insert($0).inserted }
    }
    models = distinct(variants.map(\.model))
    prompts = distinct(variants.map(\.prompt))
    seeds = distinct(variants.map(\.settings?.seed))
    sizes = distinct(variants.map(\.settings?.size))
    let rows = Dictionary(grouping: variants) { "\($0.settings?.seed ?? 0) \($0.prompt)" }
    let names = distinct(variants.flatMap { $0.settings?.loras.map { $0.name as String? } ?? [] })
    func strength(_ settings: StoreJobInput?, _ name: String) -> Double { settings?.loras.first { $0.name == name }?.strength ?? 0 }
    let varied = names.filter { name in Set(variants.map { strength($0.settings, name) }).count > 1 }

    if rows.count > 1, rows.values.contains(where: { Set($0.map(\.model)).count > 1 }) {
      axis = .matrix
      count = max(1, seeds.count)
    } else if models.count > 1 {
      axis = .model
    } else if prompts.count > 1 {
      axis = .prompt
    } else if sizes.count > 1 {
      axis = .size
    } else if !varied.isEmpty {
      axis = .lora
      loras = varied.map { name in Lora(name: name, strengths: distinct(variants.map { strength($0.settings, name) }).filter { $0 != 0 }) }
      let on = variants.map { variant in varied.count { strength(variant.settings, $0) != 0 } }
      without = on.contains(0)
      mix = on.contains { $0 > 1 }
    } else {
      axis = .seed
    }
  }
}

/// The choices last made on each axis, which start the next comparison; prompts stay in the draft.
nonisolated struct LastComparing: Codable {
  var axis = Comparing.Axis.model
  var models: [String] = []
  /// By name, since their pixels follow the shape.
  var sizes: [String] = []
  var seeds = 4
  var loras: [Comparing.Lora] = []
  var mix = false
  var without = false

  private static let key = "compare.setup"

  static func read() -> Self {
    UserDefaults.standard.data(forKey: key).flatMap { try? JSONDecoder().decode(Self.self, from: $0) } ?? Self()
  }

  func save() { UserDefaults.standard.set(try? JSONEncoder().encode(self), forKey: Self.key) }
}
