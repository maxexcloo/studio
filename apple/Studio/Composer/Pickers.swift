import StudioKit
import SwiftUI

/// The models that make the output chosen, by family, and the recipes saved for them.
struct ModelPicker: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  let composer: Composer

  @State private var search = ""
  @State private var recipes: LibraryRecipeList?
  /// Whether the recipes show Update and Delete rather than being chosen.
  @State private var editing = false
  @State private var naming = false
  @State private var name = ""
  /// A recipe that can no longer run as saved, before its closest replacement stands in.
  @State private var replacing: LibraryRecipe?

  var body: some View {
    List {
      recipeRows
      likedRows
      ForEach(families, id: \.name) { family in
        Section(family.name) {
          ForEach(family.models) { model in
            Button { choose(model) } label: { ModelRow(model: model, chosen: model.id == composer.model?.id) }
              .disabled(!model.runs)
          }
        }
      }
    }
    .buttonStyle(.plain)
    .overlay { if families.isEmpty, !search.isEmpty { ContentUnavailableView.search(text: search) } }
    .onChange(of: recipes?.items.isEmpty) { if $1 == true { editing = false } }
    .searchable(text: $search, prompt: "Search Models")
    .safeAreaInset(edge: .bottom) {
      NotReviewed(count: (session.catalogue.models[composer.kind] ?? []).count - composer.models.count, page: .models)
    }
    .navigationTitle("Model")
    .toolbar {
      ToolbarItem(placement: .primaryAction) {
        Button("Save as Recipe", systemImage: "bookmark") {
          let names = composer.draft.loras.filter(\.enabled).map { session.catalogue.loras[$0.name]?.name ?? $0.name }
          name = String(([composer.model?.name ?? ""] + names).joined(separator: " + ").prefix(60))
          naming = true
        }
        .help("Save the Model, LoRAs & Settings as a Recipe")
        .disabled(composer.model == nil)
      }
    }
    .alert("Save as Recipe", isPresented: $naming) {
      TextField("Name", text: $name)
      Button("Cancel", role: .cancel) {}
      Button("Save") { keep(as: name) }
    } message: {
      Text("Keeps the model, LoRAs and settings.")
    }
    .alert("Use the Closest Replacement?", isPresented: $replacing.presence(), presenting: replacing) { recipe in
      Button("Cancel", role: .cancel) {}
      Button("Use Closest") { if let closest = recipe.closest { apply(closest.model, closest.settings) } }
    } message: { recipe in
      Text(recipe.gone ?? "")
    }
    .task { await read() }
  }

  @ViewBuilder private var recipeRows: some View {
    let saved = (recipes?.items ?? []).filter { $0.kind == composer.kind.rawValue && matches($0.name) }
    if !saved.isEmpty {
      Section {
        ForEach(saved, id: \.name) { recipe in
          SavedRow(editing: editing, savable: composer.model != nil) {
            keep(as: recipe.name)
          } delete: {
            delete(recipe.name)
          } choose: { if recipe.gone == nil { apply(recipe.model, recipe.settings) } else { replacing = recipe }
          } words: {
            VStack(alignment: .leading, spacing: 2) {
              Text(recipe.name)
              Text(recipe.gone ?? about(recipe.model, recipe.settings)).font(.footnote).foregroundStyle(.secondary)
            }
          }
          .disabled(!editing && recipe.gone != nil && recipe.closest == nil)
          .swipeActions { Button("Delete", systemImage: "trash", role: .destructive) { delete(recipe.name) } }
          .swipeActions(edge: .leading) { Button("Update", systemImage: "square.and.arrow.down") { keep(as: recipe.name) }.tint(.accentColor) }
          .contextMenu {
            Button("Update With This Model & Settings", systemImage: "square.and.arrow.down") { keep(as: recipe.name) }.disabled(composer.model == nil)
            Button("Delete", systemImage: "trash", role: .destructive) { delete(recipe.name) }
          }
        }
      } header: {
        SavedHeading(title: "Recipes", editing: $editing)
      }
    }
  }

  @ViewBuilder private var likedRows: some View {
    let liked = search.isEmpty ? (recipes?.suggestions ?? []).filter { $0.kind == composer.kind.rawValue } : []
    if !liked.isEmpty {
      Section("Often Liked") {
        ForEach(Array(liked.enumerated()), id: \.offset) { _, recipe in
          Button { apply(recipe.model, recipe.settings) } label: {
            VStack(alignment: .leading, spacing: 2) {
              Text(combination(recipe.model, recipe.settings))
              Text("Liked \(recipe.liked) of \(recipe.rated)").font(.footnote).foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(.rect)
          }
          .disabled(session.catalogue.model(recipe.model)?.runs != true)
        }
      }
    }
  }

  private func combination(_ model: String, _ settings: StoreSettings) -> String {
    let loras = settings.loras.map { session.catalogue.loras[$0.name]?.name ?? $0.name }
    return ([session.catalogue.model(model)?.name ?? model] + loras).joined(separator: " + ")
  }

  private func matches(_ text: String) -> Bool { search.isEmpty || text.localizedCaseInsensitiveContains(search) }

  private var families: [(name: String, models: [MediaModel])] {
    Dictionary(grouping: composer.models.filter { matches($0.name) || matches($0.family) }, by: \.family)
      .map { (name: $0.key, models: $0.value.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }) }
      .sorted { ($0.name == "Cloud" ? 1 : 0, $0.name) < ($1.name == "Cloud" ? 1 : 0, $1.name) }
  }

  private func choose(_ model: MediaModel) {
    if model.id != composer.model?.id || composer.draft.model.isEmpty {
      var next = composer.draft
      if model.id != composer.model?.id { next.move(to: model) } else { next.model = model.id }
      composer.draft = next
    }
    dismiss()
  }

  private func about(_ model: String, _ settings: StoreSettings) -> String {
    let name = session.catalogue.model(model)?.name ?? model
    return settings.loras.isEmpty ? name : "\(name) · \(settings.loras.count) LoRA\(settings.loras.count == 1 ? "" : "s")"
  }

  /// Puts a recipe around the draft's own words and references.
  private func apply(_ model: String, _ settings: StoreSettings) {
    let now = composer.draft
    var next = Draft(settings: settings, prompt: now.prompt, model: model, kind: composer.kind)
    (next.references, next.media, next.mask, next.parent) = (now.references, now.media, now.mask, now.parent)
    if next.negative.isEmpty { next.negative = now.negative }
    (next.enhance, next.addOns) = (now.enhance, now.addOns)
    composer.replace(with: next, why: "Recipe applied")
    dismiss()
  }

  private func read() async { recipes = try? await session.send(API.getLibraryRecipes()) }

  private func keep(as name: String) {
    guard let model = composer.model else { return }
    Task {
      await session.perform {
        let request = composer.draft.request(on: model, count: composer.count, seconds: composer.draft.seconds)
        try await session.keepRecipe(request, named: name, kind: composer.kind.rawValue, model: model.id)
        await read()
      }
    }
  }

  private func delete(_ name: String) {
    Task {
      await session.perform {
        _ = try await session.send(API.deleteLibraryRecipes(name: name))
        await read()
      }
    }
  }
}

