import StudioKit
import SwiftUI

/// New Project, Edit Project, or a suggestion's draft to edit before accepting it. Its texts are for
/// generation models, so Studio writes them in American English.
struct ProjectForm: View {
  enum Start: Identifiable {
    case new
    /// A new project begun from a moodboard, pictures or a chat, whose brief can be written as the form opens.
    case drafted(DreamProjectInputInput, write: (() async throws -> DreamProjectInputInput)? = nil)
    case project(DreamProject)
    case suggestion(DreamProposal)

    var id: Int {
      switch self {
      case .new, .drafted: 0
      case .project(let project): project.id
      case .suggestion(let proposal): -proposal.id
      }
    }
  }

  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.dismiss) private var dismiss

  let start: Start
  let dream: Dream
  /// Takes a suggestion's draft as edited.
  var accept: (DreamProjectInputInput) -> Void = { _ in }
  /// Hears of a new project once it is made.
  var created: (DreamProject) -> Void = { _ in }

  /// Holds everything but a new project's brief until it is opened.
  @State private var more = false
  @State private var writing = false
  @State private var building = false
  @State private var form: DreamProjectInputInput
  /// As it opened, so a tap outside the form can't lose what was written since.
  @State private var began: DreamProjectInputInput
  @State private var recipes: [LibraryRecipe] = []
  @State private var failure: String?

  init(
    start: Start, dream: Dream, accept: @escaping (DreamProjectInputInput) -> Void = { _ in }, created: @escaping (DreamProject) -> Void = { _ in }
  ) {
    (self.start, self.dream, self.accept, self.created) = (start, dream, accept, created)
    var form: DreamProjectInputInput =
      switch start {
      case .new: .plain()
      case .drafted(let draft, _): draft
      case .project(let project): remade(project)
      case .suggestion(let proposal): remade(proposal.draft)
      }
    // An older project's template was saved as its words.
    form.animationTheme = form.animationTheme.map { dream.template($0)?.id ?? $0 }
    _form = State(initialValue: form)
    _began = State(initialValue: form)
    var bare = DreamProjectInputInput.plain(form.name, DreamBriefInput(description: form.brief.description))
    (bare.enabled, bare.localTaste, bare.tryOff, bare.version) = (form.enabled, form.localTaste, form.tryOff, form.version)
    _more = State(initialValue: Self.options(form) != Self.options(bare))
  }

  private var blank: Bool {
    switch start {
    case .new, .drafted: true
    case .project, .suggestion: false
    }
  }

  /// Studio names a new project, so its name is asked for only where it can't or the name it wrote was refused.
  private var named: Bool { !blank || !session.catalogue.writes || failure != nil }

  /// What stands under More Options, to tell whether any of it is set.
  private static func options(_ form: DreamProjectInputInput) -> [String] {
    let (brief, limits, cast) = (form.brief, form.constraints, form.cast)
    let sizes = (limits.resolutions?.image ?? []) + (limits.resolutions?.video ?? [])
    let lists = [brief.loras, limits.aspects, limits.recipes, limits.models, limits.loras, sizes, cast?.characters?.map(String.init), limits.ranges.map { Array($0.keys) }]
    return [brief.styles ?? "", brief.avoid ?? "", form.animationTheme ?? "", "\(form.favoured == true)", "\(cast?.taste == true)",
      "\(limits.noLoras == true)", limits.transparent.map(String.init) ?? ""] + lists.flatMap { $0 ?? [] }
  }

  private var title: String {
    switch start {
    case .new, .drafted: "New Project"
    case .project: "Edit Project"
    case .suggestion: "Edit Suggestion"
    }
  }

  private var action: String {
    switch start {
    case .new, .drafted: "Create"
    case .project: "Save"
    case .suggestion: "Accept"
    }
  }

  var body: some View {
    NavigationStack {
      Form {
        if let failure { Section { Label(failure, systemImage: "exclamationmark.triangle").foregroundStyle(.red) } }
        if !blank { name }
        written(blank ? "What Should Dream Explore?" : "Brief", "brief", "Quiet harbours at first light", $form.brief.description)
        if writing { Section { ProgressView("Writing the Brief…") } }
        if blank, named { name }
        Section { Toggle("More Options", isOn: $more.animation()) }
        if more {
          if !named { name }
          written("Styles", "style", "soft haze, muted film tones", $form.brief.styles.text)
          written("Avoid", "avoid", "people, text", $form.brief.avoid.text)
          Section { template }
          cast
          ProjectLimits(form: $form, dream: dream, recipes: recipes)
          Section {
            Toggle(isOn: $form.favoured.on) {
              Text("Higher Priority")
              Text("Gives the project twice its share of Dream's turns.")
            }
          }
        }
      }
      .formStyle(.grouped)
      .drawerGround()
      .navigationTitle(title)
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        .scrollDismissesKeyboard(.interactively)
      #endif
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          AsyncButton(action) { await submit() }
            .disabled((named && form.name.trimmed.isEmpty) || form.brief.description.trimmed.isEmpty)
        }
      }
      .cancels(unsaved: form != began)
    }
    .drawer()
    .follows(dream.characters)
    .follows(dream.familyNames)
    .task {
      guard case .drafted(_, let write?) = start, form.brief.description.isEmpty else { return }
      writing = true
      defer { writing = false }
      // Said here, as an alert would close the form.
      do {
        let written = try await write()
        // What was typed meanwhile stays.
        guard form.brief.description.trimmed.isEmpty else { return }
        form.brief = written.brief
        if form.name.isEmpty { form.name = written.name }
      } catch is CancellationError {
      } catch {
        failure = error.localizedDescription
      }
    }
    .task { recipes = (try? await session.send(API.getLibraryRecipes()).items) ?? [] }
    #if os(macOS)
      .frame(width: 520, height: 680)
    #endif
  }

  private var name: some View {
    Section("Name") {
      TextField("Name", text: $form.name, prompt: Text(named ? "Coastal Light" : "Written for You")).labelsHidden().accessibilityLabel("Name")
    }
  }

  private func written(_ title: String, _ action: String, _ prompt: String, _ text: Binding<String>) -> some View {
    WrittenSection(title: title, prompt: prompt, text: text, disabled: [form.name, form.brief.description, text.wrappedValue].allSatisfy(\.trimmed.isEmpty)) {
      let parts = [
        form.name.isEmpty ? nil : "Project: \(form.name)",
        action == "brief" || form.brief.description.isEmpty ? nil : "Brief: \(form.brief.description)",
        text.wrappedValue.isEmpty ? nil : "Current text: \(text.wrappedValue)",
      ]
      let prompt = parts.compactMap(\.self).joined(separator: "\n\n")
      return try await session.send(API.postChatAssistant(body: ChatAssistantInputInput(action: action, model: "", prompt: prompt))).text?.trimmed
    }
  }

  private var template: some View {
    let saved = form.animationTheme ?? ""
    let groups = Dictionary(grouping: dream.templates) { $0.group?.rawValue ?? "" }.sorted { $0.key < $1.key }
    return Picker("Animate Template", selection: $form.animationTheme.text) {
      Text("Automatic").tag("")
      if !saved.isEmpty, dream.template(saved) == nil { Text(dream.templateName(saved)).tag(saved) }
      ForEach(groups, id: \.key) { group in
        Section(group.key) {
          ForEach(group.value.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }, id: \.id) { Text($0.name).tag($0.id) }
        }
      }
    }
  }

  @ViewBuilder private var cast: some View {
    let all = dream.characters.value ?? []
    Section("Cast") {
      if all.isEmpty {
        Button("New Character…") { building = true }
          .sheet(isPresented: $building) {
            CharacterWizard(start: CharacterStart()) { made in
              var cast = form.cast ?? DreamCastInput()
              cast.characters = [made.id]
              form.cast = cast
              dream.characters.changed()
            }
            .environment(session).environment(router)
          }
      } else {
        ChoicesRow(
          title: "Characters", choices: all.map { ChoiceList.Choice(id: String($0.id), name: $0.name) },
          chosen: Binding { (form.cast?.characters ?? []).map(String.init) } set: { ids in
            var cast = form.cast ?? DreamCastInput()
            cast.characters = ids.compactMap(Int.init)
            form.cast = cast
          }
        ) { id in all.first { String($0.id) == id }?.name ?? "" }
      }
      if dream.tastes {
        Toggle(isOn: Binding { form.cast?.taste == true } set: { on in
          var cast = form.cast ?? DreamCastInput()
          cast.taste = on
          form.cast = cast
        }) {
          Text("Taste Cast")
          Text("Draws people from the cast in Taste.")
        }
      }
    }
  }

  private func submit() async {
    var body = form
    body.animationTheme = form.animationTheme.flatMap { $0.isEmpty ? nil : $0 }
    do {
      if blank, form.name.trimmed.isEmpty { form.name = try await session.write("name", from: form.brief.description, most: 100) }
      failure = nil
      body.name = form.name.trimmed
      switch start {
      case .suggestion: accept(body)
      case .project(let project): _ = try await session.send(API.putDreamProjects(id: project.id, body: remade(body)))
      case .new, .drafted:
        let made = try await session.send(API.postDreamProjects(body: body))
        created(made)
        if let near = made.close {
          let router = router
          session.say("Close to “\(near.name)”", action: "Open", run: near.archived ? nil : { router.open(.dreamProject(near.id)) })
        }
      }
      dream.projects.changed()
      dismiss()
    } catch {
      failure = error.localizedDescription
    }
  }
}

