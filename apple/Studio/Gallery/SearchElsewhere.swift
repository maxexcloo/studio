import StudioKit
import SwiftUI

/// What else in Studio a gallery search names, beside the items it finds: people, projects, chats,
/// collections, models and LoRAs, each a tap away.
struct SearchElsewhere: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  let search: String

  @State private var characters: [StoreCharacter] = []
  @State private var projects: [DreamProject] = []
  @State private var chats: [ChatConversation] = []

  private struct Found: Identifiable {
    let id: String
    let title: String
    let symbol: String
    let open: () -> Void
  }

  var body: some View {
    let found = found
    // A stack rather than a group, whose tasks would start again as its content comes and goes.
    VStack(spacing: 0) {
      if !found.isEmpty {
        ScrollView(.horizontal) {
          HStack(spacing: 8) {
            ForEach(found) { Button($0.title, systemImage: $0.symbol, action: $0.open).lineLimit(1) }
          }
          .padding(.horizontal, 12)
          .padding(.vertical, 6)
        }
        .scrollIndicators(.hidden)
        .buttonStyle(.bordered)
        .buttonBorderShape(.capsule)
        .font(.subheadline)
        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Elsewhere in Studio")
      }
    }
    .task {
      async let library: Void = session.library.start()
      async let characters = try? session.send(API.getCharacters())
      async let projects = session.has(plugin: "dream") ? try? session.send(API.getDreamProjects()).projects : nil
      self.characters = await characters ?? []
      self.projects = await projects ?? []
      await library
    }
    .task(id: search) {
      guard session.has(plugin: "chat") else { return }
      let page = try? await session.send(API.getChatConversations(q: search))
      // Without an answer, the last search's chats go rather than stand for this one's.
      if !Task.isCancelled { chats = page?.items ?? [] }
    }
  }

  private var found: [Found] {
    let words = search.split(separator: " ")
    func named<Thing>(_ things: [Thing], _ name: (Thing) -> String, _ found: (Thing) -> Found) -> [Found] {
      things.filter { thing in words.allSatisfy { name(thing).localizedStandardContains($0) } }.prefix(4).map(found)
    }
    let library = session.library
    func rows(_ rows: [LibraryRow], _ list: LibraryList) -> [Found] {
      named(rows, \.name) { row in
        Found(id: "\(row.group.rawValue) \(row.id)", title: row.name, symbol: list.symbol) {
          router.open(.libraryItem(kind: row.group.rawValue, id: row.id))
        }
      }
    }
    return named(characters, \.name) { character in
      Found(id: "character \(character.id)", title: character.name, symbol: "person.crop.rectangle.stack") {
        router.sheet = .character(CharacterStart(character: character))
      }
    } + named(projects, \.name) { project in
      Found(id: "project \(project.id)", title: project.name, symbol: Place.dream.symbol) { router.open(.dreamProject(project.id)) }
    } + chats.prefix(4).map { chat in
      Found(id: "chat \(chat.id)", title: chat.title.isEmpty ? "New Chat" : chat.title, symbol: Place.chat.symbol) { router.open(.chat(chat.id)) }
    } + named(library.collections, \.name) { collection in
      Found(id: "collection \(collection.id)", title: collection.name, symbol: "folder") {
        router.open(.gallery(GalleryQuery(view: .collection(id: collection.id, name: collection.name))))
      }
    } + rows(library.models, .models) + rows(library.loras, .loras)
  }
}
