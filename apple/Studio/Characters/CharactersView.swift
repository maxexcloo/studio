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
  @State private var cast: [String]?

  /// The characters as searched and sorted, worked out as either changes rather than while drawing.
  @State private var shown: [StoreCharacter] = []
  /// How wide the screen is, which says how wide each card is without any of them being measured.
  @State private var width = 0.0

  private static let gap = 16.0
  private var columns: Int { max(2, Int((width - Self.gap) / (164 + Self.gap))) }
  private var side: Double { min(240, max(80, (width - Self.gap * Double(columns + 1)) / Double(columns))) }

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

  var body: some View {
    ScrollView {
      LazyVGrid(columns: Array(repeating: GridItem(.fixed(side), spacing: Self.gap, alignment: .top), count: columns), alignment: .leading, spacing: 20) {
        ForEach(shown) { character in
          VStack(spacing: 6) {
            Button { router.sheet = .character(CharacterStart(character: character)) } label: {
              CharacterCard(character: character, width: side)
            }
            .buttonStyle(.light)
            .contextMenu { menu(character) }
            .accessibilityHint("Edits the character.")
            HStack(spacing: 0) { uses(character).frame(maxWidth: .infinity, minHeight: 36) }
              .labelStyle(.iconOnly)
              .buttonStyle(.light)
              .foregroundStyle(.tint)
          }
        }
      }
      .padding()
      .frame(maxWidth: .infinity, alignment: .leading)
      .animation(.snappy, value: shown)
    }
    .onGeometryChange(for: Double.self) { $0.size.width } action: { width = $0 }
    .overlay { standIn(shown.isEmpty) }
    .searchable(text: $search, placement: .alwaysShown, prompt: "Search Characters")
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
          .keyboardShortcut("n", modifiers: [.command, .shift])
      }
    }
    .task { await load() }
    .onChange(of: Arranging(characters: characters, search: search, sort: sort), initial: true) { arrange() }
    .refreshable { await load() }
    .onStudioEvent(receive)
    .confirmationDialog(
      "Delete \(deleting?.name ?? "")", isPresented: $deleting.presence(), titleVisibility: .visible, presenting: deleting
    ) { character in
      Button("Delete", role: .destructive) { delete(character) }
    } message: { _ in
      Text("Its pictures stay in your gallery.")
    }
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
          .buttonStyle(.borderedProminent)
      }
    }
  }

  @ViewBuilder private func menu(_ character: StoreCharacter) -> some View {
    Section {
      Button("Edit", systemImage: "pencil") { router.sheet = .character(CharacterStart(character: character)) }
      uses(character)
    }
    Section {
      Button("Delete…", systemImage: "trash", role: .destructive) { deleting = character }
    }
  }

  /// What a character is used for, as buttons under its card and in its menu.
  @ViewBuilder private func uses(_ character: StoreCharacter) -> some View {
    Group {
      Button("Use in Composer", systemImage: "sparkles") { router.sheet = .composer(.character(character)) }
      if session.has(plugin: "storyboard") {
        AsyncButton { await storyboard(character) } label: { Label("New Storyboard", systemImage: "rectangle.split.3x1") }
      }
      if session.has(plugin: "dream"), let cast {
        let kept = cast.contains { $0.localizedCaseInsensitiveCompare(character.sketch) == .orderedSame }
        Button(kept ? "In the Taste Cast" : "Add to Taste Cast", systemImage: "theatermasks") { add(character, to: cast) }
          .disabled(kept)
      }
      if session.has(plugin: "chat") {
        Button("Chat About This", systemImage: "bubble.left.and.bubble.right") { chat(character) }
      }
    }
  }

  private func load() async {
    do {
      async let taste = session.has(plugin: "taste") ? (try? await session.send(API.getTasteProfile()))?.preferences.cast : nil
      let list = try await session.send(API.getCharacters())
      (characters, failure) = (list, nil)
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
    router.open(.newChat(ChatStart(characters: [character.id])))
  }
}

private struct CharacterCard: View {
  let character: StoreCharacter
  let width: Double

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Cover(id: character.portrait, ratio: 3 / 4, symbol: "person.fill", width: width)
        .clipShape(.rect(cornerRadius: 16))
      Text(character.name)
        .font(.headline)
        .lineLimit(1)
      Text(character.appearance)
        .font(.caption)
        .foregroundStyle(.secondary)
        .lineLimit(2)
    }
    .contentShape(.rect)
    .accessibilityElement(children: .combine)
  }
}
