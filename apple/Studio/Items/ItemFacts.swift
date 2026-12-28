import Foundation
import StudioKit

/// What is known of an item, as Details lists it and Copy Details writes it out.
struct ItemFacts {
  typealias Fact = (name: String, value: String)

  let item: StoreMedia

  var settings: [Fact] {
    let s = item.settings
    let facts: [(String, String?)] = [
      ("Length", item.kind == "audio" ? s.seconds.map { "\($0.formatted()) s" } : nil),
      ("Instructions", s.instructions), ("Voice", s.voice), ("Guidance", s.guidance?.formatted()),
      ("Count", s.count.flatMap { $0 > 1 ? $0.formatted() : nil }), ("Steps", s.steps?.formatted()),
      ("Quality", s.quality?.capitalized), ("Resolution", s.resolution), ("Sampler", s.sampler),
      ("Scheduler", s.scheduler), ("Seed", s.seed.map { String($0) }),
    ]
    return known(facts)
  }

  var file: [Fact] {
    let shown = item.shown
    return known([
      ("Dimensions", item.kind == "audio" ? nil : "\(shown.width) × \(shown.height)"),
      ("Original Size", shown.id == item.id ? nil : "\(item.width) × \(item.height)"),
      ("Length", item.kind == "image" || item.duration == 0 ? nil : Duration.seconds(item.duration).formatted(.time(pattern: .minuteSecond))),
      ("Frame Rate", item.frameRate.map { "\($0.formatted(.number.precision(.fractionLength(0...2)))) fps" }),
      ("Frames", item.kind == "video" ? item.frameRate.map { Int((item.duration * $0).rounded()).formatted() } : nil),
      ("File Name", item.fileName),
      ("File Size", item.fileSize.map { Int64($0).formatted(.byteCount(style: .file)) }),
      ("Type", item.mime.split(separator: "/").last?.uppercased()),
      ("Made", item.made.formatted(date: .abbreviated, time: .shortened)),
    ])
  }

  var timing: [Fact] {
    guard let timing = item.timing else { return [] }
    func took(_ from: Int?, _ to: Int?) -> String? {
      guard let from, let to, to > from else { return nil }
      return Duration.milliseconds(to - from).formatted(.units(allowed: [.hours, .minutes, .seconds, .milliseconds], width: .narrow, maximumUnitCount: 2))
    }
    return known([
      ("Waited", took(timing.queuedAt, timing.startedAt)), ("Active", took(timing.startedAt, timing.finishedAt)),
      ("Total", took(timing.queuedAt, timing.finishedAt)),
    ])
  }

  private func known(_ facts: [(String, String?)]) -> [Fact] {
    facts.compactMap { name, value in value.flatMap { $0.isEmpty ? nil : (name, $0) } }
  }

  /// Everything a line each. How long it took and how it is packed are for administrators.
  func text(administrator: Bool) -> String {
    let s = item.settings
    let words = known([
      ("Title", item.title), ("Prompt", item.prompt), ("Negative", s.negative), ("Caption", item.caption),
      ("Tags", item.tags.sorted { $0.localizedStandardCompare($1) == .orderedAscending }.joined(separator: ", ")), ("Notes", item.notes),
      ("Model", administrator ? item.modelName : item.plainModel ?? item.model),
      ("LoRAs", s.loras.map { strengthFirst(item.loraNames[$0.name] ?? $0.name, $0.strength) }.joined(separator: ", ")),
    ])
    return (words + settings + file + (administrator ? timing : [])).map { "\($0.name): \($0.value)" }.joined(separator: "\n")
  }
}

/// A LoRA with its strength first, which a long name then never cuts off: "0.8 Detail".
nonisolated func strengthFirst(_ name: String, _ strength: Double) -> String {
  "\(strength.formatted(.number.precision(.fractionLength(0...2)))) \(name)"
}
