import StudioKit
import SwiftUI

/// The account's saved characters: people kept the same across runs.
struct CharactersView: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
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
  /// On the Mac, the character the bar's actions are for: the one last clicked, else the first.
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
    grid
    #if os(macOS)
      .safeAreaBar(edge: .bottom) {
        if let chosen {
          ActionBar {
            CharacterUses(character: chosen, short: true)
            Button(.change) { edit(chosen) }
          } delete: {
            Button(.delete, asks: true) { deleting = chosen }
          }
          .padding(.horizontal, 12)
          .padding(.vertical, 6)
          .accessibilityElement(children: .contain)
          .accessibilityLabel(chosen.name)
        }
      }
    #endif
    .confirmationDialog(
      "Delete \(deleting?.name ?? "")", isPresented: $deleting.presence(), titleVisibility: .visible, presenting: deleting
    ) { character in
      Button("Delete", role: .destructive) { delete(character) }
    } message: { _ in
      Text("Its pictures stay in your gallery.")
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
    #if os(macOS)
      guard let chosen else { return groups }
      groups += [
        MenuGroup(rows: CharacterUses.rows(for: chosen, session: session)),
        MenuGroup(rows: [.button(.delete, "Delete \(chosen.name)") { deleting = chosen }]),
      ]
    #endif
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
            Button { open(character) } label: {
              CharacterCard(character: character, width: side)
            }
            .buttonStyle(.light)
            .contextMenu { menu(character) }
          }
        }
        .padding()
        .frame(maxWidth: .infinity, alignment: .leading)
        .moves(with: shown)
      }
      .onGeometryChange(for: Double.self) { $0.size.width } action: { width = $0 }
    #endif
  }

  private func open(_ character: StoreCharacter) { router.open(.character(character.id)) }

  #if os(macOS)
    /// The first click chooses a character for the bar, and the next opens them.
    private func tap(_ character: StoreCharacter) {
      if character.id == chosen?.id { open(character) } else { picked = character.id }
    }
  #endif

  @ViewBuilder private func standIn(_ empty: Bool) -> some View {
    if let failure, characters == nil {
      LoadFailure(message: failure, retry: load)
    } else if characters == nil {
      ProgressView()
    } else if empty, !search.isEmpty {
      NoResults(search: search)
    } else if empty {
      EmptyList(
        "No Characters", symbol: "person.crop.rectangle.stack", about: "A character keeps one person the same across everything you make.",
        action: ("New Character", { router.sheet = .character(CharacterStart()) }))
    }
  }

  @ViewBuilder private func menu(_ character: StoreCharacter) -> some View {
    Section {
      Button(.change, StudioAction.change.menuTitle) { edit(character) }
      CharacterUses(character: character)
    }
    Section {
      Button(.delete) { deleting = character }
    }
  }

  private func load() async {
    do {
      let list = try await session.send(API.getCharacters())
      (characters, failure) = (list, nil)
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
    case .reset: Task { await load() }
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
}

#if os(iOS)
  private struct CharacterCard: View {
    let character: StoreCharacter
    let width: Double

    var body: some View {
      VStack(alignment: .leading, spacing: 4) {
        Cover(id: character.portrait, ratio: 3 / 4, symbol: "person.fill", width: width)
          .clipShape(.card)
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
