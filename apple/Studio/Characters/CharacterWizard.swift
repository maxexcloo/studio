import StudioKit
import SwiftUI

/// New Character and Edit Character: a picture or a few words to start from, the name and appearance
/// the text model writes from them, then the reference pictures. Every step can be filled in by hand,
/// and nothing is kept until Create or Save.
struct CharacterWizard: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  let start: CharacterStart
  /// Told of the character once it is saved.
  var saved: (StoreCharacter) -> Void = { _ in }

  /// The place a picture is being chosen for, by any way.
  @State private var preview: Int?
  @State private var ask: PictureAsk?
  /// The reference picture the bar's actions are for.
  @State private var chosen = CharacterRole.face
  @State private var deleting = false

  private var maker: CharacterMaker { session.maker }

  var body: some View {
    NavigationStack {
      Group {
        if maker.making != nil { form } else { Color.clear }
      }
      .navigationTitle(start.saved == nil ? "New Character" : "Edit Character")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel", role: .cancel) {
            maker.end()
            dismiss()
          }
        }
        ToolbarItem(placement: .confirmationAction) { confirm }
      }
    }
    .onAppear { maker.begin(start) }
    .calmed()
    .showsProblems()
    #if os(macOS)
      .frame(width: 560, height: 640)
    #endif
  }

  @ViewBuilder private var confirm: some View {
    if start.saved != nil || maker.step == .pictures {
      Button(start.saved == nil ? "Create" : "Save") {
        Task {
          guard let character = await maker.save() else { return }
          if let card = start.card { session.dream.deck.keep(card, as: character) }
          saved(character)
          dismiss()
        }
      }
      .disabled(maker.making?.complete != true || maker.saving || maker.busy)
    } else {
      Button("Next") { withAnimation { maker.go(to: maker.step == .start ? .details : .pictures) } }
    }
  }

  private var form: some View {
    Form {
      Section {
        Picker("Step", selection: Binding { maker.step } set: { step in withAnimation { maker.go(to: step) } }) {
          ForEach(maker.steps) { Text($0.title) }
        }
        .pickerStyle(.segmented)
        .labelsHidden()
        .listRowBackground(Color.clear)
        .listRowInsets(EdgeInsets())
      }
      switch maker.step {
      case .start: StartStep(preview: $preview, ask: $ask)
      case .details: DetailsStep()
      case .pictures: PicturesStep(preview: $preview, ask: $ask, chosen: $chosen)
      }
      if let character = start.saved {
        Section {
          Button("Delete Character", systemImage: "trash", role: .destructive) { deleting = true }
            .confirmationDialog("Delete \(character.name)", isPresented: $deleting, titleVisibility: .visible) {
              Button("Delete", role: .destructive) { Task { await delete(character) } }
            } message: {
              Text("Its pictures stay in your gallery.")
            }
        }
      }
    }
    .formStyle(.grouped)
    .givesPictures($ask)
    .safeAreaBar(edge: .bottom) {
      VStack(spacing: 8) {
        if maker.step == .pictures {
          ActionBar { PictureActions(role: chosen, preview: $preview, ask: $ask) }
            .padding(.horizontal, 12)
            .accessibilityElement(children: .contain)
            .accessibilityLabel(chosen.title)
        }
        makeAll
      }
      .padding(.bottom, 8)
    }
    .sheet(isPresented: $preview.presence()) {
      if let preview { PicturePreview(id: preview) }
    }
  }

  private func delete(_ character: StoreCharacter) async {
    let gone = await session.perform {
      _ = try await session.send(API.deleteCharacters(id: character.id))
    }
    guard gone else { return }
    maker.end()
    dismiss()
  }

  @ViewBuilder private var makeAll: some View {
    if maker.step == .start, maker.making?.given == true, maker.writes {
      makeButton("Make All") { withAnimation { maker.makeEverything() } }
        .accessibilityHint("Writes the prompt and makes every picture.")
    } else if maker.step == .pictures, !maker.missing.isEmpty {
      makeButton(maker.missing.count == 1 ? "Make \(maker.missing[0].title)" : "Make All") { maker.makeAll() }
    }
  }

  private func makeButton(_ title: String, _ action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Label(title, systemImage: "sparkles")
        .frame(maxWidth: .infinity)
    }
    .prominent()
    .controlSize(.large)
    .disabled(maker.writing)
    .padding(.horizontal, 16)
  }
}

