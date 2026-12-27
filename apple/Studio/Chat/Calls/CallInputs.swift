import Foundation
import StudioKit

/// What a call made with, as its card shows it and Edit & Run changes it.
nonisolated struct CallInputs: Equatable, Sendable {
  struct LoRA: Equatable, Sendable, Identifiable {
    let name: String
    let strength: Double?
    var id: String { name }
  }

  var video = false
  var prompts: [String] = []
  var model = ""
  /// The saved recipe it runs, whose model it takes.
  var recipe = ""
  /// Zero where the tool takes no count or the call gave none.
  var count = 0
  var aspect = ""
  var loras: [LoRA] = []
  /// The references a generation follows, or the items an edit, animation or rerun starts from.
  var items: [Int] = []

  /// Where a tool keeps its inputs.
  struct Fields {
    var prompt: String?
    var model: String?
    /// The most its count may be, zero for a tool without one.
    var count = 0
    var items: String
    var verbs: (doing: String, done: String)

    /// Whether its items are a single one it can't go without, as an edit's image.
    var single: Bool { items == "id" }
  }

  /// A tool's fields; nothing for one without any to show.
  static func fields(_ tool: String) -> Fields? {
    switch tool {
    case "animate": Fields(prompt: "instruction", model: "generation_model", items: "ids", verbs: ("Animating", "Animated"))
    case "edit": Fields(prompt: "change", model: "generation_model", count: 100, items: "id", verbs: ("Editing", "Edited"))
    case "generate": Fields(prompt: "prompts", model: "models", count: 500, items: "references", verbs: ("Generating", "Generated"))
    case "more_like_this": Fields(count: 4, items: "id", verbs: ("Making", "Made"))
    case "reuse": Fields(prompt: "prompt", model: "model", count: 100, items: "ids", verbs: ("Remaking", "Remade"))
    default: nil
    }
  }

  init() {}

  init?(_ tool: String, _ arguments: JSONValue) {
    guard let fields = Self.fields(tool) else { return nil }
    if tool == "generate" {
      prompts = [arguments["prompt"].string] + arguments["prompts"].list.map(\.string)
      model = arguments["models"].strings.first ?? (arguments["model"].string.isEmpty ? arguments["model"].strings.first ?? "" : arguments["model"].string)
    } else {
      prompts = [Self.promptKey(tool, arguments).map { arguments[$0].string } ?? ""]
      model = fields.model.map { arguments[$0].string } ?? ""
    }
    prompts.removeAll(where: \.isEmpty)
    video = tool == "animate" || arguments["kind"].string == "video"
    recipe = arguments["recipe"].string
    count = fields.count > 0 ? arguments["count"].int ?? 0 : 0
    aspect = arguments["aspect"].string
    loras = arguments["loras"].records.compactMap { $0["name"].string.isEmpty ? nil : LoRA(name: $0["name"].string, strength: $0["strength"].number) }
    items = arguments[fields.items].int.map { [$0] } ?? arguments[fields.items].list.compactMap(\.int)
  }

  /// An animation with a finished prompt keeps it under prompt, else under instruction.
  private static func promptKey(_ tool: String, _ arguments: JSONValue) -> String? {
    tool == "animate" && !arguments["prompt"].string.isEmpty ? "prompt" : fields(tool)?.prompt
  }

  /// A call's arguments with the inputs that changed from `before` written in.
  func written(into arguments: JSONValue, of tool: String, from before: CallInputs) -> JSONValue {
    guard let fields = Self.fields(tool) else { return arguments }
    var next: [String: JSONValue] = if case .object(let old) = arguments { old } else { [:] }
    let generates = tool == "generate"
    if prompts != before.prompts {
      if generates {
        next["prompt"] = nil
        next["prompts"] = .array(prompts.map(JSONValue.string))
      } else if let key = Self.promptKey(tool, arguments) {
        next[key] = prompts.first.flatMap { $0.isEmpty ? nil : .string($0) }
        // A change in the person's words replaces an edit's template.
        if tool == "edit", next[key] != nil { next["template"] = nil }
      }
    }
    if model != before.model, let key = fields.model {
      if generates { next["model"] = nil }
      // A model picked takes the recipe's place, and none leaves the tool to pick its own.
      next["recipe"] = nil
      next["recipe_closest"] = nil
      next[key] = model.isEmpty ? nil : generates ? .array([.string(model)]) : .string(model)
    }
    if count != before.count { next["count"] = .number(Double(count)) }
    if aspect != before.aspect {
      next["size"] = nil
      next["aspect"] = aspect.isEmpty ? nil : .string(aspect)
    }
    if loras != before.loras {
      next["loras"] = .array(
        loras.map { lora in
          var fields: [String: JSONValue] = ["name": .string(lora.name)]
          if let strength = lora.strength { fields["strength"] = .number(strength) }
          return .object(fields)
        })
    }
    if items != before.items {
      let ids = items.map { JSONValue.number(Double($0)) }
      next[fields.items] = fields.single ? ids.first : .array(ids)
    }
    return .object(next)
  }
}
