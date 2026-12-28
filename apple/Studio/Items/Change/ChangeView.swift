import StudioKit
import SwiftUI

/// Edit, Animate and Recreate in one half-height sheet: say what to change, or pick a suggestion or a
/// template, with the settings it runs with below and Create one tap away.
struct ChangeView: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  let ids: [Int]
  let mode: ChangeMode

  @State private var changing: Changing?

  var body: some View {
    NavigationStack {
      if let changing {
        ChangeForm(changing: changing)
      } else {
        ProgressView()
          .frame(maxWidth: .infinity, maxHeight: .infinity)
          .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark", role: .close) { dismiss() } } }
      }
    }
    .task {
      guard changing == nil else { return }
      var items: [StoreMedia] = []
      let read = await session.perform { for id in ids { items.append(try await session.send(API.getMedia(id: id))) } }
      guard read, !items.isEmpty else { return dismiss() }
      changing = Changing(items: items, mode: mode, session: session)
    }
    #if os(iOS)
      .presentationDetents([.medium, .large])
    #else
      .frame(width: 480, height: 600)
    #endif
  }
}

private struct ChangeForm: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.dismiss) private var dismiss
  @Bindable var changing: Changing

  @FocusState private var writing: Bool
  @State private var reviewing = false
  @State private var guiding = false
  @State private var guide = ""

  var body: some View {
    let words = changing.words.trimmingCharacters(in: .whitespacesAndNewlines)
    Form {
      if changing.changes { field }
      if changing.mode == .recreate { RunSection(changing: changing, done: dismiss.callAsFunction, open: open) }
      if changing.mode == .edit, changing.kind == "video" { ClipSection(changing: changing, done: dismiss.callAsFunction) }
      if changing.suggests { suggestions }
      templates
      ChangeSettings(changing: changing)
      if changing.alone {
        elsewhere
      } else if changing.mode == .edit, changing.kind == "image", changing.items.count <= 8 {
        Section { row("Edit Together in Create", "square.stack") { open(together) } }
      }
    }
    .formStyle(.grouped)
    .scrollDismissesKeyboard(.interactively)
    .safeAreaBar(edge: .bottom) {
      if changing.changes {
        HStack(spacing: 12) {
          if changing.alone {
            Button { open(start) } label: { Text("Open in Create").frame(maxWidth: .infinity) }.buttonStyle(.glass)
          }
          Button { run(.words(words)) } label: {
            Text(changing.mode.title(for: changing.kind)).frame(maxWidth: .infinity)
          }
          .prominent()
          .disabled(words.isEmpty)
          .keyboardShortcut(.return, modifiers: .command)
        }
        .controlSize(.large)
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
      }
    }
    #if os(iOS)
      .navigationBarTitleDisplayMode(.inline)
    #endif
    .navigationTitle(changing.alone ? changing.mode.title(for: changing.kind) : "\(changing.items.count) Items")
    .toolbar {
      ToolbarItem(placement: .cancellationAction) { Button("Close", systemImage: "xmark", role: .close) { dismiss() } }
      if changing.modes.count > 1 {
        ToolbarItem(placement: .principal) {
          Picker("Change", selection: $changing.mode) {
            ForEach(changing.modes) { Text($0.title(for: changing.kind)).tag($0) }
          }
          .pickerStyle(.segmented)
          .fixedSize()
        }
      }
    }
    .navigationDestination(isPresented: $reviewing) { ProposalView(changing: changing, done: dismiss.callAsFunction) }
    .onChange(of: reviewing) { if !reviewing { changing.stop() } }
    // With nothing written, it goes back to the words asked with.
    .onChange(of: changing.proposing) { if !changing.proposing, changing.proposals.isEmpty { reviewing = false } }
    .task(id: changing.mode) { await changing.suggest() }
    .onStudioEvent(changing.receive)
    .alert("Guide Suggestions & Runs", isPresented: $guiding) {
      TextField("Mood, action, style or direction", text: $guide, axis: .vertical)
      Button("Cancel", role: .cancel) {}
      Button("Apply") {
        changing.guide = guide
        Task { await changing.suggest() }
      }
    } message: {
      Text("Steers this item's suggestions, edits and motion.")
    }
  }

  private var field: some View {
    Section {
      HStack(alignment: .top, spacing: 12) {
        MediaImage(id: changing.first.shown.id, hash: changing.first.thumbhash, size: CGSize(width: 52, height: 52))
          .clipShape(.rect(cornerRadius: 10))
          .accessibilityHidden(true)
        TextField("Change", text: $changing.words, prompt: Text(hint), axis: .vertical)
          .labelsHidden()
          .lineLimit(2...8)
          .accessibilityLabel("Change")
          .accessibilityIdentifier("change")
          .focused($writing)
      }
    }
  }

  private var hint: String {
    switch changing.mode {
    case .edit: "Make it night, keep the framing"
    case .animate: changing.kind == "video" ? "What happens next" : "What should happen, like “she sets the cup down”"
    case .recreate: "What to change this time"
    }
  }

  private var suggestions: some View {
    Section {
      let ideas = changing.ideas[changing.mode]
      let list = changing.list(changing.mode)
      if list.isEmpty {
        if ideas?.writing != false {
          HStack(spacing: 10) {
            ProgressView().controlSize(.small)
            Text("Thinking of changes…").foregroundStyle(.secondary)
          }
        } else {
          Text(ideas?.failed == true ? "Suggestions couldn't be written." : "No Suggestions").foregroundStyle(.secondary)
        }
      }
      ForEach(list, id: \.label) { idea in
        ChoiceRow(title: idea.label, detail: idea.brief ?? "") { run(.words(idea.request)) }
      }
      .disabled(ideas?.writing == true)
    } header: {
      HStack(spacing: 18) {
        Text("Suggestions").textCase(nil)
        Spacer()
        Button(changing.guide.isEmpty ? "Guide" : "Guided", systemImage: changing.guide.isEmpty ? "signpost.right" : "signpost.right.fill") {
          guide = changing.guide
          guiding = true
        }
        Button("Refresh", systemImage: "arrow.clockwise") { Task { await changing.refresh() } }
          .disabled(changing.ideas[changing.mode]?.writing == true)
      }
      .font(.subheadline)
      .buttonStyle(.borderless)
    }
  }

  @ViewBuilder private var templates: some View {
    let groups = changing.templates
    if !groups.isEmpty {
      Section {
        ForEach(groups, id: \.group) { group in
          if group.group.isEmpty {
            ForEach(group.list, id: \.id) { template in
              ChoiceRow(title: template.name, detail: template.description) { run(.template(template)) }
            }
          } else {
            Menu {
              ForEach(group.list, id: \.id) { template in
                Button {
                  run(.template(template))
                } label: {
                  Text(template.name)
                  if !template.description.isEmpty { Text(template.description) }
                }
              }
            } label: {
              HStack {
                Text(group.group).foregroundStyle(Color.primary)
                Spacer()
                Image(systemName: "chevron.up.chevron.down").font(.footnote).foregroundStyle(.secondary)
              }
              .contentShape(.rect)
            }
            .menuOrder(.fixed)
            .buttonStyle(.plain)
          }
        }
      } header: {
        Text("Templates").textCase(nil)
      }
    }
  }

  @ViewBuilder private var elsewhere: some View {
    let item = changing.first
    if changing.mode == .edit {
      Section {
        if item.kind == "image", changing.editors.contains(where: { $0.caps.inpaint == true && $0.runs }) {
          row("Paint Mask…", "paintbrush.pointed") { open(.mask(item.id)) }
        }
        if item.kind == "image", !item.prompt.isEmpty {
          row("Continue in Iterate", "arrow.trianglehead.2.clockwise") {
            dismiss()
            router.open(.trail(Trail.fresh(from: item.id)))
          }
        }
        row("Use as a Reference in Create", "photo.badge.plus") { open(.reference(item.id)) }
        if !changing.changes { row("Open in Create", "sparkles") { open(start) } }
      }
    } else if changing.mode == .recreate {
      Section {
        if item.kind == "image", !item.prompt.isEmpty, session.has(plugin: "compare") {
          row("Compare…", "rectangle.split.2x1") {
            router.sheet = .comparison(.draft(Draft(settings: item.settings, prompt: item.prompt, model: item.model, kind: .image)))
          }
        }
        if !item.model.isEmpty { SaveRecipeButton(item: item) }
        if !item.settings.loras.isEmpty { row("Use Its LoRAs in Create", "square.stack.3d.up") { open(.loras(item.id)) } }
        if !changing.changes, item.kind != "audio" || !item.prompt.isEmpty { row("Open in Create", "sparkles") { open(start) } }
      }
    }
  }

  private func row(_ title: String, _ symbol: String, _ act: @escaping () -> Void) -> some View {
    Button(action: act) {
      Label(title, systemImage: symbol).frame(maxWidth: .infinity, alignment: .leading).contentShape(.rect)
    }
    .buttonStyle(.plain)
  }

  /// Create on the same item, with what was written here.
  private var start: ComposerStart {
    let id = changing.first.id
    return switch changing.mode {
    case .edit: .edit(id, saying: changing.words)
    case .animate: .animate(id, saying: changing.words)
    case .recreate: .recreate(id)
    }
  }

  /// Create with every item as a reference of one picture.
  private var together: ComposerStart {
    var draft = Draft()
    draft.prompt = changing.words
    draft.references = changing.items.enumerated().map { Draft.Reference(item: $1.id, role: .reference, index: $0) }
    return .draft(.image, draft)
  }

  private func open(_ start: ComposerStart) { router.sheet = .composer(start) }

  private func run(_ ask: Changing.Ask) {
    writing = false
    if changing.run(ask) { dismiss() } else { reviewing = true }
  }
}

