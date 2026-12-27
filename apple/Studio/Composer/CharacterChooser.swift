import StudioKit
import SwiftUI

/// The account's characters, each putting its words and pictures in the draft.
struct CharacterChooser: View {
  @Environment(Session.self) private var session
  let composer: Composer

  @State private var characters: [StoreCharacter]?
  @State private var shown: [StoreCharacter] = []
  @State private var search = ""
  @State private var making = false
  @State private var failure: String?

  private var held: [StoreCharacter] { (characters ?? []).filter(composer.holds) }

  var body: some View {
    let held = held
    let full = held.count >= CharacterPicker.most
    ScrollView {
      VStack(alignment: .leading, spacing: 20) {
        if let note = composer.charactersNote { Text(note).font(.footnote).foregroundStyle(.secondary) }
        ForEach(held) { character in chosen(character) }
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 110), spacing: 12)], spacing: 16) {
          ForEach(shown) { character in card(character, full: full) }
        }
      }
      .padding(16)
    }
    .overlay {
      if let failure {
        LoadFailure(message: failure, retry: load)
      } else if characters == nil {
        ProgressView()
      } else if characters?.isEmpty == true {
        ContentUnavailableView {
          Label("No Characters", systemImage: "person.crop.rectangle.stack")
        } actions: {
          Button("New Character") { making = true }.buttonStyle(.bordered)
        }
      } else if shown.isEmpty {
        ContentUnavailableView.search(text: search)
      }
    }
    .searchable(text: $search, prompt: "Search Characters")
    .onChange(of: search) { filter() }
    .navigationTitle("Characters")
    .toolbar { ToolbarItem(placement: .primaryAction) { Button("New Character", systemImage: "plus") { making = true } } }
    // One made here joins the draft.
    .sheet(isPresented: $making) {
      CharacterWizard(start: CharacterStart()) { made in
        if !composer.holds(made), self.held.count < CharacterPicker.most { composer.toggle(made) }
        Task { await load() }
      }
      .readableSheet().environment(session).environment(session.router)
    }
    .task { await load() }
  }

  /// A chosen character's pictures, each ticked while it goes with the draft.
  @ViewBuilder private func chosen(_ character: StoreCharacter) -> some View {
    if composer.charactersNote == nil, !character.pictures.isEmpty {
      VStack(alignment: .leading, spacing: 8) {
        HStack {
          Text(character.name).font(.headline)
          Spacer()
          Button("Remove") { composer.toggle(character) }.buttonStyle(.borderless)
        }
        ScrollView(.horizontal) {
          HStack(spacing: 10) {
            ForEach(CharacterRole.allCases.filter { character.pictures[$0] != nil }) { role in
              let picture = character.pictures[role] ?? 0
              let on = composer.holds(picture: picture)
              Button { composer.toggle(picture: picture) } label: {
                VStack(spacing: 4) {
                  MediaImage(id: picture, size: CGSize(width: 76, height: 76))
                    .clipShape(.rect(cornerRadius: 10))
                    .overlay(alignment: .bottomTrailing) { if on { tick } }
                    .opacity(on ? 1 : 0.6)
                  Text(role.title).font(.caption).foregroundStyle(.secondary)
                }
              }
              .buttonStyle(.plain)
              .disabled(!on && composer.picturesFull)
              .accessibilityAddTraits(on ? .isSelected : [])
            }
          }
        }
        .scrollIndicators(.hidden)
      }
      .padding(12)
      .background(.quaternary.opacity(0.5), in: .rect(cornerRadius: 16))
    }
  }

  private func card(_ character: StoreCharacter, full: Bool) -> some View {
    let on = composer.holds(character)
    return Button { composer.toggle(character) } label: {
      VStack(spacing: 6) {
        Group {
          if let picture = character.portrait {
            MediaImage(id: picture, size: CGSize(width: 104, height: 104))
          } else {
            Image(systemName: "person.crop.square").font(.largeTitle).foregroundStyle(.secondary)
              .frame(width: 104, height: 104).background(.quaternary)
          }
        }
        .clipShape(.rect(cornerRadius: 14))
        .overlay(alignment: .bottomTrailing) { if on { tick } }
        Text(character.name).font(.subheadline).lineLimit(1)
      }
    }
    .buttonStyle(.plain)
    .disabled(!on && full)
    .accessibilityAddTraits(on ? .isSelected : [])
  }

  private var tick: some View {
    Image(systemName: "checkmark.circle.fill").symbolRenderingMode(.palette).foregroundStyle(.white, .tint).font(.title3).padding(6)
  }

  private func filter() {
    shown = (characters ?? []).filter {
      search.isEmpty || $0.name.localizedCaseInsensitiveContains(search) || $0.appearance.localizedCaseInsensitiveContains(search)
    }
  }

  private func load() async {
    do {
      characters = try await session.send(API.getCharacters())
      failure = nil
      filter()
    } catch is CancellationError {
    } catch { failure = error.localizedDescription }
  }
}