private struct StartStep: View {
  @Environment(Session.self) private var session
  @Binding var preview: Int?
  @Binding var ask: PictureAsk?

  private var maker: CharacterMaker { session.maker }

  var body: some View {
    Section {
      HStack(alignment: .top, spacing: 16) {
        PictureTile(role: nil, preview: $preview, ask: $ask) {
          if let source = maker.making?.source { preview = source } else { ask = PictureAsk(role: nil, way: .choose) }
        }
        .frame(width: 112)
        TextField(
          "Description", text: maker.binding(\.words), prompt: Text("a retired sailor with a silver beard"), axis: .vertical
        )
        .labelsHidden()
        .lineLimit(6...10)
        .accessibilityLabel("Description")
      }
      .padding(.vertical, 4)
      RowActions { PictureActions(role: nil, preview: $preview, ask: $ask) }
      // A picture already says who they are.
      if maker.making?.source == nil {
        Button("Randomise", systemImage: "dice") {
          maker.making?.words = RandomPerson.describe(replacing: maker.making?.words ?? "")
        }
        .accessibilityHint("Replaces the description with a new person.")
      }
    } header: {
      Text("Picture or Description")
    }
    Section { ModelChoice() }
  }
}

private struct DetailsStep: View {
  @Environment(Session.self) private var session

  private var maker: CharacterMaker { session.maker }

  var body: some View {
    Section {
      TextField("Name", text: maker.binding(\.name), prompt: Text(maker.writing ? "Writing…" : "Mara"))
        .accessibilityLabel("Name")
        .accessibilityIdentifier("character-name")
        .onChange(of: maker.making?.name) { maker.nameChanged() }
    } header: {
      Text("Name")
    } footer: {
      if maker.nameTaken { Text("Another character has this name.").foregroundStyle(.red) }
    }
    Section("Appearance") {
      TextField(
        "Appearance", text: maker.binding(\.appearance),
        prompt: Text(maker.writing ? "Writing…" : "a tall woman in her thirties with short silver hair and green eyes"),
        axis: .vertical
      )
      .labelsHidden()
      .lineLimit(5...14)
      .accessibilityLabel("Appearance")
      .accessibilityIdentifier("character-appearance")
      if maker.writes {
        AsyncButton {
          await maker.improve()
        } label: {
          HStack {
            Label(maker.making?.appearance.trimmed.isEmpty == false ? "Improve" : "Write", systemImage: "wand.and.stars")
            if maker.writing { ProgressView().controlSize(.small) }
          }
        }
        .disabled(maker.writing || !known)
      }
    }
  }

  private var known: Bool {
    guard let making = maker.making else { return false }
    return making.given || !making.name.trimmed.isEmpty || !making.appearance.trimmed.isEmpty || !making.pictures.isEmpty
  }
}

private struct PicturesStep: View {
  @Binding var preview: Int?
  @Binding var ask: PictureAsk?
  @Binding var chosen: CharacterRole

  var body: some View {
    Section {
      LazyVGrid(columns: [GridItem(.adaptive(minimum: 140, maximum: 220), spacing: 12)], spacing: 16) {
        ForEach(CharacterRole.allCases) { role in
          PictureTile(role: role, chosen: role == chosen, preview: $preview, ask: $ask) { chosen = role }
        }
      }
      .padding(.vertical, 8)
    }
    Section { ModelChoice() }
  }
}

private struct ModelChoice: View {
  @Environment(Session.self) private var session

  var body: some View {
    Picker("Model", selection: session.maker.binding(\.model)) {
      Text("Automatic").tag("")
      ForEach(session.maker.usable) { Text($0.name).tag($0.id) }
    }
  }
}

extension CharacterMaker {
  fileprivate func binding(_ path: WritableKeyPath<Making, String>) -> Binding<String> {
    Binding { self.making?[keyPath: path] ?? "" } set: { self.making?[keyPath: path] = $0 }
  }
}
