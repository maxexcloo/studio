import Foundation
import StudioKit
import SwiftUI

/// How the grid's tiles look, beyond their pictures.
struct TileLook {
  let notes: [Int: TileNote]
  let badges: Bool
  /// Shows each picture whole rather than filling its square.
  let whole: Bool
  /// How round the pictures' corners are.
  var corner = 0.0
  /// Marks what hasn't been opened.
  var unviewed = false
  /// Offers Like and Dislike under the pointer.
  var thumbs = false
}

/// All a tile shows, so that one item's change fills no other tile again.
struct TileShown: Equatable {
  let item: StoreMedia
  let pixels, foot, corner: Double
  let note: TileNote?
  let badges, whole, unviewed, thumbs, large, selecting: Bool
  var type = DynamicTypeSize.large

  init(_ item: StoreMedia, pixels: Double, look: TileLook, large: Bool, foot: Double, selecting: Bool = false) {
    (self.item, self.pixels, self.foot, corner, note) = (item, pixels, foot, look.corner, look.notes[item.id])
    (badges, whole, unviewed, thumbs) = (look.badges, look.whole, look.unviewed, look.thumbs)
    (self.large, self.selecting) = (large, selecting)
  }
}

/// What a tile says over its picture: its title, the settings that set it apart from its run, and the day it begins.
nonisolated struct TileNote: Equatable, Sendable {
  var title: String?
  var differs: String?
  var day: String?

  /// What it writes along its foot.
  var foot: String? { title.map { title in differs.map { "\(title) · \($0)" } ?? title } ?? differs }

  @concurrent static func all(_ groups: [[StoreMedia]], captions: Bool, differences: Bool, days: Bool) async -> [Int: TileNote] {
    var notes: [Int: TileNote] = [:]
    for group in groups {
      if captions { for item in group where !item.title.isEmpty { notes[item.id, default: TileNote()].title = item.title } }
      if differences { for (id, text) in Self.differences(group) { notes[id, default: TileNote()].differs = text } }
      if days, let first = group.first { notes[first.id, default: TileNote()].day = first.made.formatted(.dateTime.weekday().day().month()) }
    }
    return notes
  }

  /// How far back a tile looks for a related one; runs over a few prompts interleave by date.
  private static let reach = 4
  /// How many characters it writes before it leaves the rest out.
  private static let room = 22

  private struct Facts {
    let id: Int
    let kind, prompt: String
    let parent: Int?
    let settings: [(key: String, text: String)]

    init(_ item: StoreMedia) {
      (id, kind, parent) = (item.id, item.kind, item.parentId)
      let typed = item.sourceMetadata?["typedPrompt"].text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      prompt = (typed.isEmpty ? item.prompt : typed).split(separator: ",").map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        .filter { !$0.isEmpty }.joined(separator: ", ")
      var settings = [("model", item.modelName)]
      if item.settings.loras.isEmpty { settings.append(("lora", "No LoRA")) }
      for lora in item.settings.loras {
        let name = item.loraNames[lora.name] ?? lora.name.replacing(/\.safetensors$/, with: "")
        settings.append(("lora:\(lora.name)", "\(name) \(lora.strength.formatted(.number.precision(.fractionLength(0...2))))"))
      }
      if let steps = item.settings.steps, steps > 0, !item.modelName.contains(/\d+ [Ss]teps/) { settings.append(("steps", "\(steps) Steps")) }
      if let guidance = item.settings.guidance, guidance > 0 { settings.append(("cfg", "CFG \(guidance.formatted())")) }
      settings.append(("size", "\(item.width) × \(item.height)"))
      self.settings = settings
    }

    func text(_ key: String) -> String? { settings.first { $0.key == key }?.text }

    func related(to other: Self) -> Bool {
      kind == other.kind && ((!prompt.isEmpty && prompt == other.prompt) || (parent != nil && parent == other.parent))
    }
  }

  /// By item, the settings the fewest others in its run share, as many as fit.
  private static func differences(_ items: [StoreMedia]) -> [Int: String] {
    var runs: [(items: [Facts], last: Int)] = []
    for (index, item) in items.enumerated() {
      let facts = Facts(item)
      if let run = runs.lastIndex(where: { index - $0.last <= reach && $0.items.last!.related(to: facts) }) {
        runs[run].items.append(facts)
        runs[run].last = index
      } else {
        runs.append(([facts], index))
      }
    }
    var notes: [Int: String] = [:]
    for (run, _) in runs where run.count > 1 {
      let keys = Set(run.flatMap { $0.settings.map(\.key) })
      let varied = keys.filter { key in Set(run.map { $0.text(key) }).count > 1 }
      for facts in run {
        let own = facts.settings.filter { varied.contains($0.key) }
        let shared = own.map { part in run.count { $0.text(part.key) == part.text } }
        var kept: [Int] = []
        for place in own.indices.sorted(by: { shared[$0] < shared[$1] }) {
          let next = (kept + [place]).sorted()
          if kept.isEmpty || next.map({ own[$0].text }).joined(separator: " · ").count <= room { kept = next }
        }
        if !kept.isEmpty { notes[facts.id] = kept.map { own[$0].text }.joined(separator: " · ") }
      }
    }
    return notes
  }
}