/// For administrators, how many a chooser leaves out until they are reviewed, opening Studio's list of them.
struct NotReviewed: View {
  @Environment(Session.self) private var session
  let count: Int
  let page: WebPage

  var body: some View {
    if session.administrator, count > 0 {
      NavigationLink("\(count) Not Reviewed") { StudioWebView(page: page, query: [URLQueryItem(name: "reviewed", value: "no")]) }
        .buttonStyle(.glass)
        .font(.subheadline)
        .padding(.bottom, 8)
    }
  }
}

/// A recipe or stack to choose, or while its list is edited, to update with what the draft holds or delete.
private struct SavedRow<Words: View>: View {
  let editing: Bool
  /// Whether the draft has anything to update it with.
  let savable: Bool
  let update: () -> Void
  let delete: () -> Void
  let choose: () -> Void
  @ViewBuilder let words: Words

  var body: some View {
    if editing {
      VStack(alignment: .leading, spacing: 8) {
        words
        HStack(spacing: 8) {
          Button("Update", systemImage: "square.and.arrow.down", action: update).disabled(!savable)
          Button("Delete", systemImage: "trash", role: .destructive, action: delete)
        }
        .buttonStyle(.bordered)
        .controlSize(.small)
      }
    } else {
      Button(action: choose) { words.frame(maxWidth: .infinity, alignment: .leading).contentShape(.rect) }
    }
  }
}

