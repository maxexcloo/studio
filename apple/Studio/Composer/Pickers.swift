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
  /// The often liked settings being named; without them, the draft's own are.
  @State private var keeping: LibraryLikedRecipe?
  @State private var notice: UndoNotice?
  /// How long each model usually takes, in words.
  @State private var times: [String: String] = [:]
  /// A recipe that can no longer run as saved, before its closest replacement stands in.
  @State private var replacing: LibraryRecipe?

  var body: some View {
    List {
      recipeRows
      likedRows
      ForEach(families, id: \.name) { family in
        Section(family.name) {
          ForEach(family.models) { model in
            Button { choose(model) } label: { ModelRow(model: model, time: times[model.id], chosen: model.id == composer.model?.id) }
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
          keeping = nil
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
      Button("Save") { if let keeping { keep(keeping, as: name.trimmed) } else { keep(as: name.trimmed) } }
        .disabled(name.trimmed.isEmpty || taken)
    } message: {
      Text(taken ? "Another recipe has that name." : "Keeps the model, LoRAs and settings.")
    }
    .alert("Use the Closest Replacement?", isPresented: $replacing.presence(), presenting: replacing) { recipe in
      Button("Cancel", role: .cancel) {}
      Button("Use Closest") { if let closest = recipe.closest { apply(closest.model, closest.settings) } }
    } message: { recipe in
      Text(recipe.gone ?? "")
    }
    .undoNotice($notice)
    .task { await read() }
    .task {
      let usual = (try? await session.send(API.getModelsTimes())) ?? [:]
      times = usual.filter { $0.value > 0 }.mapValues {
        "Usually " + Duration.milliseconds(max(1000, $0)).formatted(.units(allowed: [.hours, .minutes, .seconds], width: .narrow, maximumUnitCount: 2))
      }
    }
  }

  private var taken: Bool { recipes?.items.contains { $0.name.caseInsensitiveCompare(name.trimmed) == .orderedSame } == true }

  @ViewBuilder private var recipeRows: some View {
    let saved = (recipes?.items ?? []).filter { $0.kind == composer.kind.rawValue && matches($0.name) }
    if !saved.isEmpty {
      Section {
        ForEach(saved, id: \.name) { recipe in
          HStack(spacing: 16) {
            Button { if recipe.gone == nil { apply(recipe.model, recipe.settings) } else { replacing = recipe } } label: {
              VStack(alignment: .leading, spacing: 2) {
                Text(recipe.name)
                Text(recipe.gone ?? about(recipe.model, recipe.settings)).font(.footnote).foregroundStyle(.secondary)
              }
              .frame(maxWidth: .infinity, alignment: .leading)
              .contentShape(.rect)
            }
            .disabled(recipe.gone != nil && recipe.closest == nil)
            Button("Update \(recipe.name)", systemImage: "square.and.arrow.down") { update(recipe) }
              .help("Update With This Model & Settings")
              .disabled(composer.model == nil)
            Button("Delete \(recipe.name)", systemImage: "trash") { delete(recipe) }.help("Delete Recipe")
          }
          .labelStyle(.iconOnly)
          .swipeActions { Button("Delete", systemImage: "trash", role: .destructive) { delete(recipe) } }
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
          HStack(spacing: 16) {
            Button { apply(recipe.model, recipe.settings) } label: {
              VStack(alignment: .leading, spacing: 2) {
                Text(combination(recipe.model, recipe.settings))
                Text("Liked \(recipe.liked) of \(recipe.rated)").font(.footnote).foregroundStyle(.secondary)
              }
              .frame(maxWidth: .infinity, alignment: .leading)
              .contentShape(.rect)
            }
            .disabled(session.catalogue.model(recipe.model)?.runs != true)
            Button("Save as Recipe", systemImage: "bookmark") {
              name = String(combination(recipe.model, recipe.settings).prefix(60))
              keeping = recipe
              naming = true
            }
            .labelStyle(.iconOnly)
          }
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

  private func keep(_ liked: LibraryLikedRecipe, as name: String) {
    Task {
      await session.perform {
        try await session.keepRecipe(liked.settings, named: name, kind: liked.kind, model: liked.model)
        await read()
      }
    }
  }

  private func update(_ recipe: LibraryRecipe) {
    keep(as: recipe.name)
    notice = UndoNotice(text: "Recipe updated") { restore(recipe) }
  }

  private func restore(_ recipe: LibraryRecipe) {
    Task {
      await session.perform {
        try await session.keepRecipe(recipe.settings, named: recipe.name, kind: recipe.kind, model: recipe.model)
        await read()
      }
    }
  }

  private func delete(_ recipe: LibraryRecipe) {
    Task {
      await session.perform {
        _ = try await session.send(API.deleteLibraryRecipes(name: recipe.name))
        await read()
        notice = UndoNotice(text: "Recipe deleted") { restore(recipe) }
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
  let time: String?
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
    if let time { parts.append(time) }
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
    var parts = (record.pinned ? ["Pinned"] : []) + [Date(timeIntervalSince1970: Double(record.updatedAt) / 1000).formatted(.relative(presentation: .named))]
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
    Task {
      await composer.pinPrompt(negative: negative)
      await load()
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