/// A row that runs what it names.
private struct ChoiceRow: View {
  let title: String
  let detail: String
  let choose: () -> Void

  var body: some View {
    Button(action: choose) {
      VStack(alignment: .leading, spacing: 2) {
        Text(title)
        if !detail.isEmpty { Text(detail).font(.footnote).foregroundStyle(.secondary) }
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
  }
}

/// Keeps an item's model, LoRAs and settings as a recipe.
private struct SaveRecipeButton: View {
  @Environment(Session.self) private var session
  let item: StoreMedia

  @State private var naming = false
  @State private var name = ""

  var body: some View {
    Button {
      let catalogue = session.catalogue
      let names = [catalogue.model(item.model)?.name ?? item.model] + item.settings.loras.map { catalogue.loras[$0.name]?.name ?? $0.name }
      name = String(names.joined(separator: " + ").prefix(60))
      naming = true
    } label: {
      Label("Save as Recipe…", systemImage: "bookmark").frame(maxWidth: .infinity, alignment: .leading).contentShape(.rect)
    }
    .buttonStyle(.plain)
    .alert("Save as Recipe", isPresented: $naming) {
      TextField("Name", text: $name)
      Button("Cancel", role: .cancel) {}
      Button("Save") {
        Task {
          await session.perform {
            try await session.keepRecipe(item.settings, named: name, kind: item.kind, model: item.model)
            session.mention("Recipe Saved")
          }
        }
      }
    }
  }
}

/// The runs Recreate makes without a change.
private struct RunSection: View {
  @Environment(Session.self) private var session
  @Bindable var changing: Changing
  let done: () -> Void
  let open: (ComposerStart) -> Void

  @State private var recipes: [LibraryRecipe] = []
  @State private var keepsSeed = Changing.keepsSeed
  @State private var variations = Changing.variations
  @State private var choosing: Choosing?

  var body: some View {
    if changing.describes {
      Section {
        describe("Image", "photo", .image)
        if !changing.movers.isEmpty { describe("Video", "film", .video) }
        if changing.proposing {
          HStack(spacing: 10) {
            ProgressView().controlSize(.small)
            Text("Writing a prompt…").foregroundStyle(.secondary)
          }
        }
      } header: {
        Text("Recreate With AI").textCase(nil)
      } footer: {
        Text("Studio has no prompt for this, so the assistant writes one from what it shows.")
      }
    }
    if changing.items.contains(where: { !$0.prompt.isEmpty }) {
      Section {
        split("Run Again", "shuffle", detail: "The same prompt and settings", runs: changing.runsAsItIs) { changing.again(on: $0) }
        if changing.writes, changing.kind != "audio" {
          split("More Like This", "sparkles", detail: "\(variations) variations of its prompt", runs: true) { changing.more(on: $0) }
        }
        if !recipes.isEmpty {
          Menu {
            ForEach(recipes, id: \.name) { recipe in
              Button {
                changing.run(with: recipe)
                done()
              } label: {
                Text(recipe.name)
                if let gone = recipe.gone { Text(gone) }
              }
              .disabled(recipe.gone != nil && recipe.closest == nil)
            }
          } label: {
            HStack {
              Label("Run With Recipe", systemImage: "bookmark").foregroundStyle(Color.primary)
              Spacer()
              Image(systemName: "chevron.up.chevron.down").font(.footnote).foregroundStyle(.secondary)
            }
            .contentShape(.rect)
          }
          .menuOrder(.fixed)
          .buttonStyle(.plain)
        }
        if changing.kind == "image" {
          Stepper(value: $changing.count, in: 1...100) { LabeledContent("Count", value: changing.count.formatted()) }
        }
        if changing.items.contains(where: { ($0.settings.seed ?? 0) != 0 }) {
          Toggle("Same Seed", isOn: $keepsSeed).onChange(of: keepsSeed) { Changing.keepsSeed = keepsSeed }
        }
        if changing.writes, changing.kind != "audio" {
          Picker("Variations", selection: $variations) { ForEach(1...4, id: \.self) { Text("\($0)").tag($0) } }
            .onChange(of: variations) { Changing.variations = variations }
        }
      }
      .sheet(item: $choosing) { choosing in
        ModelChooser(changing: changing, choosing: choosing) { models in
          choosing.run(models)
          done()
        }
        .environment(session)
      }
      .task {
        guard let list = try? await session.send(API.getLibraryRecipes()) else { return }
        recipes = list.items.filter { $0.kind == changing.kind }.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
      }
    }
  }

  /// Runs on the item's own model, with the others beside it.
  private func split(
    _ title: String, _ symbol: String, detail: String, runs: Bool, _ run: @escaping ([MediaModel?]) -> Void
  ) -> some View {
    HStack {
      Button {
        run([nil])
        done()
      } label: {
        Label {
          VStack(alignment: .leading, spacing: 2) {
            Text(title)
            Text(detail).font(.footnote).foregroundStyle(.secondary)
          }
        } icon: {
          Image(systemName: symbol)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .disabled(!runs)
      if !changing.others.isEmpty {
        Menu("Model…") {
          Button("Choose Several…", systemImage: "checklist") { choosing = Choosing(title: title, ownRuns: runs, run: run) }
          ForEach(changing.others) { model in
            Button {
              run([model])
              done()
            } label: {
              Text(model.name)
              Text(model.family)
            }
          }
        }
        .fixedSize()
        .accessibilityLabel("\(title) on Another Model")
      }
    }
  }

  private func describe(_ title: String, _ symbol: String, _ kind: GalleryQuery.Kind) -> some View {
    HStack {
      Label(title, systemImage: symbol).frame(maxWidth: .infinity, alignment: .leading)
      Button("Prompt Only") { write(kind, referring: false) }.buttonStyle(.borderless)
      Button("With Its Picture") { write(kind, referring: true) }.buttonStyle(.borderless)
    }
    .disabled(changing.proposing)
  }

  private func write(_ kind: GalleryQuery.Kind, referring: Bool) {
    Task { if let start = await changing.describe(as: kind, referring: referring) { open(start) } }
  }
}

/// A run to make on several models at once.
private struct Choosing: Identifiable {
  let id = UUID()
  let title: String
  /// Whether the item's own model can run it.
  let ownRuns: Bool
  let run: ([MediaModel?]) -> Void
}

/// Ticks the models a run is made on, the item's own first.
private struct ModelChooser: View {
  @Environment(\.dismiss) private var dismiss
  let changing: Changing
  let choosing: Choosing
  let run: ([MediaModel?]) -> Void

  @State private var own = false
  @State private var chosen: Set<String> = []

  var body: some View {
    let models = changing.others
    let picked = models.filter { chosen.contains($0.id) }
    let count = picked.count + (own ? 1 : 0)
    NavigationStack {
      Form {
        if choosing.ownRuns { Section { Toggle("Original Model", isOn: $own) } }
        ForEach(Dictionary(grouping: models, by: \.family).sorted { $0.key.localizedStandardCompare($1.key) == .orderedAscending }, id: \.key) { family in
          Section(family.key) {
            ForEach(family.value) { model in
              Toggle(model.name, isOn: Binding { chosen.contains(model.id) } set: { on in
                if on { chosen.insert(model.id) } else { chosen.remove(model.id) }
              })
            }
          }
        }
      }
      .formStyle(.grouped)
      .navigationTitle(choosing.title)
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() } }
        ToolbarItem(placement: .confirmationAction) {
          Button(count > 1 ? "Run on \(count)" : "Run") {
            dismiss()
            run((own ? [nil] : []) + picked)
          }
          .disabled(count == 0)
        }
      }
    }
    #if os(macOS)
      .frame(width: 380, height: 460)
    #endif
  }
}

/// New versions of a clip, and a still from it, made without a model's help.
private struct ClipSection: View {
  let changing: Changing
  let done: () -> Void

