import StudioKit
import SwiftUI

enum TasteWords {
  static let kinds = [
    "families": "Family", "loras": "LoRA", "models": "Model", "resolutions": "Resolution", "roles": "Role", "shapes": "Shape",
    "tags": "Tag", "traits": "Trait", "words": "Word",
  ]
  static let shapes = [("landscape", "Landscape"), ("portrait", "Portrait"), ("square", "Square")]
  static let roles = ["Character", "Concept", "Edit", "Enhancer", "Pose", "Speed", "Style"].map { ($0.lowercased(), $0) }
  /// Pairs of opposites, only one of which a side can hold.
  static let traits = [
    ("censored", "Censored", "uncensored"), ("uncensored", "Uncensored", "censored"), ("cloud", "Cloud", "local"),
    ("local", "Local", "cloud"), ("fast", "Fast", "slow"), ("slow", "Slow", "fast"), ("loras", "With LoRAs", "no-loras"),
    ("no-loras", "Without LoRAs", "loras"),
  ]
}

/// One of Taste's lists. Always and Never are rules kept among the likes and dislikes.
enum TasteList: String, Identifiable {
  case likes, dislikes, always, never

  var id: Self { self }
  var title: String { rawValue.capitalized }
  var path: WritableKeyPath<TastePreferences, TasteSide> { self == .likes || self == .always ? \.likes : \.dislikes }

  func holds(_ ref: TasteRef) -> Bool {
    let rule = ref.always == true || ref.never == true
    return self == .always || self == .never ? rule : !rule
  }

  /// A reference as this list keeps it.
  func own(_ ref: TasteRef) -> TasteRef {
    var ref = ref
    ref.always = self == .always ? true : nil
    ref.never = self == .never ? true : nil
    return ref
  }
}

extension TasteRef {
  init(kind: String, id: String, never: Bool? = nil) { self = remade(TasteRefInput(id: id, kind: kind, never: never)) }

  /// Studio keeps one reference of a kind and name, whatever its case.
  func names(_ other: TasteRef) -> Bool { kind == other.kind && id.lowercased() == other.id.lowercased() }
}

extension Dream {
  /// A reference's name as it reads elsewhere.
  func name(_ kind: String, _ id: String) -> String {
    switch kind {
    case "families": family(id)
    case "loras": lora(id)
    case "models": model(id)
    case "resolutions": taste.value?.resolutions.first { $0.id == id }?.name ?? id
    case "roles": TasteWords.roles.first { $0.0 == id }?.1 ?? id
    case "shapes": TasteWords.shapes.first { $0.0 == id }?.1 ?? id
    case "traits": TasteWords.traits.first { $0.0 == id }?.1 ?? id
    default: id
    }
  }

  /// Adds a reference, in the place of its opposite and of itself in the list's other half.
  func add(_ ref: TasteRef, to list: TasteList) {
    let opposite = ref.kind == "traits" ? TasteWords.traits.first { $0.0 == ref.id }?.2 : nil
    save { preferences in
      preferences[keyPath: list.path].refs.removeAll { $0.names(ref) || ($0.kind == "traits" && $0.id == opposite) }
      preferences[keyPath: list.path].refs.append(list.own(ref))
    }
  }

  func remove(_ ref: TasteRef, from list: TasteList) {
    save { $0[keyPath: list.path].refs.removeAll { $0.names(ref) && list.holds($0) } }
  }

  func references(_ list: TasteList) -> [TasteRef] {
    (taste.value?.preferences[keyPath: list.path].refs ?? []).filter(list.holds)
      .sorted { ($0.kind, name($0.kind, $0.id)) < ($1.kind, name($1.kind, $1.id)) }
  }
}

/// Likes or Dislikes: words saved as they are typed, over the things added to them.
struct TasteSideSection: View {
  @Environment(Session.self) private var session
  let list: TasteList
  let side: TasteSide
  let dream: Dream
  let add: () -> Void

  @State private var text: String
  @FocusState private var typing: Bool

  init(list: TasteList, side: TasteSide, dream: Dream, add: @escaping () -> Void) {
    (self.list, self.side, self.dream, self.add) = (list, side, dream, add)
    _text = State(initialValue: side.text)
  }

  var body: some View {
    Section {
      TextField(
        list.title, text: $text,
        prompt: Text(list == .likes ? "Soft natural light, coastlines, film photography…" : "Oversaturated colour, text in images…"),
        axis: .vertical
      )
      .labelsHidden()
      .accessibilityLabel(list.title)
      .lineLimit(2...10)
      .focused($typing)
      .task(id: text) {
        guard text != side.text, (try? await Task.sleep(for: .milliseconds(500))) != nil else { return }
        save()
      }
      .onChange(of: side.text) { _, saved in if !typing { text = saved } }
      .onDisappear { if text != side.text { save() } }
      TasteTags(list: list, dream: dream)
    } header: {
      HStack {
        Text(list.title)
        Spacer()
        Button("Add", action: add).buttonStyle(.borderless).font(.subheadline).accessibilityLabel("Add to \(list.title)")
      }
    }
  }