private struct SavedHeading: View {
  let title: String
  @Binding var editing: Bool

  var body: some View {
    HStack {
      Text(title)
      Spacer()
      Button(editing ? "Done" : "Edit") { withAnimation { editing.toggle() } }
        .buttonStyle(.borderless)
        .font(.subheadline)
        .accessibilityLabel(editing ? "Finish Editing \(title)" : "Edit \(title)")
    }
  }
}

private struct ModelRow: View {
  let model: MediaModel
  let chosen: Bool

  var body: some View {
    HStack(spacing: 10) {
      Circle().fill(colour).frame(width: 8, height: 8).accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 2) {
        Text(model.name)
        Text(about).font(.footnote).foregroundStyle(.secondary)
      }
      Spacer()
      if chosen { Image(systemName: "checkmark").foregroundStyle(.tint).fontWeight(.semibold) }
    }
    .contentShape(.rect)
    .opacity(model.runs ? 1 : 0.5)
    .accessibilityElement(children: .combine)
    .accessibilityAddTraits(chosen ? .isSelected : [])
  }

  private var about: String {
    var parts = [model.cloud ? "Cloud" : model.statusName]
    if model.caps.kind == "image", model.caps.edit == true { parts.append("Edits") }
    if model.caps.loras == true { parts.append("LoRAs") }
    if model.caps.kind == "video", model.caps.audio == true { parts.append("Sound") }
    return parts.joined(separator: " · ")
  }

  private var colour: Color {
    switch model.status {
    case .ready: .green
    case .loads, .loading: .yellow
    case .failed: .red
    case .offline: .gray
    }
  }
}

