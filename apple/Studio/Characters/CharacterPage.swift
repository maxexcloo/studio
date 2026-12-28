import StudioKit
import SwiftUI

/// A saved character: their name, appearance and six pictures, with what they are used for.
struct CharacterPage: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.dismiss) private var dismiss
  let id: Int

  @State private var character: StoreCharacter?
  @State private var loaded = false
  @State private var failure: String?
  @State private var deleting = false

  var body: some View {
    Group {
      if let character {
        page(character)
      } else if let failure {
        LoadFailure(message: failure, retry: load)
      } else if loaded {
        NotFound(thing: "Character", symbol: "person.crop.rectangle.stack")
      } else {
        ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
      }
    }
    .navigationTitle(character?.name ?? "Character")
    .task { await load() }
    .onStudioEvent { event in
      switch event {
      case .characterSaved(let saved) where saved.id == id: character = saved
      case .characterDeleted(let gone) where gone.id == id: character = nil
      case .reset: Task { await load() }
      default: break
      }
    }
  }

  private func page(_ character: StoreCharacter) -> some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 16) {
        Text(character.appearance)
          .textSelection(.enabled)
          .frame(maxWidth: 640, alignment: .leading)
        CharacterPictures(character: character) { router.sheet = .character(CharacterStart(character: character)) }
      }
      .padding(16)
      .frame(maxWidth: 960, alignment: .leading)
      .frame(maxWidth: .infinity)
    }
    .refreshable { await load() }
    .safeAreaBar(edge: .bottom) {
      ActionBar {
        CharacterUses(character: character, short: true)
        Button(.change) { router.sheet = .character(CharacterStart(character: character)) }
      } delete: {
        Button(.delete, asks: true) { deleting = true }
          .confirmationDialog("Delete \(character.name)", isPresented: $deleting, titleVisibility: .visible) {
            Button("Delete", role: .destructive) { Task { await delete() } }
          } message: {
            Text("Its pictures stay in your gallery.")
          }
      }
      .padding(.horizontal, 12)
      .padding(.vertical, 6)
      .accessibilityElement(children: .contain)
      .accessibilityLabel(character.name)
    }
    .menuBar { [CharacterUses.rows(for: character, session: session), [.button(.delete) { deleting = true }]].map { MenuGroup(rows: $0) } }
  }

  private func load() async {
    do {
      character = try await session.send(API.getCharacters()).first { $0.id == id }
      (loaded, failure) = (true, nil)
    } catch is CancellationError {
    } catch {
      failure = error.localizedDescription
    }
  }

  private func delete() async {
    if await session.perform({ _ = try await session.send(API.deleteCharacters(id: id)) }) { dismiss() }
  }
}

/// A character's six pictures by name, two across or three where there is room, each opening among the others.
private struct CharacterPictures: View {
  @Environment(Router.self) private var router
  @Environment(\.zoomSpace) private var space
  let character: StoreCharacter
  /// Gives them a picture they lack.
  let add: () -> Void
  @State private var width = 0.0

  var body: some View {
    let columns = width >= 560 ? 3 : 2
    let side = max(1, (width - 12 * Double(columns - 1)) / Double(columns))
    LazyVGrid(columns: Array(repeating: GridItem(.fixed(side), spacing: 12), count: columns), spacing: 12) {
      ForEach(CharacterRole.allCases) { role in
        let picture = character.pictures[role]
        Button {
          if let picture { router.open(.item(ItemRoute(id: picture, ids: character.gallery))) } else { add() }
        } label: {
          CharacterPicture(id: picture, role: role, width: side)
        }
        .buttonStyle(.plain)
        .opensViewer(picture ?? 0, in: space)
        .accessibilityHint(picture == nil ? "Edits the character." : "")
      }
    }
    .frame(maxWidth: .infinity)
    .onGeometryChange(for: Double.self) { $0.size.width } action: { width = $0 }
  }
}

/// One of a character's pictures under its name, on their page and on Dream's card.
struct CharacterPicture: View {
  let id: Int?
  let role: CharacterRole
  let width: Double

  var body: some View {
    Cover(id: id, ratio: 3 / 4, whole: role.sheet || role == .body, symbol: "photo.badge.plus", width: width)
      .background(.quaternary.opacity(0.6))
      .overlay(alignment: .bottomLeading) {
        Text(role.title)
          .font(.caption.weight(.semibold))
          .lineLimit(1)
          .foregroundStyle(.white)
          .padding(.horizontal, 8)
          .padding(.vertical, 4)
          .background(.black.opacity(0.5), in: .capsule)
          .padding(8)
          .dynamicTypeSize(...DynamicTypeSize.accessibility1)
      }
      .clipShape(.card)
      .contentShape(.rect)
      .accessibilityElement(children: .ignore)
      .accessibilityLabel(role.title)
      .accessibilityAddTraits(.isImage)
  }
}

extension StoreCharacter {
  /// Their pictures in order, to turn between.
  var gallery: [Int] { CharacterRole.allCases.compactMap { pictures[$0] } }
}

/// What a character is used for: in a menu, and in a bar by shorter names.
struct CharacterUses: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  let character: StoreCharacter
  var short = false

  var body: some View {
    Button(.create, short ? "Create" : nil) { router.sheet = .composer(.character(character)) }
      .accessibilityLabel("Open in Create")
    if session.has(plugin: "storyboard") {
      AsyncButton { await storyboard() } label: {
        Label(short ? "Storyboard" : "New Storyboard", systemImage: Place.storyboards.symbol)
      }
      .accessibilityLabel("New Storyboard")
    }
    if session.has(plugin: "chat") {
      Button(.chat, short ? nil : StudioAction.chat.menuTitle) { Self.chat(character, router) }
        .accessibilityLabel("Chat About This")
    }
  }

  /// The menu bar's.
  static func rows(for character: StoreCharacter, session: Session) -> [MenuRow] {
    let router = session.router
    var rows: [MenuRow] = [
      .button(.change, "Edit \(character.name)…") { router.sheet = .character(CharacterStart(character: character)) },
      .button(.create) { router.sheet = .composer(.character(character)) },
    ]
    if session.has(plugin: "chat") { rows.append(.button(.chat) { chat(character, router) }) }
    return rows
  }

  private static func chat(_ character: StoreCharacter, _ router: Router) {
    router.open(.newChat(ChatStart(characters: [character.id], hint: "What would you like to make with \(character.name)?")))
  }

  private func storyboard() async {
    await session.perform {
      let made = try await session.send(API.postStoryboardStoryboards(body: StoryboardCreateFormInput(characters: [character.id])))
      router.open(.storyboard(made.id))
    }
  }
}
