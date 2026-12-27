import Foundation

/// How an item came about, in the web's words (`features/viewer/lineage-change.ts`).
extension StoreMedia {
  /// Its model by name, without how it is packed to run; nothing where only an ID is left.
  public var plainModel: String? {
    guard !modelName.isEmpty, modelName != model else { return nil }
    let packing =
      /\s+(?:\([^)]*\d[^)]*\)|(?:\d+STEP\s+)?(?:BF16|FP16|FP8|FP4|I8G?|IQ\d+[A-Z]*|Q\d+[A-Z0-9_]*))$/.ignoresCase()
    return modelName.replacing(packing, with: "")
  }

  /// The part of Studio, or the site, that made it.
  public var originName: String {
    originRef?.hasPrefix("trail:") == true ? "Iterate" : Self.named(origin: origin)
  }

  public static func named(origin: String) -> String { origin == "mcp" ? "MCP" : origin.capitalized }

  /// How an original came about: "Composer · Krea 2".
  public var making: String { [originName, plainModel ?? ""].filter { !$0.isEmpty }.joined(separator: " · ") }

  /// What a version changed from its parent: "Edited: sunset glow · Added Film Grain · References changed".
  public func change(from parent: StoreMedia) -> String {
    // An upscale, a frame and a cut clip carry no settings of their own to compare.
    let copy = ["upscale", "frame", "video-edit"].contains(action ?? "")
    let moved = model != parent.model
    // A clip's prompt describes motion, not a change to the picture's.
    let words = copy || kind != parent.kind ? "" : Self.promptChange(prompt, from: parent.prompt)
    // A long list of scattered words says nothing, so a prompt reworded throughout is only named.
    let listed = words == prompt || words.split(separator: " ").count <= 6 ? words : ""
    let verb = action.map { Self.done[$0] ?? "Remade" } ?? (moved ? "Remade" : words.isEmpty ? nil : "Reworded")
    var more: [String] = []
    if !copy {
      // Another model takes its own LoRAs, so only the same model's are compared.
      if !moved { more = loraChanges(from: parent) }
      if references(besides: parent) != parent.references(besides: parent) { more.append("References changed") }
    }
    let first: String
    if let verb {
      first = verb + (moved ? plainModel.map { " on " + $0 } ?? "" : "") + (listed.isEmpty ? "" : ": " + listed)
    } else {
      let (now, was) = (settings, parent.settings)
      let changed = [
        ("aspect", now.aspect != nil && now.aspect != was.aspect), ("guidance", now.guidance != nil && now.guidance != was.guidance),
        ("steps", now.steps != nil && now.steps != was.steps),
      ].filter(\.1).map(\.0)
      first = !changed.isEmpty ? "Changed " + changed.joined(separator: ", ") : !more.isEmpty ? "" : now.seed != was.seed ? "New seed" : "Remade"
    }
    return ([first] + more).filter { !$0.isEmpty }.joined(separator: " · ")
  }

  private static let done = [
    "animate": "Animated", "edit": "Edited", "extend": "Extended", "fix": "Fixed", "frame": "Frame from the clip", "inpaint": "Painted in",
    "recreate": "Recreated", "upscale": "Upscaled", "vary": "Varied", "video-edit": "Edited",
  ]
  private static let filler: Set<String> = ["a", "an", "and", "as", "at", "by", "for", "in", "of", "on", "the", "to"]

  /// The words a prompt gained, or the whole prompt when most of it is new.
  private static func promptChange(_ now: String, from was: String) -> String {
    if now.isEmpty || now == was { return "" }
    func words(_ text: String) -> [String] { text.lowercased().matches(of: /[\p{L}\p{N}']+/).map { String($0.output) } }
    func fresh(_ list: [String], beside other: [String]) -> [String] {
      var seen = Set(other).union(filler)
      return list.filter { seen.insert($0).inserted }
    }
    let (all, old) = (words(now), words(was))
    let added = fresh(all, beside: old)
    if added.count * 2 > all.count { return now }
    if !added.isEmpty { return added.joined(separator: " ") }
    let removed = fresh(old, beside: all)
    return removed.isEmpty ? "" : "without " + removed.joined(separator: " ")
  }

  private func loraChanges(from parent: StoreMedia) -> [String] {
    func shown(_ name: String, _ item: StoreMedia) -> String { item.loraNames[name].flatMap { $0.isEmpty ? nil : $0 } ?? name }
    let changed = settings.loras.compactMap { lora -> String? in
      guard let old = parent.settings.loras.first(where: { $0.name == lora.name }) else { return "Added " + shown(lora.name, self) }
      return old.strength == lora.strength ? nil : "\(shown(lora.name, self)) \(old.strength.formatted()) → \(lora.strength.formatted())"
    }
    let gone = parent.settings.loras.filter { old in !settings.loras.contains { $0.name == old.name } }
    return changed + gone.map { "Removed " + shown($0.name, parent) }
  }

  /// Its references apart from the parent, which a version is made from.
  private func references(besides parent: StoreMedia) -> [String] {
    settings.references.filter { $0.id != parent.id }.map { "\($0.id):\($0.role):\($0.muted ?? false)" }.sorted()
  }

  /// A family from the original: each item, then what was made from it, oldest first.
  public static func tree(_ family: [StoreMedia]) -> [(item: StoreMedia, note: String)] {
    let known = Dictionary(family.map { ($0.id, $0) }) { $1 }
    let children = Dictionary(grouping: family) { $0.parentId.flatMap { known[$0] == nil ? nil : $0 } ?? 0 }
    var out: [(item: StoreMedia, note: String)] = []
    func walk(_ id: Int) {
      for item in children[id] ?? [] {
        out.append((item, item.parentId.flatMap { known[$0] }.map(item.change) ?? item.making))
        walk(item.id)
      }
    }
    walk(0)
    return out
  }
}