/// Prompts sent before: search, pin, forget, and any one put back in the draft.
struct RecentPrompts: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  let composer: Composer
  let negative: Bool

  @State private var search = ""
  @State private var prompts: [StorePromptRecord]?
  @State private var failure: String?
  @State private var clearing = false

  private var field: String { negative ? "negative" : "prompt" }

  var body: some View {
    List {
      if !earlier.isEmpty {
        Section("Earlier Drafts") {
          ForEach(earlier, id: \.self) { draft in
            Button {
              composer.swap(draft)
              dismiss()
            } label: {
              VStack(alignment: .leading, spacing: 4) {
                Text(draft.prompt).lineLimit(3)
                if let model = session.catalogue.model(draft.model) { Text(model.name).font(.footnote).foregroundStyle(.secondary) }
              }
              .frame(maxWidth: .infinity, alignment: .leading)
              .contentShape(.rect)
            }
            .buttonStyle(.plain)
          }
        }
      }
      Section(earlier.isEmpty || prompts?.isEmpty != false ? "" : "Recent Prompts") {
        ForEach(prompts ?? [], id: \.id) { record in
          Button { use(record) } label: {
            HStack(alignment: .firstTextBaseline) {
              VStack(alignment: .leading, spacing: 4) {
                Text(record.prompt).lineLimit(4)
                Text(about(record)).font(.footnote).foregroundStyle(.secondary)
              }
              Spacer(minLength: 12)
              Button(record.pinned ? "Unpin" : "Pin", systemImage: record.pinned ? "pin.fill" : "pin") { pin(record) }
                .labelStyle(.iconOnly)
                .buttonStyle(.borderless)
            }
            .contentShape(.rect)
          }
          .buttonStyle(.plain)
          .swipeActions { Button("Forget", systemImage: "trash", role: .destructive) { forget(record) } }
          .contextMenu {
            Button("Copy", systemImage: "doc.on.doc") { copy(record.prompt) }
            Button("Forget", systemImage: "trash", role: .destructive) { forget(record) }
          }
        }
      }
    }
    .overlay {
      if let failure {
        LoadFailure(message: failure, retry: load)
      } else if prompts == nil {
        ProgressView()
      } else if prompts?.isEmpty == true, earlier.isEmpty {
        if search.isEmpty { ContentUnavailableView("No Recent Prompts", systemImage: "clock") } else { ContentUnavailableView.search(text: search) }
      }
    }
    .searchable(text: $search, prompt: "Search Recent Prompts")
    .navigationTitle(negative ? "Recent Negative Prompts" : "Recent")
    .toolbar {
      ToolbarItemGroup(placement: .primaryAction) {
        Button("Pin Current", systemImage: "pin") { pinCurrent() }
          .disabled((negative ? composer.draft.negative : composer.draft.prompt).isEmpty)
          .help("Pin the Prompt You're Writing")
        Button("Clear All", systemImage: "trash") { clearing = true }.disabled(!(prompts ?? []).contains { !$0.pinned })
      }
    }
    .confirmationDialog("Clear Recent", isPresented: $clearing, titleVisibility: .visible) {
      Button("Clear All", role: .destructive) { clear() }
    } message: {
      Text("Forgets every prompt that isn't pinned.")
    }
    .task(id: search) {
      if !search.isEmpty { guard (try? await Task.sleep(for: .milliseconds(200))) != nil else { return } }
      await load()
    }
  }

  private var earlier: [Draft] {
    negative ? [] : composer.earlier.filter { search.isEmpty || $0.prompt.localizedCaseInsensitiveContains(search) }
  }

  private func about(_ record: StorePromptRecord) -> String {
    var parts = [Date(timeIntervalSince1970: Double(record.updatedAt) / 1000).formatted(.relative(presentation: .named))]
    if record.uses > 1 { parts.append("\(record.uses) times") }
    return parts.joined(separator: " · ")
  }

  private func load() async {
    do {
      prompts = try await session.send(API.getPrompts(field: field, kind: composer.kind.rawValue, q: search.isEmpty ? nil : search))
      failure = nil
    } catch is CancellationError {
    } catch { failure = error.localizedDescription }
  }

  private func use(_ record: StorePromptRecord) {
    var next = composer.draft
    if negative { next.negative = record.prompt } else { next.prompt = record.prompt }
    composer.replace(with: next, why: "From Recent")
    dismiss()
  }

  private func pin(_ record: StorePromptRecord) {
    change { _ = try await session.send(API.patchPrompts(id: record.id, body: HttpapiPromptPinInput(pinned: !record.pinned))) }
  }

  private func pinCurrent() {
    let text = negative ? composer.draft.negative : composer.draft.prompt
    change {
      _ = try await session.send(API.postPrompts(field: field, kind: composer.kind.rawValue, body: HttpapiPromptLikeInput(prompt: text)))
    }
  }

  private func forget(_ record: StorePromptRecord) {
    prompts?.removeAll { $0.id == record.id }
    change { _ = try await session.send(API.deletePrompts(id: record.id)) }
  }

  private func clear() {
    prompts?.removeAll { !$0.pinned }
    change { _ = try await session.send(API.deletePrompts(field: field, kind: composer.kind.rawValue)) }
  }

  private func change(_ work: @escaping () async throws -> Void) {
    Task {
      await session.perform(work)
      await load()
    }
  }
}

/// The LoRAs the model takes, each ticked while it is in the draft, and stacks of several.
struct LoraPicker: View {
  @Environment(Session.self) private var session
  /// Combinations the account likes most, besides those it saved.
  @State private var liked: [LibraryLikedStack] = []
  @Environment(\.dismiss) private var dismiss
  let composer: Composer

  @State private var search = ""
  @State private var ids: [String]?
  /// Whether the stacks show Update and Delete rather than being chosen.
  @State private var editing = false
  @State private var failure: String?
  @State private var naming = false
  @State private var name = ""