  private static let edits = [
    ("Back & Forth", "loop", "arrow.left.arrow.right", "Loops forwards, then back"),
    ("Reverse", "reverse", "backward", "Plays it backwards"),
    ("Slow Motion", "slow", "tortoise", "Half speed, with frames added"),
    ("Smooth Motion", "smooth", "water.waves", "Doubles the frame rate"),
  ]

  var body: some View {
    Section {
      ForEach(Self.edits, id: \.1) { title, edit, symbol, detail in
        button(title, symbol, detail) { changing.remake(edit) }
      }
      button("Save Frame as Image", "photo", "Its last frame") { changing.saveFrame(at: nil) }
    } header: {
      Text("New Versions").textCase(nil)
    }
  }

  private func button(_ title: String, _ symbol: String, _ detail: String, _ act: @escaping () -> Void) -> some View {
    Button {
      act()
      done()
    } label: {
      Label {
        VStack(alignment: .leading, spacing: 2) {
          Text(title)
          Text(detail).font(.footnote).foregroundStyle(.secondary)
        }
      } icon: {
        Image(systemName: symbol)
      }
      .frame(maxWidth: .infinity, alignment: .leading)
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
  }
}

/// What a change runs with, kept on the account.
private struct ChangeSettings: View {
  @Environment(Session.self) private var session
  let changing: Changing

