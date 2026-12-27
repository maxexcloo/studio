import Foundation
import StudioKit

/// A setting items differ in: its name, its value, how a line writes it and its shortest form.
nonisolated struct Difference: Equatable {
  let label: String
  let value: String
  let text: String
  let short: String

  init(_ label: String, _ value: String, text: String? = nil, short: String? = nil) {
    self.label = label
    self.value = value
    self.text = text ?? "\(label) \(value)"
    self.short = short ?? self.text
  }
}

/// What items set side by side differ in.
nonisolated struct Contrast {
  /// The settings that differ, in one order.
  private(set) var labels: [String] = []
  /// Each item named by its own values, empty where nothing sets it apart.
  private(set) var names: [String] = []
  /// Each item's differences in full.
  private(set) var parts: [[Difference]] = []

  init(_ items: [StoreMedia]) {
    let all = items.map(Self.settings)
    var keys: [String] = []
    var seen: Set<String> = []
    for (key, _) in all.joined() where seen.insert(key).inserted { keys.append(key) }
    let values = all.map { Dictionary($0) { first, _ in first } }
    let varied = keys.enumerated()
      .filter { _, key in Set(values.map { $0[key]?.text }).count > 1 }
      .sorted { (Self.rank($0.element), $0.offset) < (Self.rank($1.element), $1.offset) }
      .map(\.element)
    // A seed names a side only where nothing else does.
    let named = varied.contains { $0 != "seed" } ? varied.filter { $0 != "seed" } : varied

    for label in varied.compactMap({ key in values.lazy.compactMap { $0[key] }.first?.label }) where !labels.contains(label) {
      labels.append(label)
    }
    parts = values.map { own in varied.compactMap { own[$0] } }
    names = zip(items, values).map { item, values in
      let own = named.compactMap { values[$0] }
      let words = own.filter { $0.label == "Prompt" }.map(\.short)
      let prompt = words.isEmpty ? [] : [item.title.isEmpty ? Self.cut(words.joined(separator: ", ")) : item.title]
      return (prompt + own.filter { $0.label != "Prompt" }.map(\.short)).joined(separator: " · ")
    }
  }

  private static func rank(_ key: String) -> Int {
    ["word", "model", "lora", "steps", "cfg", "size", "seed"].firstIndex { key == $0 || key.hasPrefix($0 + ":") } ?? 9
  }

  private static func cut(_ text: String) -> String { text.count > 32 ? text.prefix(31) + "…" : text }

  private static func settings(_ item: StoreMedia) -> [(String, Difference)] {
    let settings = item.settings
    let typed = item.sourceMetadata?.fields["typedPrompt"]?.text ?? ""
    let words = (typed.isEmpty ? item.prompt : typed).split(separator: ",")
      .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
    var all = words.map { ("word:\($0)", Difference("Prompt", $0, text: $0)) }
    all.append(("model", Difference("Model", item.modelName, short: item.modelName)))
    if settings.loras.isEmpty {
      all.append(("lora", Difference("LoRA", "None", text: "No LoRA")))
    }
    for lora in settings.loras {
      let name = item.loraNames[lora.name] ?? lora.name.replacing(/\.safetensors$/.ignoresCase(), with: "")
      let value = "\(name) \(plain(lora.strength))"
      all.append(("lora:\(lora.name)", Difference("LoRA", value, short: value)))
    }
    if let steps = settings.steps, steps > 0, !item.modelName.contains(/\d+ steps/.ignoresCase()) {
      all.append(("steps", Difference("Steps", "\(steps)", text: "\(steps) Steps")))
    }
    if let guidance = settings.guidance, guidance > 0 { all.append(("cfg", Difference("CFG", plain(guidance)))) }
    let size = "\(item.width) × \(item.height)"
    all.append(("size", Difference("Size", size, short: size)))
    if let seed = settings.seed { all.append(("seed", Difference("Seed", "\(seed)"))) }
    return all
  }
}

/// A number as Studio writes it in a label: 0.8, 1, 1.25.
nonisolated func plain(_ number: Double) -> String {
  number.formatted(.number.precision(.fractionLength(0...2)).grouping(.never).locale(Locale(identifier: "en_AU")))
}

/// Text such as 850 ms, 12.4 s or 3.5 min.
nonisolated func elapsed(_ milliseconds: Int) -> String {
  let ms = Double(milliseconds)
  if ms < 999.5 { return "\(milliseconds) ms" }
  return ms < 99_950 ? String(format: "%.1f s", ms / 1000) : String(format: "%.1f min", ms / 60_000)
}

/// 1 Variant, 4 Variants.
nonisolated func count(_ number: Int, _ noun: String) -> String { "\(number.formatted()) \(noun)\(number == 1 ? "" : "s")" }