  var body: some View {
    let shown = shown
    List {
      if search.isEmpty, !stacks.isEmpty {
        Section {
          ForEach(stacks, id: \.name) { stack in
            SavedRow(editing: editing, savable: !on.isEmpty) {
              keep(as: stack.name)
            } delete: {
              save(stacks.filter { $0.name != stack.name })
            } choose: {
              apply(stack.loras)
            } words: {
              VStack(alignment: .leading, spacing: 2) {
                Text(stack.name)
                Text(stack.loras.map { session.catalogue.loras[$0.name]?.name ?? $0.name }.joined(separator: ", "))
                  .font(.footnote).foregroundStyle(.secondary).lineLimit(1)
              }
            }
            .swipeActions { Button("Delete", systemImage: "trash", role: .destructive) { save(stacks.filter { $0.name != stack.name }) } }
            .contextMenu {
              Button("Update With the LoRAs That Are On", systemImage: "square.and.arrow.down") { keep(as: stack.name) }.disabled(on.isEmpty)
              Button("Delete", systemImage: "trash", role: .destructive) { save(stacks.filter { $0.name != stack.name }) } }
          }
        } header: {
          SavedHeading(title: "Stacks", editing: $editing)
        }
      }
      if search.isEmpty, !oftenLiked.isEmpty {
        Section("Often Liked") {
          ForEach(Array(oftenLiked.enumerated()), id: \.offset) { _, stack in
            Button { apply(stack.loras) } label: {
              VStack(alignment: .leading, spacing: 2) {
                Text(stack.loras.map { session.catalogue.loras[$0.name]?.name ?? $0.name }.joined(separator: " + "))
                Text("Liked \(stack.liked) times").font(.footnote).foregroundStyle(.secondary)
              }
              .frame(maxWidth: .infinity, alignment: .leading)
              .contentShape(.rect)
            }
          }
        }
      }
      Section(stacks.isEmpty && oftenLiked.isEmpty ? "" : "LoRAs") {
        ForEach(shown) { lora in
          let on = composer.draft.loras.contains { $0.name == lora.id }
          Button { toggle(lora) } label: {
            HStack {
              VStack(alignment: .leading, spacing: 2) {
                Text(lora.name)
                if !lora.summary.isEmpty { Text(lora.summary).font(.footnote).foregroundStyle(.secondary).lineLimit(2) }
              }
              Spacer()
              Image(systemName: on ? "checkmark.circle.fill" : "circle")
                .foregroundStyle(on ? AnyShapeStyle(.tint) : AnyShapeStyle(.tertiary))
                .font(.title3)
            }
            .contentShape(.rect)
          }
          .disabled(!on && composer.draft.loras.filter(\.enabled).count >= Composer.mostLoras)
          .accessibilityAddTraits(on ? .isSelected : [])
        }
      }
    }
    .buttonStyle(.plain)
    .overlay {
      if let failure {
        LoadFailure(message: failure, retry: load)
      } else if ids == nil {
        ProgressView()
      } else if shown.isEmpty {
        if search.isEmpty { ContentUnavailableView("No LoRAs Fit This Model", systemImage: "square.stack.3d.up") } else { ContentUnavailableView.search(text: search) }
      }
    }
    .onChange(of: stacks.isEmpty) { if $1 { editing = false } }
    .searchable(text: $search, prompt: "Search LoRAs")
    .safeAreaInset(edge: .bottom) {
      NotReviewed(count: session.catalogue.unreviewed(among: ids, keeping: Set(composer.draft.loras.map(\.name))), page: .loras)
    }
    .navigationTitle("LoRAs")
    .toolbar {
      ToolbarItem(placement: .primaryAction) {
        if session.catalogue.writes, !composer.draft.prompt.isEmpty {
          Button("Suggest LoRAs", systemImage: "sparkles") { composer.suggestLoras() }
            .disabled(composer.busy != nil)
            .help("Suggest LoRAs for the Prompt")
        }
      }
      ToolbarItem(placement: .primaryAction) {
        Button("Save Stack", systemImage: "bookmark") {
          name = String(on.map { session.catalogue.loras[$0.name]?.name ?? $0.name }.joined(separator: " + ").prefix(60))
          naming = true
        }
        .disabled(on.isEmpty)
        .help("Save the LoRAs That Are On as a Stack")
      }
    }
    .alert("Save Stack", isPresented: $naming) {
      TextField("Name", text: $name)
      Button("Cancel", role: .cancel) {}
      Button("Save") { keep(as: name) }
    } message: {
      Text("Keeps the LoRAs that are on, with their strengths.")
    }
    .task { await load() }
  }

  /// Those the model takes in part or whole.
  private var oftenLiked: [LibraryLikedStack] { liked.filter { stack in stack.loras.contains { ids?.contains($0.name) == true } } }

  private var on: [Draft.Lora] { composer.draft.loras.filter(\.enabled) }
  private var stacks: [StoreLoRAStack] {
    (session.catalogue.preferences?.loraStacks ?? []).sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
  }

  private var shown: [LoraInfo] {
    (ids ?? []).map { session.catalogue.loras[$0] ?? LoraInfo(unrecorded: $0) }
      .filter { lora in
        (!lora.hidden && !lora.unreviewed || composer.draft.loras.contains { $0.name == lora.id })
          && (search.isEmpty || lora.name.localizedCaseInsensitiveContains(search) || lora.summary.localizedCaseInsensitiveContains(search))
      }
      .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
  }