extension Session {
  /// One text of a project written by Studio's text model from what it is given.
  func write(_ action: String, from prompt: String, most: Int = .max) async throws -> String {
    let said = try await send(API.postChatAssistant(body: ChatAssistantInputInput(action: action, model: "", prompt: String(prompt.prefix(8000)))))
    return String((said.text ?? "").trimmed.prefix(most))
  }

  /// A brief for more like what these prompts made.
  func brief(like prompts: [String]) async throws -> String {
    let list = prompts.filter { !$0.isEmpty }.prefix(10).map { "- \($0.prefix(1000))" }.joined(separator: "\n")
    return try await write("brief", from: "More pictures like these:\n\(list)")
  }
}

extension DreamProjectInputInput {
  /// A draft holding only a name and brief.
  static func plain(_ name: String = "", _ brief: DreamBriefInput = DreamBriefInput(description: "")) -> Self {
    Self(brief: brief, constraints: DreamConstraintsInput(), enabled: true, name: name)
  }
}

extension Optional where Wrapped == String {
  /// An unset text as an empty one, for fields.
  var text: String {
    get { self ?? "" }
    set { self = newValue }
  }
}

extension Optional where Wrapped == Bool {
  var on: Bool {
    get { self ?? false }
    set { self = newValue }
  }
}

