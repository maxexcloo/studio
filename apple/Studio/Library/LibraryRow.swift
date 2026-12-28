import Foundation
import StudioKit

/// The Library's lists.
enum LibraryList: Hashable {
  case models, loras, stacks

  var title: String {
    switch self {
    case .models: "Models"
    case .loras: "LoRAs"
    case .stacks: "Stacks"
    }
  }

  var symbol: String {
    switch self {
    case .models: "cube"
    case .loras: "wand.and.sparkles"
    case .stacks: "square.3.layers.3d"
    }
  }
}

/// A model or LoRA as the Library shows it, with everything its row, filters and page say worked out once.
nonisolated struct LibraryRow: Identifiable, Hashable, Sendable {
  enum Group: String, Sendable { case models, loras }

  let id: String
  let group: Group
  let name: String
  var about = ""
  /// Image, Video, Audio, Text and so on.
  var type = "Other"
  var family = "Other"
  var cover: Int?
  var uncensored = false
  /// Administrators see what nobody has reviewed yet.
  var review = ""
  var status = ""
  /// Something about it needs attention, such as a failed model.
  var alert: String?
  var savedAt = 0
  var version = 0
  /// What makes it, for Use in Composer and Show in Gallery.
  var kind: String?
  var cloud = false
  var pinned = false
  var guide: (name: String, text: String)?
  var source: URL?
  var facts: [Fact] = []
  var usage: [Fact] = []

  // A LoRA's own.
  var installed = true
  var update: String?
  var role = ""
  var triggers: [String] = []
  var strength = 0.8
  var range: [Double]?
  var tags: [String] = []

  /// Everything a search reads.
  var words = ""

  /// What its row says under its name, then what to know about it.
  private(set) var line = ""
  private(set) var marks = ""

  /// Works out what its row says, once the rest is known.
  mutating func describe() {
    line = !about.isEmpty ? about : triggers.isEmpty ? "" : "Trigger: \(triggers.joined(separator: ", "))"
    marks = [
      alert, pinned ? "Pinned" : nil, installed ? nil : "Available", update.map { "Update: \($0)" },
      uncensored ? "Uncensored" : nil, review == "Reviewed" || review.isEmpty ? nil : review,
    ].compactMap(\.self).joined(separator: " · ")
  }

  struct Fact: Hashable, Sendable {
    let name: String
    let value: String

    /// Nothing where there is nothing to say.
    init?(_ name: String, _ value: String?) {
      guard let value, !value.isEmpty else { return nil }
      (self.name, self.value) = (name, value)
    }
  }

  static func == (a: Self, b: Self) -> Bool {
    a.id == b.id && a.name == b.name && a.about == b.about && a.status == b.status && a.alert == b.alert
      && a.savedAt == b.savedAt && a.cover == b.cover && a.usage == b.usage && a.family == b.family && a.type == b.type
      && a.review == b.review && a.update == b.update && a.facts == b.facts && a.guide?.text == b.guide?.text
      && a.uncensored == b.uncensored && a.pinned == b.pinned && a.installed == b.installed && a.kind == b.kind
      && a.triggers == b.triggers && a.strength == b.strength && a.range == b.range && a.source == b.source
  }

  func hash(into hasher: inout Hasher) { hasher.combine(id) }

  /// What a strength test runs at: the usual steps, or five across the LoRA's own range.
  var sweep: [Double] {
    guard let range, range.count == 2, range[1] > range[0] else { return [0.4, 0.6, 0.8, 1] }
    let steps = (0...4).map { ((range[0] + (range[1] - range[0]) * Double($0) / 4) * 10).rounded() / 10 }
    return steps.reduce(into: []) { if !$0.contains($1) { $0.append($1) } }
  }
}

/// How a list of rows is searched, filtered and sorted.
nonisolated struct LibraryFilter: Hashable, Sendable {
  enum Sort: String, CaseIterable, Identifiable, Sendable {
    case name, nameDown, updated, updatedUp

    var id: Self { self }

    var title: String {
      switch self {
      case .name: "Name A–Z"
      case .nameDown: "Name Z–A"
      case .updated: "Recently Updated"
      case .updatedUp: "Least Recently Updated"
      }
    }
  }

  enum Facet: String, CaseIterable, Identifiable, Sendable {
    case content = "Content"
    case family = "Family"
    case guide = "Guide"
    case rating = "Rating"
    case role = "Role"
    case reviewed = "Reviewed"
    case status = "Status"

    var id: Self { self }
  }

  var search = ""
  var type = ""
  var chosen: [Facet: String] = [:]
  var sort = Sort.name

  var narrowed: Bool { !search.trimmed.isEmpty || !type.isEmpty || !chosen.isEmpty }
}