  private func load() async {
    guard let model = composer.model else { return }
    do {
      ids = try await session.catalogue.loras(for: model.id)
      failure = nil
      let known = Set(stacks.map { Set($0.loras.map(\.name)) })
      liked = ((try? await session.send(API.getLibraryLorasUsage()))?.stacks ?? []).filter { !known.contains(Set($0.loras.map(\.name))) }
    } catch is CancellationError {
    } catch { failure = error.localizedDescription }
  }

  private func toggle(_ lora: LoraInfo) {
    if composer.draft.loras.contains(where: { $0.name == lora.id }) {
      composer.draft.loras.removeAll { $0.name == lora.id }
    } else {
      composer.draft.loras.append(Draft.Lora(name: lora.id, strength: lora.strength))
    }
  }

  private func keep(as name: String) {
    let new = StoreLoRAStackInput(loras: on.map { StoreLoRAInput(name: $0.name, strength: $0.strength, triggers: $0.triggers) }, name: name)
    session.catalogue.save(StorePreferencesInput(loraStacks: inputs(stacks.filter { $0.name != name }) + [new]))
  }

  private func apply(_ loras: [StoreLoRA]) {
    var next = composer.draft
    next.loras = loras.map { Draft.Lora(name: $0.name, strength: $0.strength, triggers: $0.triggers.isEmpty ? nil : $0.triggers) }
    composer.replace(with: next, why: "LoRAs replaced")
    dismiss()
  }

  private func inputs(_ stacks: [StoreLoRAStack]) -> [StoreLoRAStackInput] {
    stacks.map { stack in
      StoreLoRAStackInput(loras: stack.loras.map { StoreLoRAInput(name: $0.name, strength: $0.strength, triggers: $0.triggers) }, name: stack.name)
    }
  }

  private func save(_ stacks: [StoreLoRAStack]) { session.catalogue.save(StorePreferencesInput(loraStacks: inputs(stacks))) }
}

/// The account's characters, each putting its words and pictures in the draft.
struct CharacterChooser: View {
  @Environment(Session.self) private var session
  let composer: Composer

  @State private var characters: [StoreCharacter]?
  @State private var failure: String?
  @State private var search = ""
  @State private var making = false

  private var shown: [StoreCharacter] {
    (characters ?? []).filter { search.isEmpty || $0.name.localizedStandardContains(search) }
  }

  private var held: [StoreCharacter] { (characters ?? []).filter(composer.holds) }

