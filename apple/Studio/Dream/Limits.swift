import Foundation
import StudioKit

/// How a project's limits and changes read.
enum ProjectWords {
  static let noModel = "No Allowed Model Available"
  static let aspects = [("landscape", "Landscape"), ("portrait", "Portrait"), ("square", "Square")]
  static let ranges = [("cfg", "CFG"), ("count", "Count"), ("seconds", "Seconds"), ("steps", "Steps")]
  static func size(_ size: String) -> String { size.replacing("x", with: " × ") }
}

extension Dream {
  func cast(_ cast: DreamCast?) -> [String] {
    (cast?.characters ?? []).compactMap { id in characters.value?.first { $0.id == id }?.name }
      + (cast?.taste == true ? ["Taste Cast"] : [])
  }

  /// The limits a project sets, each in a word or two.
  func limits(_ limits: DreamConstraints) -> [String] {
    var out = limits.recipes.map { "Recipe \($0)" } + limits.models.map { model($0) }
    out += limits.noLoras == true ? ["No LoRAs"] : limits.loras.map { "LoRA \(lora($0))" }
    out += limits.aspects.map { id in ProjectWords.aspects.first { $0.0 == id }?.1 ?? id }
    out += (limits.resolutions?.image ?? []).map(ProjectWords.size) + (limits.resolutions?.video ?? []).map(ProjectWords.size)
    if let transparent = limits.transparent { out.append(transparent ? "Transparent" : "Opaque") }
    for (key, title) in ProjectWords.ranges {
      guard let span = limits.ranges[key] else { continue }
      switch (span.min?.formatted(), span.max?.formatted()) {
      case (let min?, let max?): out.append("\(title) \(min)–\(max)")
      case (let min?, nil): out.append("\(title) ≥ \(min)")
      case (nil, let max?): out.append("\(title) ≤ \(max)")
      case (nil, nil): break
      }
    }
    return out
  }

  // MARK: Animate templates

  /// The Library's Animate templates a project can keep to.
  var templates: [LibraryTemplate] {
    (session.catalogue.templates["animate"] ?? []).filter { $0.modifier != true }
  }

  /// The template a project saved, by its ID or, as older ones were, by its instruction.
  func template(_ saved: String) -> LibraryTemplate? { templates.first { $0.id == saved || $0.instruction == saved } }

  func templateName(_ saved: String) -> String {
    template(saved)?.name ?? (saved.hasPrefix("animate:") ? "Unavailable" : saved)
  }

  // MARK: Changes

  /// What a suggestion changes against its project, or all of a new one's own.
  func changes(from before: DreamProject?, to after: DreamProjectInput) -> [TextChange] {
    func turns(_ enabled: Bool, _ favoured: Bool) -> String { !enabled ? "Disabled" : favoured ? "Higher Priority" : "Enabled" }
    var all = [
      TextChange("Brief", before?.brief.description, after.brief.description),
      TextChange("Avoid", before?.brief.avoid, after.brief.avoid),
      TextChange("Styles", before?.brief.styles, after.brief.styles),
      TextChange("Animate Template", before?.animationTheme.map(templateName), after.animationTheme.map(templateName)),
      TextChange(
        "Preferred LoRAs", before?.brief.loras.map { lora($0) }.joined(separator: ", "),
        after.brief.loras.map { lora($0) }.joined(separator: ", ")),
      TextChange("Cast", cast(before?.cast).joined(separator: ", "), cast(after.cast).joined(separator: ", ")),
    ]
    if let before {
      all.append(TextChange("Status", turns(before.enabled, before.favoured), turns(after.enabled, after.favoured ?? false)))
    }
    all.append(
      TextChange(
        "Generation Limits", before.map { limits($0.constraints).joined(separator: " · ") }, limits(after.constraints).joined(separator: " · ")))
    return all.filter { $0.before != $0.after }
  }
}

struct TextChange: Identifiable {
  let label: String
  let before: String
  let after: String
  var id: String { label }

  init(_ label: String, _ before: String?, _ after: String?) {
    (self.label, self.before, self.after) = (label, before ?? "", after ?? "")
  }

  /// The new words marked and the old struck, by the longest run the two share.
  var marked: AttributedString { Self.marked(before, after) }

  static func marked(_ before: String, _ after: String) -> AttributedString {
    let (old, new) = (words(before), words(after))
    let change = new.difference(from: old)
    var gone: Set<Int> = [], added: Set<Int> = []
    for step in change {
      switch step {
      case .remove(let offset, _, _): gone.insert(offset)
      case .insert(let offset, _, _): added.insert(offset)
      }
    }
    var out = AttributedString()
    func add(_ word: String, removed: Bool = false, inserted: Bool = false) {
      var piece = AttributedString(word)
      if removed {
        piece.foregroundColor = .secondary
        piece.strikethroughStyle = .single
      }
      if inserted { piece.inlinePresentationIntent = .stronglyEmphasized }
      out += piece
    }
    var (i, j) = (0, 0)
    while i < old.count || j < new.count {
      if gone.contains(i) {
        add(old[i], removed: true)
        i += 1
      } else if added.contains(j) {
        add(new[j], inserted: true)
        j += 1
      } else {
        add(new[j])
        i += 1
        j += 1
      }
    }
    return out
  }

  /// Words with the space before each, and marks apart from them.
  private static func words(_ text: String) -> [String] { text.matches(of: /\s*(?:[\w'’\-]+|[^\w\s])/).map { String($0.0) } }
}