/// A text Studio can write when it is empty, or improve in place with an Undo.
private struct WrittenSection: View {
  @Environment(Session.self) private var session
  let title: String
  let prompt: String
  @Binding var text: String
  let disabled: Bool
  let write: () async throws -> String?

  @State private var before: String?
  @State private var writing = false

  var body: some View {
    Section {
      TextField(title, text: $text, prompt: Text(prompt), axis: .vertical).labelsHidden().accessibilityLabel(title).lineLimit(2...10)
    } header: {
      HStack {
        Text(title)
        Spacer()
        if let before {
          Button("Undo") {
            text = before
            self.before = nil
          }
        }
        if session.catalogue.writes {
          if writing { ProgressView().controlSize(.small) }
          Button(text.trimmed.isEmpty ? "Suggest" : "Improve", systemImage: "sparkles") { Task { await run() } }
            .disabled(disabled || writing)
        }
      }
      .buttonStyle(.borderless)
      .font(.subheadline)
      .textCase(nil)
    }
  }

  /// A reply to text changed meanwhile is dropped.
  private func run() async {
    let sent = text
    writing = true
    defer { writing = false }
    await session.perform {
      guard let written = try await write(), !written.isEmpty, text == sent else { return }
      before = sent
      text = written
    }
  }
}

/// What a project's cards keep to; nothing chosen allows anything.
private struct ProjectLimits: View {
  @Environment(Session.self) private var session
  @Binding var form: DreamProjectInputInput
  let dream: Dream
  let recipes: [LibraryRecipe]
  @ScaledMetric private var field = 64.0

  var body: some View {
    Section("Generation Limits") {
      ViewThatFits(in: .horizontal) {
        LabeledContent("Aspects") { HStack(spacing: 8) { aspects }.fixedSize() }
        VStack(alignment: .leading, spacing: 8) {
          Text("Aspects")
          Flow { aspects }
        }
      }
      if !recipes.isEmpty || limits.recipes?.isEmpty == false {
        ChoicesRow(
          title: "Recipes",
          choices: recipes.filter { $0.kind != "audio" }.map {
            ChoiceList.Choice(id: $0.name, name: $0.gone == nil ? $0.name : "\($0.name) (Unavailable)", group: $0.kind == "video" ? "Video" : "Image")
          }, chosen: list(\.recipes)) { $0 }
      }
      ChoicesRow(title: "Models", choices: dream.modelChoices(keeping: limits.models ?? []), chosen: list(\.models)) { dream.model($0) }
      sizes("Image Resolutions", video: false, sizeList(\.image))
      sizes("Video Resolutions", video: true, sizeList(\.video))
      if session.me?.access.features["loras"] != false {
        ChoicesRow(
          title: "Preferred LoRAs", choices: dream.loraChoices(keeping: form.brief.loras ?? []),
          chosen: Binding { form.brief.loras ?? [] } set: { form.brief.loras = $0 }) { dream.lora($0) }
        Toggle(isOn: Binding { limits.noLoras != true } set: { on in
          form.constraints.noLoras = !on
          form.constraints.loras = []
        }) {
          Text("Use LoRAs")
          Text("Turn off to use none.")
        }
        if limits.noLoras != true {
          ChoicesRow(title: "Allowed LoRAs", choices: dream.loraChoices(keeping: limits.loras ?? []), chosen: list(\.loras)) { dream.lora($0) }
        }
      }
      Picker("Transparency", selection: $form.constraints.transparent) {
        Text("Any").tag(Bool?.none)
        Text("Off").tag(Optional(false))
        Text("On").tag(Optional(true))
      }
      ForEach(ProjectWords.ranges, id: \.0) { key, title in
        LabeledContent(title) {
          HStack(spacing: 8) {
            bound(key, title, "Min", \.min)
            Text("to").foregroundStyle(.secondary)
            bound(key, title, "Max", \.max)
          }
        }
      }
    }
  }

