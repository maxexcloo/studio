import Foundation
import StudioKit

/// A character's reference pictures; each `stage` is made from those of the stages before it.
nonisolated enum CharacterRole: String, CaseIterable, Identifiable {
  case face, body, turnaround, angle, expressions, scene

  var id: Self { self }

  var title: String {
    switch self {
    case .face: "Face"
    case .body: "Full Body"
    case .turnaround: "Turnaround"
    case .angle: "Three-Quarter"
    case .expressions: "Expressions"
    case .scene: "Scene"
    }
  }

  var stage: Int {
    switch self {
    case .face: 0
    case .body, .turnaround: 1
    case .angle, .expressions, .scene: 2
    }
  }

  /// A sheet of several views, which shows whole rather than filling its tile.
  var sheet: Bool { self == .turnaround || self == .expressions }
}

nonisolated extension StoreCharacter {
  func picture(_ role: CharacterRole) -> Int? {
    switch role {
    case .face: face
    case .body: body
    case .turnaround: turnaround
    case .angle: angle
    case .expressions: expressions
    case .scene: scene
    }
  }
}

/// A character being made or edited.
nonisolated struct Making: Equatable {
  enum Step: String, CaseIterable, Identifiable {
    case start, details, pictures

    var id: Self { self }
    var title: String { rawValue.capitalized }
  }

  /// The saved character it changes; none for a new one.
  var id: Int?
  var step = Step.start
  /// What the person said to start from.
  var words = ""
  /// The picture it started from.
  var source: Int?
  var name = ""
  /// Text for the models that make pictures, so American English.
  var appearance = ""
  /// The model picked for its pictures; empty is automatic.
  var model = ""
  var pictures: [CharacterRole: Int] = [:]
  /// What each picture replaced, for its Undo.
  var before: [CharacterRole: Int] = [:]
  /// The job making each picture, 0 while it is being asked for.
  var jobs: [CharacterRole: Int] = [:]
  /// The pictures waiting for those they are made from.
  var queue: [CharacterRole] = []
  /// Gathers the pictures made for it into one set.
  let run = "character:\(Int(Date.now.timeIntervalSince1970 * 1000))"

  init() {}

  init(_ character: StoreCharacter) {
    id = character.id
    step = .details
    name = character.name
    appearance = character.appearance
    pictures = character.pictures
  }

  var complete: Bool { !name.trimmed.isEmpty && !appearance.trimmed.isEmpty }

  /// Whether there is anything to write an appearance from.
  var given: Bool { source != nil || !words.trimmed.isEmpty }

  /// Puts a picture in its place, keeping what it replaced; nothing empties it.
  mutating func place(_ role: CharacterRole, _ picture: Int?) {
    before[role] = pictures[role]
    pictures[role] = picture
    jobs[role] = nil
    queue.removeAll { $0 == role }
  }

  /// The picture it starts from is their face until another takes its place.
  mutating func start(from picture: Int?) {
    if pictures[.face] == nil || pictures[.face] == source { pictures[.face] = picture }
    source = picture
  }

  /// Empties the places of a picture deleted for good, leaving no Undo to it.
  mutating func forget(_ picture: Int) {
    if source == picture { source = nil }
    pictures = pictures.filter { $0.value != picture }
    before = before.filter { $0.value != picture }
  }

  /// Notes the job making a picture, or that it ended without one, which drops what waited.
  mutating func track(_ role: CharacterRole, _ job: Int?) {
    jobs[role] = job
    if job == nil { queue = [] } else { queue.removeAll { $0 == role } }
  }

  /// The pictures of them a card is made from: their face, their body, then the one they started from,
  /// which leads for the face. More than two only blur who they are.
  func sources(for role: CharacterRole) -> [Int] {
    let known = (role == .face ? [source, pictures[.face], pictures[.body]] : [pictures[.face], pictures[.body], source])
      .compactMap(\.self)
    let others = known.filter { $0 == source || $0 != pictures[role] }
    var used: [Int] = []
    for picture in others.isEmpty ? known : others where !used.contains(picture) { used.append(picture) }
    return Array(used.prefix(2))
  }

  /// The waiting pictures whose turn it is: the earliest stage's, once no stage before it is under way.
  func nextUp(running: (CharacterRole) -> Bool) -> [CharacterRole] {
    let waiting = CharacterRole.allCases.filter(queue.contains)
    guard let stage = waiting.map(\.stage).min() else { return [] }
    // A failed job without a picture still holds its place, as it may run again.
    let held = CharacterRole.allCases.contains {
      $0.stage < stage && (running($0) || (jobs[$0] != nil && pictures[$0] == nil))
    }
    return held ? [] : waiting.filter { $0.stage == stage }
  }
}

nonisolated extension StoreCharacter: @retroactive Hashable, @retroactive Identifiable {
  public func hash(into hasher: inout Hasher) { hasher.combine(id) }

  var pictures: [CharacterRole: Int] {
    let all = [
      (CharacterRole.face, face), (.body, body), (.turnaround, turnaround), (.angle, angle), (.expressions, expressions),
      (.scene, scene),
    ]
    return Dictionary(uniqueKeysWithValues: all.compactMap { role, id in id.flatMap { $0 > 0 ? (role, $0) : nil } })
  }

  /// The picture that stands for them.
  var portrait: Int? {
    let pictures = pictures
    return CharacterRole.allCases.lazy.compactMap { pictures[$0] }.first
  }

  /// Their appearance as Taste's cast keeps it: one line, cut at the end of a word.
  var sketch: String {
    let line = appearance.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    guard line.count > 200 else { return line }
    return String(line.prefix(201)).replacing(/[\s,;:-]+\S*$/, with: "")
  }
}

nonisolated extension String {
  var trimmed: String { trimmingCharacters(in: .whitespacesAndNewlines) }
}
