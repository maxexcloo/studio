import StudioKit
import SwiftUI

/// Chat models to pick from: presets, those picked lately, then each family.
struct ChatModelPicker: View {
  @Environment(ChatStore.self) private var store
  @Environment(\.dismiss) private var dismiss
  let title: String
  let chosen: String
  /// The chat's setup, whose presets and thinking are offered beside the models.
  var setup: Binding<ChatSetup>?
  let pick: (String) -> Void
  @State private var search = ""
  @State private var recent: [String] = []

  var body: some View {
    let offered = store.offered(keeping: chosen)
    let words = search.trimmingCharacters(in: .whitespaces)
    let found = words.isEmpty ? offered : offered.filter { "\($0.name) \($0.family)".localizedCaseInsensitiveContains(words) }
    let presets = setup == nil ? [] : store.presets.filter { preset in
      offered.contains { $0.id == preset.saved.model } && (words.isEmpty || preset.name.localizedCaseInsensitiveContains(words))
    }
    NavigationStack {
      List {
        if let setup, let model = store.model(chosen), model.reasoning, words.isEmpty {
          Section("Thinking") {
            Picker("Thinking", selection: setup.thinking) {
              ForEach(["", "off", "low", "medium", "high"], id: \.self) { Text($0.isEmpty ? "Default" : $0.capitalized).tag($0) }
            }
            .pickerStyle(.segmented).labelsHidden()
          }
        }
        if !presets.isEmpty {
          Section("Presets") {
            ForEach(presets) { preset in
              row(preset.name, about: [store.model(preset.saved.model)?.name ?? "", preset.everyone ? "Everyone" : ""].filter { !$0.isEmpty }.joined(separator: " · "),
                on: setup.map { preset.setup.matches($0.wrappedValue) } ?? false) { setup?.wrappedValue = preset.setup }
            }
          }
        }
        let lately = words.isEmpty ? recent.compactMap { id in offered.first { $0.id == id } } : []
        if !lately.isEmpty { Section("Recent") { models(lately) } }
        ForEach(families(found), id: \.name) { family in Section(family.name) { models(family.models) } }
      }
      .overlay {
        if found.isEmpty, presets.isEmpty {
          if store.modelsRead { if words.isEmpty { EmptyList("No Models", symbol: "cpu") } else { NoResults(search: words) } } else { ProgressView() }
        }
      }
      .searchable(text: $search, prompt: "Search Models")
      .drawerGround()
      .navigationTitle(title)
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar { CloseButton() }
    }
    .drawer()
    #if os(macOS)
      .frame(width: 420, height: 520)
    #endif
    // As they were when it opened, so picking one never moves the rest.
    .onAppear { recent = [chosen] + store.recentModels.filter { $0 != chosen } }
  }

  private func models(_ models: [ChatModel]) -> some View {
    ForEach(models) { model in row(model.name, on: model.id == chosen) { pick(model.id) } }
  }

  private func row(_ name: String, about: String = "", on: Bool, pick: @escaping () -> Void) -> some View {
    Button {
      pick()
      dismiss()
    } label: {
      HStack {
        VStack(alignment: .leading) {
          Text(name)
          if !about.isEmpty { Text(about).font(.caption).foregroundStyle(.secondary) }
        }
        Spacer()
        if on { Image(systemName: "checkmark").foregroundStyle(.tint) }
      }
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(on ? .isSelected : [])
  }

  /// Families A–Z, then Other and Cloud.
  private func families(_ models: [ChatModel]) -> [(name: String, models: [ChatModel])] {
    let last = ["Other": 1, "Cloud": 2]
    return Dictionary(grouping: models, by: \.family)
      .map { (name: $0, models: $1.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }) }
      .sorted { (last[$0.name] ?? 0, $0.name.lowercased()) < (last[$1.name] ?? 0, $1.name.lowercased()) }
  }
}

/// Studio's own pictures and clips to attach; a tap attaches one or takes it off again.
struct GalleryAttachments: View {
  @Environment(\.dismiss) private var dismiss
  let box: ChatBox
  @State private var query = GalleryQuery()