/// A list as it shows, with what it can be narrowed to.
nonisolated struct LibraryArranged: Sendable {
  var groups: [LibraryGroup] = []
  var types: [String] = []
  var choices: [(LibraryFilter.Facet, [String])] = []
  /// Which arrangement it is, so a table knows a new one without comparing rows.
  var revision = 0
}

/// Rows of one type and family.
nonisolated struct LibraryGroup: Identifiable, Sendable {
  let id: String
  let type: String
  let family: String
  var title = ""
  var rows: [LibraryRow]

  private static let first = ["Image", "Video", "Audio", "Text"]

  static func rank(_ type: String) -> Int { type == "Other" ? 5 : first.firstIndex(of: type) ?? 4 }

  /// A type as it names a list of its models or LoRAs.
  static func title(_ type: String) -> String { type == "Image" || type == "Video" ? "\(type)s" : type }

  static func types(_ rows: [LibraryRow]) -> [String] {
    Set(rows.map(\.type)).sorted { (rank($0), $0) < (rank($1), $1) }
  }

  /// What each facet can narrow the rows to, where it has a choice.
  static func choices(_ rows: [LibraryRow], ratings: [String: Bool]) -> [(LibraryFilter.Facet, [String])] {
    LibraryFilter.Facet.allCases.compactMap { facet in
      let values = Set(rows.flatMap { value(facet, $0, ratings) }).subtracting([""])
      return values.count > 1 ? (facet, values.sorted { $0.localizedStandardCompare($1) == .orderedAscending }) : nil
    }
  }

  static func value(_ facet: LibraryFilter.Facet, _ row: LibraryRow, _ ratings: [String: Bool]) -> [String] {
    switch facet {
    case .content: [row.uncensored ? "Uncensored" : "Censored"]
    case .family: [row.family]
    case .guide: row.group == .models ? [row.guide?.name ?? "No Guide"] : []
    case .rating:
      row.group == .loras && !ratings.isEmpty ? [ratings[row.id].map { $0 ? "Liked" : "Disliked" } ?? "Unrated"] : []
    case .role: row.group == .loras ? [row.role.capitalized] : []
    case .reviewed: [row.review]
    case .status:
      row.update == nil ? [row.status] : [row.status, "Outdated"]
    }
  }

  @concurrent static func arrange(_ rows: [LibraryRow], by filter: LibraryFilter, ratings: [String: Bool]) async -> LibraryArranged {
    LibraryArranged(
      groups: groups(rows, by: filter, ratings: ratings), types: types(rows), choices: choices(rows, ratings: ratings))
  }

  private static func groups(_ rows: [LibraryRow], by filter: LibraryFilter, ratings: [String: Bool]) -> [LibraryGroup] {
    let words = filter.search.split(whereSeparator: \.isWhitespace)
    let shown = rows.filter { row in
      (filter.type.isEmpty || row.type == filter.type)
        && words.allSatisfy { row.words.localizedStandardContains($0) }
        && filter.chosen.allSatisfy { value($0.key, row, ratings).contains($0.value) }
    }
    func name(_ a: LibraryRow, _ b: LibraryRow) -> Bool { a.name.localizedStandardCompare(b.name) == .orderedAscending }
    let sorted =
      switch filter.sort {
      case .name: shown.sorted(by: name)
      case .nameDown: shown.sorted { name($1, $0) }
      case .updated: shown.sorted { $0.savedAt == $1.savedAt ? name($0, $1) : $0.savedAt > $1.savedAt }
      case .updatedUp: shown.sorted { $0.savedAt == $1.savedAt ? name($0, $1) : $0.savedAt < $1.savedAt }
      }
    var groups: [String: LibraryGroup] = [:]
    for row in sorted {
      let id = "\(row.type)/\(row.family)"
      groups[id, default: LibraryGroup(id: id, type: row.type, family: row.family, rows: [])].rows.append(row)
    }
    let families = Dictionary(grouping: groups.values, by: \.type).mapValues(\.count)
    return groups.values.map { group in
      var group = group
      let named = group.family != "Other" || families[group.type, default: 0] > 1
      group.title = named ? "\(title(group.type)) · \(group.family)" : title(group.type)
      return group
    }
    .sorted { a, b in
      if a.type != b.type { return (rank(a.type), a.type) < (rank(b.type), b.type) }
      if (a.family == "Other") != (b.family == "Other") { return b.family == "Other" }
      return a.family.localizedStandardCompare(b.family) == .orderedAscending
    }
  }
}