  private func save() {
    let text = text
    dream.save { $0[keyPath: list.path].text = text }
  }
}

private struct TasteTags: View {
  let list: TasteList
  let dream: Dream

  var body: some View {
    let refs = dream.references(list)
    if !refs.isEmpty {
      Flow {
        ForEach(refs, id: \.key) { ref in
          TasteTag(text: dream.name(ref.kind, ref.id), kind: TasteWords.kinds[ref.kind] ?? "") { withAnimation { dream.remove(ref, from: list) } }
        }
      }
    }
  }
}

extension TasteRef { fileprivate var key: String { "\(kind) \(id)" } }

/// Always and Never: rules for every prompt Studio writes, whether or not Taste is used there.
struct PromptRules: View {
  @Environment(Session.self) private var session
  @State private var adding: TasteList?
  @State private var ask: TextAsk?

  var body: some View {
    let dream = session.dream
    RemoteView(remote: dream.taste) { _ in
      Form {
        section(.always, "What everything Studio writes always includes.") {
          ask = TextAsk(title: "Add Word to Always", label: "Word or Phrase", action: "Add") {
            dream.add(TasteRef(kind: "words", id: $0), to: .always)
          }
        }
        section(.never, "What it never uses.") { adding = .never }
      }
      .formStyle(.grouped)
    }
    .navigationTitle("Prompt Rules")
    #if os(iOS)
      .navigationBarTitleDisplayMode(.inline)
    #endif
    .follows(dream.familyNames)
    .sheet(item: $adding) { TasteReferencePicker(list: $0, dream: dream).environment(session) }
    .asks($ask)
  }

  private func section(_ list: TasteList, _ hint: String, add: @escaping () -> Void) -> some View {
    Section {
      TasteTags(list: list, dream: session.dream)
      Button(list == .always ? "Add Word…" : "Add…", systemImage: "plus", action: add)
    } header: {
      Text(list.title)
    } footer: {
      Text(hint)
    }
  }
}

/// What a list can hold, a kind at a time, where a press adds one or takes it off.
struct TasteReferencePicker: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  let list: TasteList
  let dream: Dream
  @State private var ask: TextAsk?

  private static let kinds = ["families", "loras", "models", "resolutions", "roles", "shapes", "traits"]

  var body: some View {
    NavigationStack {
      Form {
        ForEach(Self.kinds, id: \.self) { kind in
          let name = TasteWords.kinds[kind] ?? kind
          NavigationLink {
            ChoiceList(title: name, choices: choices(kind), chosen: chosen(kind))
          } label: {
            LabeledContent(name) {
              let count = chosen(kind).wrappedValue.count
              if count > 0 { Text(count, format: .number) }
            }
          }
        }
        Button("Add Word…", systemImage: "plus") {
          ask = TextAsk(title: "Add Word to \(list.title)", label: "Word or Phrase", action: "Add") {
            dream.add(TasteRef(kind: "words", id: $0), to: list)
          }
        }
      }
      .formStyle(.grouped)
      .drawerGround()
      .navigationTitle("Add to \(list.title)")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
      .asks($ask)
    }
    .drawer()
    #if os(macOS)
      .frame(width: 420, height: 520)
    #endif
  }

  private func chosen(_ kind: String) -> Binding<[String]> {
    Binding { dream.references(list).filter { $0.kind == kind }.map(\.id) } set: { next in
      let now = dream.references(list).filter { $0.kind == kind }.map(\.id)
      for id in next where !now.contains(id) { dream.add(TasteRef(kind: kind, id: id), to: list) }
      for id in now where !next.contains(id) { dream.remove(TasteRef(kind: kind, id: id), from: list) }
    }
  }

  private func choices(_ kind: String) -> [ChoiceList.Choice] {
    func plain(_ values: [(String, String)]) -> [ChoiceList.Choice] { values.map { ChoiceList.Choice(id: $0.0, name: $0.1) } }
    let now = chosen(kind).wrappedValue
    switch kind {
    case "families": return plain((dream.familyNames.value ?? []).map { ($0.id, dream.family($0.id)) })
    case "loras": return dream.loraChoices(keeping: now)
    case "models": return dream.modelChoices(keeping: now)
    case "resolutions": return plain((dream.taste.value?.resolutions ?? []).map { ($0.id, $0.name) })
    case "roles": return plain(TasteWords.roles)
    case "shapes": return plain(TasteWords.shapes)
    default:
      return plain(
        TasteWords.traits.filter { trait in
          (session.has(plugin: "cloud") || !["local", "cloud"].contains(trait.0))
            && (session.me?.access.features["uncensoredModels"] == true || !["censored", "uncensored"].contains(trait.0))
        }.map { ($0.0, $0.1) })
    }
  }
}
