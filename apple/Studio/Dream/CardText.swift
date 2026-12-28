import Foundation
import StudioKit

nonisolated extension DreamCard {
  /// The items behind a card's results, in order.
  var media: [StoreMedia] { jobs.flatMap(\.media) }

  private var titled: String? { inputs.fields["title"]?.text.flatMap { $0.isEmpty ? nil : $0 } }

  /// What a card shows, in a few words.
  func title(_ item: StoreMedia?) -> String {
    if let character { return character.name }
    if let title = item?.title, !title.isEmpty { return title }
    return media.first { !$0.title.isEmpty }?.title ?? titled ?? PlainPrompt.title(prompt)
  }

  var sourceLabel: String {
    switch source {
    case "animate": "Animates an image"
    case "change": "Changes a liked image"
    case "character": "Someone new"
    case "comparison": "Comparison"
    case "explore": "New ground"
    case "extend": "Continues a clip"
    case "love": "From a Like"
    case "project": "Project"
    case "remaster": "Remasters a liked clip"
    case "revisit": "Revisits a liked image"
    case "series": "Series from a liked image"
    case "steer": "Steered by you"
    case "taste": "Familiar ground"
    default: "Dream"
    }
  }

  /// The card's group in Dream's mix, with a Like's follow-up its own.
  var mix: (title: String, symbol: String) {
    switch source {
    case "animate", "change", "extend", "remaster", "revisit", "series": ("From Your Gallery", "photo.on.rectangle")
    case "character": ("Character", "person")
    case "comparison": ("Comparison", "rectangle.split.2x1")
    case "love": ("From a Like", "hand.thumbsup")
    default: ("New Ideas", "lightbulb")
    }
  }

  /// The setting a comparison varies.
  var axisName: String? {
    switch axis {
    case nil: nil
    case "cfg": "Guidance"
    case "lora": "LoRA"
    case "model": "Model"
    case "strength": "Strength"
    case "wording": "Wording"
    case let axis: axis
    }
  }

  fileprivate func job(of item: StoreMedia?) -> (index: Int, job: DreamCardJob)? {
    guard let item, let index = jobs.firstIndex(where: { $0.media.contains { $0.id == item.id } }) else {
      return jobs.first.map { (0, $0) }
    }
    return (index, jobs[index])
  }

  fileprivate func label(of index: Int) -> String? {
    if let label = jobs[index].label, !label.isEmpty { return label }
    let sides = inputs.fields["sides"]?.list ?? []
    return sides.indices.contains(index) ? sides[index].fields["label"]?.text : nil
  }
}

/// A prompt as a line to read: the descriptive part's first sentence, without the structure models read.
nonisolated enum PlainPrompt {
  static func text(_ prompt: String) -> String {
    var text = prompt
    if let found = prompt.firstMatch(of: /integrated_multimodal_description:\s*([\s\S]*?)(?:\n\s*\n|\n[a-z_]+:|$)/) {
      text = String(found.1)
    }
    text = text.replacing(/(?m)^[a-z]+(?:_[a-z]+)+:\s*/, with: "")
    text = text.replacing(/<d>\s*(?:\[[^\]]*\]\s*)?([^<]*)<\/d>/) { String($0.1) }
    text = text.replacing(/<[^>]+>/, with: "").replacing(/\[[^\]]*\]/, with: "")
    text = text.replacing(/\bAt \d+:\d+(?:\.\d+)?,\s*/, with: "").replacing(/\(S\d+(?:,\s*S\d+)*\)/, with: "")
    text = text.replacing(/\s+/, with: " ").trimmingCharacters(in: .whitespaces)
    return text.firstMatch(of: /^.+?[.!?](?=\s|$)/).map { String($0.0) } ?? text
  }

  /// Up to its first comma, colon or full stop.
  static func title(_ prompt: String) -> String {
    let text = text(prompt)
    let end = text.firstMatch(of: /[,;:]|\.(?=\s|$)/)?.range.lowerBound ?? text.endIndex
    return text[..<end].trimmingCharacters(in: .whitespaces)
  }
}

/// One of a comparison's sides.
struct CardSide: Identifiable {
  let media: StoreMedia
  var id: Int { media.id }
  let label: String
  let detail: String
  let judged: Bool
}

/// A card's words, with its models and LoRAs by the names the Library gives them.
extension Dream {
  func model(of card: DreamCard, _ item: StoreMedia?) -> String {
    let job = card.job(of: item)?.job
    let id = job?.model ?? item?.model ?? ""
    return id.isEmpty ? "" : model(id, job?.modelName ?? item?.modelName)
  }

  private func loras(_ item: StoreMedia?) -> [String] {
    (item?.settings.loras ?? []).map { strengthFirst(lora($0.name, in: item), $0.strength) }
  }