  private var limits: DreamConstraintsInput { form.constraints }

  private func list(_ path: WritableKeyPath<DreamConstraintsInput, [String]?>) -> Binding<[String]> {
    Binding { form.constraints[keyPath: path] ?? [] } set: { form.constraints[keyPath: path] = $0 }
  }

  private func sizeList(_ path: WritableKeyPath<DreamSizesInput, [String]?>) -> Binding<[String]> {
    Binding { form.constraints.resolutions?[keyPath: path] ?? [] } set: { sizes in
      var all = form.constraints.resolutions ?? DreamSizesInput()
      all[keyPath: path] = sizes
      form.constraints.resolutions = all
    }
  }

  private var aspects: some View {
    ForEach(ProjectWords.aspects, id: \.0) { id, name in
      let on = limits.aspects?.contains(id) == true
      Button(name) {
        form.constraints.aspects = ProjectWords.aspects.map(\.0).filter { $0 == id ? !on : limits.aspects?.contains($0) == true }
      }
      .buttonStyle(PillButton(on: on))
      .accessibilityAddTraits(on ? [.isToggle, .isSelected] : .isToggle)
    }
  }

  private func sizes(_ title: String, video: Bool, _ chosen: Binding<[String]>) -> some View {
    let caps = Self.plain(video: video)
    let shapes = video ? ModelProfile.videoAspects : ModelProfile.imageAspects
    return VStack(alignment: .leading, spacing: 8) {
      LabeledContent(title) {
        Menu(chosen.wrappedValue.isEmpty ? "Any" : "Add") {
          ForEach(ModelProfile.tiers(caps), id: \.self) { tier in
            Menu(tier.name) {
              ForEach(shapes.map { ModelProfile.size($0, pixels: tier.pixels, caps) }.filter { !chosen.wrappedValue.contains($0) }, id: \.self) { size in
                Button(ProjectWords.size(size)) { chosen.wrappedValue.append(size) }
              }
            }
          }
        }
        .fixedSize()
      }
      if !chosen.wrappedValue.isEmpty {
        Flow {
          ForEach(chosen.wrappedValue, id: \.self) { size in
            TasteTag(text: ProjectWords.size(size)) { chosen.wrappedValue.removeAll { $0 == size } }
          }
        }
      }
    }
  }

  /// A model with no limits of its own, as a project isn't tied to one.
  private static func plain(video: Bool) -> QueueCapabilities {
    try! JSONDecoder().decode(
      QueueCapabilities.self,
      from: Data(#"{"kind":"\#(video ? "video" : "image")","builtInVoices":[],"defaultLoras":[],"guidanceRange":[],"rebalance":[],"samplers":[]}"#.utf8))
  }

  private func bound(_ key: String, _ title: String, _ name: String, _ path: WritableKeyPath<DreamSpanInput, Double?>) -> some View {
    TextField(name, value: Binding { limits.ranges?[key]?[keyPath: path] } set: { value in
      var span = limits.ranges?[key] ?? DreamSpanInput()
      span[keyPath: path] = value
      var ranges = limits.ranges ?? [:]
      ranges[key] = span.min == nil && span.max == nil ? nil : span
      form.constraints.ranges = ranges
    }, format: .number, prompt: Text(name))
    .labelsHidden()
    .multilineTextAlignment(.trailing)
    .frame(width: field)
    .accessibilityLabel(name == "Min" ? "\(title) Minimum" : "\(title) Maximum")
    #if os(iOS)
      .keyboardType(.decimalPad)
    #endif
  }
}