  var body: some View {
    // The items they came from, as a clip's attachment is a frame of it.
    let added = box.attachments.compactMap(\.source)
    NavigationStack {
      GalleryChoices(kinds: [.image, .video], query: $query, chosen: added) { item in
        if added.contains(item.id) { box.remove(item: item.id) } else { box.attach(item) }
      } above: {
      }
      .navigationTitle("Attach Files")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar { CloseButton() }
    }
    #if os(macOS)
      .frame(width: 640, height: 560)
    #endif
  }
}

/// The characters a chat keeps in everything it makes, up to four.
struct CharacterPicker: View {
  @Environment(ChatStore.self) private var store
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  @Binding var kept: [Int]
  @State private var search = ""
  @State private var making = false

  static let most = 4

  var body: some View {
    let on = kept.filter { id in store.characters.contains { $0.id == id } }
    NavigationStack {
      List(store.characters.filter { search.isEmpty || $0.name.localizedCaseInsensitiveContains(search) }, id: \.id) { character in
        let picked = on.contains(character.id)
        Button { kept = picked ? on.filter { $0 != character.id } : on + [character.id] } label: {
          HStack(spacing: 12) {
            CharacterFace(character: character, side: 44)
            VStack(alignment: .leading) {
              Text(character.name)
              if !character.appearance.isEmpty { Text(character.appearance).font(.caption).foregroundStyle(.secondary).lineLimit(1) }
            }
            Spacer()
            Image(systemName: picked ? "checkmark.circle.fill" : "circle").foregroundStyle(picked ? AnyShapeStyle(.tint) : AnyShapeStyle(.tertiary))
          }
          .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .disabled(!picked && on.count >= Self.most)
        .accessibilityAddTraits(picked ? .isSelected : [])
      }
      .overlay {
        if store.characters.isEmpty {
          EmptyList(
            "No Characters", symbol: "person.crop.circle", about: "Keep someone's looks to use in any chat.", action: ("New Character", { making = true }))
        } else if !search.isEmpty, !store.characters.contains(where: { $0.name.localizedCaseInsensitiveContains(search) }) {
          NoResults(search: search)
        }
      }
      .searchable(text: $search, prompt: "Search Characters")
      .drawerGround()
      .navigationTitle("Characters")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        ToolbarItem(placement: .primaryAction) { Button("New Character", systemImage: "plus") { making = true } }
        CloseButton()
      }
    }
    // One made here joins the chat, while there is room.
    .sheet(isPresented: $making) {
      CharacterWizard(start: CharacterStart()) { made in if on.count < Self.most { kept = on + [made.id] } }.environment(session)
    }
    .drawer()
    #if os(macOS)
      .frame(width: 420, height: 480)
    #endif
  }
}

/// Words to change on a page of their own.
struct TextSheet: View {
  @Environment(\.dismiss) private var dismiss
  let title: String
  let hint: String
  let save: (String) -> Void
  private let began: String
  @State private var text: String
  @FocusState private var focused: Bool

  init(title: String, hint: String, text: String, save: @escaping (String) -> Void) {
    (self.title, self.hint, self.save, began) = (title, hint, save, text)
    _text = State(initialValue: text)
  }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          TextField(title, text: $text, axis: .vertical).labelsHidden().lineLimit(8...20).focused($focused)
        } footer: {
          Text(text.utf8.count > Limits.maxChatInstructions ? "This is too long to save." : hint)
        }
      }
      .formStyle(.grouped)
      .onAppear { focused = true }
      .navigationTitle(title)
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          Button("Save") {
            save(text.trimmingCharacters(in: .whitespacesAndNewlines))
            dismiss()
          }
          .disabled(text.utf8.count > Limits.maxChatInstructions)
        }
      }
      .cancels(unsaved: text != began)
    }
    #if os(macOS)
      .frame(width: 480, height: 420)
    #else
      .presentationSizing(.form)
    #endif
  }
}
