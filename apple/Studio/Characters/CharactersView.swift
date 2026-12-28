import StudioKit
import SwiftUI

/// The account's saved characters: people kept the same across runs.
struct CharactersView: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  /// The character a link names, which opens once they have loaded.
  @State var opening: Int?
  @AppStorage("characters.sort") private var sort = Sort.name

  enum Sort: String, CaseIterable, Identifiable {
    case name, nameDown, newest, oldest

    var id: Self { self }

    var title: String {
      switch self {
      case .name: "Name A–Z"
      case .nameDown: "Name Z–A"
      case .newest: "Newest First"
      case .oldest: "Oldest First"
      }
    }
  }

  @State private var characters: [StoreCharacter]?
  @State private var failure: String?
  @State private var search = ""
  @State private var deleting: StoreCharacter?
  @State private var cast: [String]?
  /// The character the bar's actions are for: the one last tapped, else the first.
  @State private var picked: Int?

  /// The characters as searched and sorted, worked out as either changes rather than while drawing.
  @State private var shown: [StoreCharacter] = []
  #if os(macOS)
    @AppStorage("appearance.accent") private var accent = "studio"
  #else
    /// How wide the screen is, which says how wide each card is without any of them being measured.
    @State private var width = 0.0

    private static let gap = 16.0
    @Environment(\.dynamicTypeSize) private var type
    /// Large words get cards wide enough to read them on.
    private var columns: Int {
      type.isAccessibilitySize ? max(1, Int((width - Self.gap) / (260 + Self.gap))) : max(2, Int((width - Self.gap) / (164 + Self.gap)))
    }
    private var side: Double { min(type.isAccessibilitySize ? 420 : 240, max(80, (width - Self.gap * Double(columns + 1)) / Double(columns))) }
  #endif

  private struct Arranging: Equatable {
    let characters: [StoreCharacter]?
    let search: String
    let sort: Sort
  }

  private func arrange() {
    let words = search.split(separator: " ")
    let found = (characters ?? []).filter { character in
      words.allSatisfy { "\(character.name) \(character.appearance)".localizedStandardContains($0) }
    }
    shown =
      switch sort {
      case .name: found.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
      case .nameDown: found.sorted { $0.name.localizedStandardCompare($1.name) == .orderedDescending }
      case .newest: found.sorted { $0.id > $1.id }
      case .oldest: found.sorted { $0.id < $1.id }
      }
  }

  private var chosen: StoreCharacter? { shown.first { $0.id == picked } ?? shown.first }

  private func edit(_ character: StoreCharacter) { router.sheet = .character(CharacterStart(character: character)) }

  var body: some View {
    let chosen = chosen
    grid
    .safeAreaBar(edge: .bottom) {
      if let chosen {
        ActionBar {
          uses(chosen, short: true)
          Button("Edit", systemImage: "pencil") { edit(chosen) }
          Button("Delete", systemImage: "trash", role: .destructive) { deleting = chosen }
            .confirmationDialog(
              "Delete \(deleting?.name ?? "")", isPresented: $deleting.presence(), titleVisibility: .visible, presenting: deleting
            ) { character in
              Button("Delete", role: .destructive) { delete(character) }
            } message: { _ in
              Text("Its pictures stay in your gallery.")
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(chosen.name)
      }
    }
    .overlay { standIn(shown.isEmpty) }
    .searchable(text: $search, placement: .alwaysShown, prompt: "Search Characters")
    .findable()
    .navigationTitle("Characters")
    .toolbar {
      ToolbarItem {
        Menu("Sort", systemImage: "arrow.up.arrow.down") {
          Picker("Sort", selection: $sort) { ForEach(Sort.allCases) { Text($0.title) } }
            .pickerStyle(.inline)
        }
      }
      ToolbarItem(placement: .primaryAction) {
        Button("New Character", systemImage: "plus") { router.sheet = .character(CharacterStart()) }
          .keyboardShortcut("n", modifiers: [.command, .option])
      }
    }
    .menuBar { rows }
    .task { await load() }
    .onChange(of: Arranging(characters: characters, search: search, sort: sort), initial: true) { arrange() }
    .refreshable { await load() }
    .onStudioEvent(receive)
  }

  private var rows: [MenuGroup] {
    var groups = [MenuGroup(rows: [.button("New Character…", "plus") { router.sheet = .character(CharacterStart()) }])]
    guard let chosen else { return groups }
    var uses: [MenuRow] = [
      .button("Edit \(chosen.name)…", "pencil") { edit(chosen) },
      .button("Use in Composer", "sparkles") { router.sheet = .composer(.character(chosen)) },
    ]
    if session.has(plugin: "chat") { uses.append(.button("Chat About This", "bubble.left.and.bubble.right") { chat(chosen) }) }
    groups += [MenuGroup(rows: uses), MenuGroup(rows: [.button("Delete \(chosen.name)…", "trash", destructive: true) { deleting = chosen }])]
    return groups
  }

  private var grid: some View {
    #if os(macOS)
      CharacterGrid(characters: shown, chosen: chosen?.id, tint: StoreAccent(rawValue: accent).color, tap: tap, delete: { deleting = $0 }) { menu($0) }
        // Its last cards end above the bar, which the rest pass under.
        .ignoresSafeArea(.container, edges: .bottom)
    #else
      ScrollView {
        LazyVGrid(columns: Array(repeating: GridItem(.fixed(side), spacing: Self.gap, alignment: .top), count: columns), alignment: .leading, spacing: 20) {
          ForEach(shown) { character in
            let on = character.id == chosen?.id
            Button { tap(character) } label: {
              CharacterCard(character: character, width: side, chosen: on)
            }
            .buttonStyle(.light)
            .contextMenu { menu(character) }
            .accessibilityAddTraits(on ? .isSelected : [])
            .accessibilityHint(on ? "Edits the character." : "Chooses the character.")
          }
        }
        .padding()
        .frame(maxWidth: .infinity, alignment: .leading)
        .animation(.snappy, value: shown)
      }
      .onGeometryChange(for: Double.self) { $0.size.width } action: { width = $0 }
    #endif
  }

  /// The first tap chooses a character for the bar, and the next edits it.
  private func tap(_ character: StoreCharacter) {
    if character.id == chosen?.id { edit(character) } else { picked = character.id }
  }

  @ViewBuilder private func standIn(_ empty: Bool) -> some View {
    if let failure, characters == nil {
      LoadFailure(message: failure, retry: load)
    } else if characters == nil {
      ProgressView()
    } else if empty, !search.isEmpty {
      ContentUnavailableView.search(text: search)
    } else if empty {
      ContentUnavailableView {
        Label("No Characters", systemImage: "person.crop.rectangle.stack")
      } description: {
        Text("A character keeps one person the same across everything you make.")
      } actions: {
        Button("New Character") { router.sheet = .character(CharacterStart()) }
          .prominent()
      }
    }
  }

  @ViewBuilder private func menu(_ character: StoreCharacter) -> some View {
    Section {
      Button("Edit", systemImage: "pencil") { edit(character) }
      uses(character)
    }
    Section {
      Button("Delete…", systemImage: "trash", role: .destructive) { deleting = character }
    }
  }

  /// What a character is used for: in its menu, and in the bar by shorter names.
  @ViewBuilder private func uses(_ character: StoreCharacter, short: Bool = false) -> some View {
    Group {
      Button(short ? "Create" : "Use in Composer", systemImage: "sparkles") { router.sheet = .composer(.character(character)) }
        .accessibilityLabel("Use in Composer")
      if session.has(plugin: "storyboard") {
        AsyncButton { await storyboard(character) } label: {
          Label(short ? "Storyboard" : "New Storyboard", systemImage: "rectangle.split.3x1")
        }
        .accessibilityLabel("New Storyboard")
      }
      if session.has(plugin: "dream"), let cast {
        let kept = cast.contains { $0.localizedCaseInsensitiveCompare(character.sketch) == .orderedSame }
        Button(kept ? "In Taste Cast" : short ? "Taste Cast" : "Add to Taste Cast", systemImage: "theatermasks") { add(character, to: cast) }
          .disabled(kept)
          .accessibilityLabel(kept ? "In Taste Cast" : "Add to Taste Cast")
          .accessibilityHint(kept ? "Already in the cast." : "Dream draws people like them.")
      }
      if session.has(plugin: "chat") {
        Button(short ? "Chat" : "Chat About This", systemImage: "bubble.left.and.bubble.right") { chat(character) }
          .accessibilityLabel("Chat About This")
      }
    }
  }

  private func load() async {
    do {
      async let taste = session.has(plugin: "taste") ? (try? await session.send(API.getTasteProfile()))?.preferences.cast : nil
      let list = try await session.send(API.getCharacters())
      (characters, failure) = (list, nil)
      if let opening {
        self.opening = nil
        if let character = list.first(where: { $0.id == opening }) {
          picked = character.id
          edit(character)
        }
      }
      cast = await taste
    } catch is CancellationError {
    } catch {
      failure = error.localizedDescription
    }
  }

  private func receive(_ event: StudioEvent) {
    switch event {
    case .characterSaved(let saved):
      if let at = characters?.firstIndex(where: { $0.id == saved.id }) { characters?[at] = saved } else { characters?.append(saved) }
    case .characterDeleted(let gone): characters?.removeAll { $0.id == gone.id }
    case .tasteChanged, .reset: Task { await load() }
    default: break
    }
  }

  private func delete(_ character: StoreCharacter) {
    let before = characters
    characters?.removeAll { $0.id == character.id }
    Task {
      if await !session.perform({ _ = try await session.send(API.deleteCharacters(id: character.id)) }) { characters = before }
    }
  }

  private func add(_ character: StoreCharacter, to before: [String]) {
    cast = before + [character.sketch]
    Task {
      let saved = await session.perform {
        cast = try await session.send(API.patchTasteProfile(body: TastePreferenceEditInput(cast: before + [character.sketch])))
          .preferences.cast
      }
      if !saved { cast = before }
    }
  }

  private func storyboard(_ character: StoreCharacter) async {
    await session.perform {
      let made = try await session.send(
        API.postStoryboardStoryboards(body: StoryboardCreateFormInput(characters: [character.id])))
      router.open(.storyboard(made.id))
    }
  }

  private func chat(_ character: StoreCharacter) {
    router.open(.newChat(ChatStart(characters: [character.id], hint: "What would you like to make with \(character.name)?")))
  }
}

#if os(iOS)
  private struct CharacterCard: View {
    let character: StoreCharacter
    let width: Double
    let chosen: Bool

    var body: some View {
      VStack(alignment: .leading, spacing: 4) {
        Cover(id: character.portrait, ratio: 3 / 4, symbol: "person.fill", width: width)
          .clipShape(.rect(cornerRadius: 16))
          .overlay { if chosen { RoundedRectangle(cornerRadius: 16).strokeBorder(.tint, lineWidth: 3) } }
        Text(character.name)
          .font(.headline)
          .lineLimit(2)
        Text(character.appearance)
          .font(.caption)
          .foregroundStyle(.secondary)
          .lineLimit(2)
      }
      .contentShape(.rect)
      .accessibilityElement(children: .combine)
    }
  }
#endif