  var body: some View {
    let held = held
    let full = held.count >= CharacterPicker.most
    ScrollView {
      LazyVGrid(columns: [GridItem(.adaptive(minimum: 110), spacing: 12)], spacing: 16) {
        ForEach(shown, id: \.id) { character in
          let on = composer.holds(character)
          Button { composer.toggle(character) } label: {
            VStack(spacing: 6) {
              Group {
                if let picture = character.face ?? character.body ?? character.turnaround {
                  MediaImage(id: picture, size: CGSize(width: 104, height: 104))
                } else {
                  Image(systemName: "person.crop.square").font(.largeTitle).foregroundStyle(.secondary)
                    .frame(width: 104, height: 104).background(.quaternary)
                }
              }
              .clipShape(.rect(cornerRadius: 14))
              .overlay(alignment: .bottomTrailing) {
                if on { Image(systemName: "checkmark.circle.fill").symbolRenderingMode(.palette).foregroundStyle(.white, .tint).font(.title3).padding(6) }
              }
              Text(character.name).font(.subheadline).lineLimit(1)
            }
          }
          .buttonStyle(.plain)
          .disabled(full && !on)
          .opacity(full && !on ? 0.4 : 1)
          .accessibilityAddTraits(on ? .isSelected : [])
        }
      }
      .padding(16)
      VStack(alignment: .leading, spacing: 16) {
        if composer.pictureSlots.isEmpty {
          if composer.model != nil {
            Text("\(composer.caps?.choosesReferences == true ? "With frames, this" : "This") model uses their description, not their pictures.")
              .font(.footnote).foregroundStyle(.secondary)
          }
        } else {
          ForEach(held, id: \.id, content: pictures)
        }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding([.horizontal, .bottom], 16)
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
    .navigationTitle("Characters")
    .toolbar { ToolbarItem(placement: .primaryAction) { Button("New Character", systemImage: "plus") { making = true } } }
    // One made here joins the draft.
    .sheet(isPresented: $making) {
      CharacterWizard(start: CharacterStart()) { made in
        if held.count < CharacterPicker.most, !composer.holds(made) { composer.toggle(made) }
        Task { await load() }
      }
      .readableSheet().environment(session).environment(session.router)
    }
    .task { await load() }
  }

  /// Which of a chosen character's pictures go with the draft, while the model has room.
  @ViewBuilder private func pictures(_ character: StoreCharacter) -> some View {
    let roles = CharacterRole.allCases.filter { character.picture($0) != nil }
    let sent = composer.pictureSlots.compactMap { composer.draft.reference($0)?.item }
    if !roles.isEmpty {
      VStack(alignment: .leading, spacing: 8) {
        Text("\(character.name) Pictures").font(.subheadline.weight(.medium))
        Flow(spacing: 8) {
          ForEach(roles) { role in
            let id = character.picture(role)!
            let on = sent.contains(id)
            Toggle(role.title, isOn: Binding { on } set: { _ in composer.toggle(picture: id) })
              .toggleStyle(.button)
              .buttonBorderShape(.capsule)
              .disabled(!on && sent.count >= composer.pictureSlots.count)
          }
        }
      }
    }
  }

  private func load() async {
    do {
      characters = try await session.send(API.getCharacters())
      failure = nil
    } catch is CancellationError {
    } catch { failure = error.localizedDescription }
  }
}

/// Ideas for an empty prompt, or changes for a written one.
struct SuggestionPicker: View {
  @Environment(\.dismiss) private var dismiss
  let composer: Composer

  @State private var list: [(label: String, brief: String, text: String)]?
  @State private var failure: String?
  @State private var fresh = false

  var body: some View {
    let writing = composer.draft.prompt.isEmpty
    List {
      ForEach(list ?? [], id: \.label) { idea in
        Button {
          if writing {
            composer.draft.prompt = idea.text
          } else {
            composer.change(idea.text)
          }
          dismiss()
        } label: {
          VStack(alignment: .leading, spacing: 2) {
            Text(idea.label)
            if !idea.brief.isEmpty { Text(idea.brief).font(.footnote).foregroundStyle(.secondary) }
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          .contentShape(.rect)
        }
        .buttonStyle(.plain)
      }
    }
    .overlay {
      if let failure {
        LoadFailure(message: failure) { await load([]) }
      } else if list == nil {
        ProgressView(writing ? "Finding ideas…" : "Thinking of changes…")
      } else if list?.isEmpty == true {
        ContentUnavailableView("No Suggestions", systemImage: "lightbulb")
      }
    }
    .navigationTitle(writing ? "Ideas" : "Suggestions")
    .toolbar {
      ToolbarItem(placement: .primaryAction) {
        AsyncButton {
          let offered = list?.map(\.label) ?? []
          list = nil
          await load(offered)
        } label: {
          Label("Refresh", systemImage: "arrow.clockwise")
        }
        .disabled(list == nil && failure == nil)
      }
    }
    .task { if list == nil { await load([]) } }
  }

  private func load(_ offered: [String]) async {
    do {
      failure = nil
      list = try await composer.suggestions(besides: offered)
    } catch is CancellationError {
    } catch { failure = error.localizedDescription }
  }
}

extension Session {
  /// Saves settings as a recipe, without what was one run's own.
  func keepRecipe(_ settings: some Encodable, named name: String, kind: String, model: String) async throws {
    var fields = try JSONDecoder().decode([String: JSONValue].self, from: JSONEncoder().encode(settings))
    for name in [
      "count", "enhance", "enhanceAddOns", "mask", "prompt", "references", "seed", "served", "speed", "upscaleAfter", "upscaleModel",
      "upscaleSize",
    ] { fields[name] = nil }
    let settings = try JSONDecoder().decode(StoreSettingsInput.self, from: JSONEncoder().encode(fields))
    _ = try await send(API.putLibraryRecipes(body: StoreRecipeInput(kind: kind, model: model, name: name, settings: settings)))
  }
}