  private var catalogue: Catalogue { session.catalogue }

  var body: some View {
    Section {
      switch changing.mode {
      case .edit where changing.kind == "image":
        let editors = changing.editors
        if editors.count > 1 {
          model(editors, chosen: catalogue.preferences?.editModel, automatic: changing.editor(for: changing.first)) {
            catalogue.save(StorePreferencesInput(editModel: $0))
          }
        }
      case .animate:
        let movers = changing.movers
        if movers.count > 1 {
          model(movers, chosen: catalogue.preferences?.videoModel, automatic: changing.mover(for: changing.first)) {
            catalogue.save(StorePreferencesInput(videoModel: $0))
          }
        }
        lengths
        if changing.writes, !changing.modifierTemplates.isEmpty { modifiers }
      default: EmptyView()
      }
      if changing.writes, changing.changes, changing.alone, changing.kind != "video" || changing.mode != .recreate {
        Toggle(
          "Review Prompt First",
          isOn: Binding { catalogue.preferences?.reviewFirst ?? true } set: { catalogue.save(StorePreferencesInput(reviewFirst: $0)) })
      }
    } header: {
      Text("Settings").textCase(nil)
    }
  }

  private func model(
    _ list: [MediaModel], chosen: String?, automatic: MediaModel?, save: @escaping (String) -> Void
  ) -> some View {
    let kept = list.contains { $0.id == chosen } ? chosen ?? "" : ""
    return Picker("Model", selection: Binding { kept } set: { save($0) }) {
      Text(kept.isEmpty ? "Automatic · \(automatic?.name ?? "None")" : "Automatic").tag("")
      ForEach(list) { Text($0.name).tag($0.id) }
    }
  }

