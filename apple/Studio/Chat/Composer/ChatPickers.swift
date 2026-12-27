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
          if store.modelsRead { ContentUnavailableView(words.isEmpty ? "No Models" : "No Matches", systemImage: "cpu") } else { ProgressView() }
        }
      }
      .searchable(text: $search, prompt: "Search Models")
      .navigationTitle(title)
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
    }
    .presentationDetents([.medium, .large])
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
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  let box: ChatBox
  @State private var query = GalleryQuery()
  @State private var search = ""
  /// The attachment each item became, as a clip's is a frame of it.
  @State private var added: Set<Int> = []

  var body: some View {
    let list = session.list(query)
    NavigationStack {
      ScrollView {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 100, maximum: 160), spacing: 2)], spacing: 2) {
          ForEach(list.items) { item in
            GeometryReader { space in
              Button { toggle(item) } label: {
                MediaTile(item: item, size: space.size, selected: added.contains(item.id)).equatable()
              }
              .buttonStyle(.plain)
            }
            .aspectRatio(1, contentMode: .fit)
            .onAppear { list.reached(item.id) }
          }
        }
      }
      .overlay {
        if list.items.isEmpty {
          switch list.state {
          case .loading: ProgressView()
          case .failed(let message): LoadFailure(message: message) { await list.reload() }
          case .ready: ContentUnavailableView("Nothing Found", systemImage: "magnifyingglass")
          }
        }
      }
      .safeAreaInset(edge: .top) {
        Picker("Kind", selection: $query.kind) {
          Text("Images").tag(GalleryQuery.Kind.image)
          Text("Videos").tag(GalleryQuery.Kind.video)
        }
        .pickerStyle(.segmented).labelsHidden().padding(.horizontal).padding(.bottom, 6)
      }
      .searchable(text: $search, prompt: "Search Gallery")
      .navigationTitle("Attach Files")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        ToolbarItem(placement: .primaryAction) {
          Menu("View", systemImage: "line.3.horizontal.decrease") { options }.badge((query.view == .all ? 0 : 1) + (query.rating == nil ? 0 : 1))
        }
        ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
      }
      .onChange(of: query.sort) { if query.sort == .shuffle { query.seed = Int.random(in: 1..<1_000_000) } }
      .task(id: query) { await session.list(query).load() }
      .task(id: search) {
        guard search != query.search, (try? await Task.sleep(for: .milliseconds(250))) != nil else { return }
        query.search = search
      }
    }
    #if os(macOS)
      .frame(width: 640, height: 560)
    #endif
    .onAppear { added = Set(box.attachments.compactMap(\.source)) }
  }

  @ViewBuilder private var options: some View {
    // Best First is for looking through results, not finding one to use.
    Picker("Sort", systemImage: "arrow.up.arrow.down", selection: $query.sort) {
      ForEach(GalleryQuery.Sort.allCases.filter { $0 != .best }) { Text($0.title) }
    }
    .pickerStyle(.menu)
    Section {
      Picker("Rating", systemImage: "hand.thumbsup", selection: $query.rating) {
        Text("Any").tag(GalleryQuery.Rating?.none)
        ForEach(GalleryQuery.Rating.allCases) { Text($0.title).tag(GalleryQuery.Rating?.some($0)) }
      }
      .pickerStyle(.menu)
      Toggle("Uploads", systemImage: "square.and.arrow.down", isOn: Binding { query.view == .uploads } set: { query.view = $0 ? .uploads : .all })
    }
  }

  private func toggle(_ item: StoreMedia) {
    if added.remove(item.id) != nil {
      box.remove(item: item.id)
    } else {
      added.insert(item.id)
      box.attach(item)
    }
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
          ContentUnavailableView {
            Label("No Characters", systemImage: "person.crop.circle")
          } actions: {
            Button("New Character") { making = true }
          }
        }
      }
      .searchable(text: $search, prompt: "Search Characters")
      .navigationTitle("Characters")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        ToolbarItem(placement: .primaryAction) { Button("New Character", systemImage: "plus") { making = true } }
        ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
      }
    }
    // One made here joins the chat, while there is room.
    .sheet(isPresented: $making) {
      CharacterWizard(start: CharacterStart()) { made in if on.count < Self.most { kept = on + [made.id] } }.environment(session)
    }
    .presentationDetents([.medium, .large])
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
  @State private var text: String
  @FocusState private var focused: Bool

  init(title: String, hint: String, text: String, save: @escaping (String) -> Void) {
    (self.title, self.hint, self.save) = (title, hint, save)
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
        ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() } }
        ToolbarItem(placement: .confirmationAction) {
          Button("Save") {
            save(text.trimmingCharacters(in: .whitespacesAndNewlines))
            dismiss()
          }
          .disabled(text.utf8.count > Limits.maxChatInstructions)
        }
      }
    }
    #if os(macOS)
      .frame(width: 480, height: 420)
    #endif
  }
}