  private func made(_ item: StoreMedia?, _ at: Int = 0) -> [String] {
    let time = item.map(\.createdAt) ?? at
    return [
      item.flatMap { $0.duration > 0 ? Duration.seconds($0.duration).formatted(.time(pattern: .minuteSecond)) : nil },
      time > 0 ? Date(milliseconds: time).formatted(.relativeDay) : nil,
    ].compactMap(\.self)
  }

  /// What sets one result of a card with several apart.
  func side(_ card: DreamCard, _ item: StoreMedia) -> String {
    guard let (index, _) = card.job(of: item) else { return "" }
    let model = model(of: card, item)
    if card.axis == "model" { return model }
    guard let label = card.label(of: index) else { return model }
    func name(_ id: String) -> String { lora(id, in: card.media.first { $0.loraNames[id] != nil }) }
    // A LoRA's sides read "With lora-id", "Without lora-id" or "lora-id + lora-id"; a strength's
    // "lora-id 0.4", whose strength leads so a long name can't cut it off.
    switch card.axis {
    case "strength":
      guard let space = label.lastIndex(of: " ") else { return label }
      return "\(label[label.index(after: space)...]) \(name(String(label[..<space])))"
    case "lora":
      for lead in ["With ", "Without "] where label.hasPrefix(lead) { return lead + name(String(label.dropFirst(lead.count))) }
      return label.components(separatedBy: " + ").map(name).joined(separator: " + ")
    default: return label
    }
  }

  func sides(of card: DreamCard) -> [CardSide] {
    let judged = deck.members[card.id] ?? [:]
    var used: Set<String> = []
    return card.media.enumerated().map { index, item in
      let side = side(card, item)
      let label = side.isEmpty ? "Side \(index + 1)" : side
      let own = used.insert(label).inserted ? label : "\(label) (\(index + 1))"
      return CardSide(media: item, label: own, detail: detail(card, item, beside: label), judged: judged[item.id] != nil)
    }
  }

  /// What matters about a side beyond what its label says.
  private func detail(_ card: DreamCard, _ item: StoreMedia, beside label: String) -> String {
    var parts = card.axis == "model" ? [] : [model(of: card, item)]
    parts += item.settings.loras.filter { !label.contains(lora($0.name, in: item)) }.map { strengthFirst(lora($0.name, in: item), $0.strength) }
    if card.axis == "wording" { parts.append(PlainPrompt.text(item.prompt).split(separator: " ").prefix(8).joined(separator: " ") + "…") }
    return parts.filter { !$0.isEmpty }.joined(separator: " · ")
  }

  func heading(_ entry: DeckEntry) -> String {
    if entry.card.axis != nil, entry.several, let item = entry.media {
      let side = side(entry.card, item)
      if !side.isEmpty { return side }
    }
    return entry.card.title(entry.media)
  }

  func caption(_ entry: DeckEntry) -> String {
    let card = entry.card
    if let character = card.character { return character.appearance }
    guard let item = entry.media else { return model(of: card, nil) }
    if card.axis != nil { return detail(card, item, beside: side(card, item)) }
    var parts = [model(of: card, item)]
    if entry.several {
      let all = card.media
      let side = side(card, item)
      parts = ["\((all.firstIndex { $0.id == item.id } ?? 0) + 1) of \(all.count)", side]
      parts += item.settings.loras.map { lora($0.name, in: item) }.filter { !side.contains($0) }
    } else {
      parts += loras(item)
    }
    return (parts + made(item, card.createdAt)).filter { !$0.isEmpty }.joined(separator: " · ")
  }

  func caption(original item: StoreMedia) -> String {
    ([model(item.model, item.modelName)] + loras(item) + made(item)).filter { !$0.isEmpty }.joined(separator: " · ")
  }
}

nonisolated extension Date {
  /// "3h", for lists.
  var ago: String {
    timeIntervalSinceNow > -60 ? "now" : formatted(.relative(presentation: .numeric, unitsStyle: .narrow))
  }
}

/// "9:41, Today", or a weekday and date further back.
nonisolated struct RelativeDay: FormatStyle {
  func format(_ date: Date) -> String {
    let time = date.formatted(date: .omitted, time: .shortened)
    let calendar = Calendar.current
    if calendar.isDateInToday(date) { return "\(time), Today" }
    if calendar.isDateInYesterday(date) { return "\(time), Yesterday" }
    let day = Date.FormatStyle().weekday(.abbreviated).day().month(.abbreviated)
    return "\(time), \(date.formatted(calendar.isDate(date, equalTo: .now, toGranularity: .year) ? day : day.year()))"
  }
}

nonisolated extension FormatStyle where Self == RelativeDay {
  static var relativeDay: RelativeDay { RelativeDay() }
}

func counted(_ count: Int, _ noun: String) -> String { "\(count.formatted()) \(noun)\(count == 1 ? "" : "s")" }