  private var lengths: some View {
    let caps = changing.mover(for: changing.first)?.caps
    let (choices, _, whole) = caps.map(ModelProfile.lengths) ?? ([], 0, 0)
    let now = choices.contains(changing.seconds) ? changing.seconds : 0
    return Picker("Length", selection: Binding { now } set: { catalogue.save(StorePreferencesInput(videoSeconds: $0)) }) {
      Text("Default").tag(0)
      Section { ForEach(choices.filter { $0 <= whole }, id: \.self) { Text("\($0) s").tag($0) } }
      if choices.contains(where: { $0 > whole }) {
        Section("Longer, Made in Parts") { ForEach(choices.filter { $0 > whole }, id: \.self) { Text("\($0) s").tag($0) } }
      }
    }
  }

  private var modifiers: some View {
    let on = changing.modifiers
    return Menu {
      ForEach(changing.modifierTemplates, id: \.id) { template in
        Toggle(template.name, isOn: Binding { on.contains(template.id) } set: { _ in changing.toggle(modifier: template.id) })
          .disabled(!on.contains(template.id) && on.count >= Changing.mostModifiers)
      }
      #if os(iOS)
        .menuActionDismissBehavior(.disabled)
      #endif
    } label: {
      LabeledContent("Modifiers") {
        Text(on.isEmpty ? "None" : changing.modifierTemplates.filter { on.contains($0.id) }.map(\.name).formatted(.list(type: .and)))
      }
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
  }
}

/// What the assistant wrote, to change before it runs.
private struct ProposalView: View {
  @Bindable var changing: Changing
  let done: () -> Void

  var body: some View {
    Form {
      ForEach($changing.proposals) { $proposal in
        Section {
          TextField("Prompt", text: $proposal.prompt, axis: .vertical).labelsHidden().lineLimit(4...30)
          if changing.proposals.count > 1 {
            Button("Remove", role: .destructive) { changing.proposals.removeAll { $0.id == proposal.id } }
              .accessibilityLabel("Remove Prompt")
          }
        }
      }
      if !changing.proposing {
        Section { Button("Add Prompt", systemImage: "plus") { changing.addProposal() } }
      }
    }
    .formStyle(.grouped)
    .overlay { if changing.proposing { ProgressView("Writing the prompt…") } }
    .navigationTitle(changing.proposals.count > 1 ? "Review Prompts (\(changing.proposals.count))" : "Review Prompt")
    .toolbar {
      ToolbarItem(placement: .primaryAction) {
        Button("Write Again", systemImage: "arrow.clockwise") { changing.writeAgain() }.disabled(changing.proposing)
      }
    }
    #if os(iOS)
      .navigationBarTitleDisplayMode(.inline)
    #endif
    .safeAreaBar(edge: .bottom) {
      Button {
        changing.runProposals()
        done()
      } label: {
        Text(changing.proposals.count > 1 ? "Run \(changing.proposals.count)" : "Run").frame(maxWidth: .infinity)
      }
      .prominent()
      .controlSize(.large)
      .disabled(changing.proposing || !changing.proposals.contains { !$0.prompt.isEmpty })
      .padding(.horizontal, 16)
      .padding(.vertical, 8)
    }
  }
}
