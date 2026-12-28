import StudioKit
import SwiftUI

/// Create: a prompt, what it works from, the model and its settings, with Generate in reach at the foot.
struct ComposerView: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  let start: ComposerStart
  /// Closes the panel it stays open in, where it isn't a sheet that a run finishes with.
  var close: (() -> Void)?

  @State private var sheet: ComposerSheet?
  @State private var opened = false
  @FocusState private var writing: Bool

  private var composer: Composer { session.composer }

  var body: some View {
    @Bindable var composer = composer
    NavigationStack {
      ScrollViewReader { scroll in
        Form {
          // What an edit or a video works from leads its prompt, so both show above the keyboard.
          if leads { ReferenceSection(composer: composer, sheet: $sheet) }
          PromptSection(composer: composer, sheet: $sheet, writing: $writing, generate: { Task { await generate() } })
          if !leads, !composer.slots.isEmpty { ReferenceSection(composer: composer, sheet: $sheet) }
          if composer.kind == .audio { VoiceSection(composer: composer) }
          ModelSection(composer: composer, sheet: $sheet)
          if composer.takesLoras { LoraSection(composer: composer, sheet: $sheet) }
          if composer.kind != .audio || composer.model?.cloud == false { SettingsSection(composer: composer) }
        }
        .formStyle(.grouped)
        .dropDestination(for: Brought.self) { brought, _ in _ = composer.take(brought) }
        .pasteDestination(for: Brought.self) { _ = composer.take($0) }
        .scrollDismissesKeyboard(.interactively)
        .safeAreaBar(edge: .bottom) { GenerateBar(composer: composer) { Task { await generate() } }.onFoot() }
        // A prompt being rewritten comes back into view, so it can be read before it runs.
        .onChange(of: composer.busy) { if composer.busy != nil { withAnimation { scroll.scrollTo("prompt", anchor: .center) } } }
      }
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        #if os(iOS)
          ToolbarItem(placement: .cancellationAction) {
            Button("Close", systemImage: "xmark", role: .close) { if let close { close() } else { dismiss() } }
          }
        #endif
        ToolbarItem(placement: .principal) {
          Picker("Output", selection: $composer.kind) {
            Text("Image").tag(GalleryQuery.Kind.image)
            Text("Video").tag(GalleryQuery.Kind.video)
            if !session.catalogue.offered(.audio).isEmpty || composer.kind == .audio { Text("Audio").tag(GalleryQuery.Kind.audio) }
          }
          .pickerStyle(.segmented)
          .fixedSize()
        }
        ToolbarItem(placement: .primaryAction) {
          Button("Clear", systemImage: "eraser") { composer.replace(with: Draft(), why: "Draft cleared") }
            .disabled(composer.draft.isEmpty)
            .help("Clear the Draft")
        }
      }
      .navigationDestination(item: $sheet, destination: page)
      .navigationDestination(for: ComposerSheet.self, destination: page)
    }
    .task {
      guard !opened else { return }
      opened = true
      await composer.open(start)
      if case .mask = start, let first = composer.draft.references.first { return sheet = .mask(first.item) }
      // What was asked of an item to recreate waits on its page, to change the prompt with.
      if case .recreate(_, let words) = start, !words.isEmpty, !composer.draft.prompt.isEmpty { return sheet = .change }
      if composer.draft.prompt.isEmpty { writing = true }
    }
    .task { await session.catalogue.readModels() }
    // A picker opened over a raised keyboard would leave Generate behind it on the way back.
    .onChange(of: sheet) { if sheet != nil { writing = false } }
    .onDisappear { composer.settle() }
    #if os(macOS)
      .frame(minWidth: 420, minHeight: 480)
      .toolbar(removing: .title)
      .aboveFoot()
      .showsNotices()
    #else
      .presentationSizing(.page)
    #endif
  }

  private var leads: Bool {
    switch start {
    case .edit, .animate, .mask, .reference: !composer.slots.isEmpty
    default: false
    }
  }

  private func generate() async {
    writing = false
    let sent = await composer.generate()
    // The Mac's window stays for the next one.
    #if os(iOS)
      if sent, close == nil { dismiss() }
    #endif
  }

  private func page(_ sheet: ComposerSheet) -> some View {
    ComposerDestination(composer: composer, sheet: sheet).onAppear { writing = false }
  }
}

/// The composer's own pages, for it and for an Iterate step's settings.
private struct ComposerDestination: View {
  let composer: Composer
  let sheet: ComposerSheet

  var body: some View {
    page
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
  }

  @ViewBuilder private var page: some View {
    switch sheet {
    case .model: ModelPicker(composer: composer)
    case .recent(let negative): RecentPrompts(composer: composer, negative: negative)
    case .loras: LoraPicker(composer: composer)
    case .replace(let lora): LoraPicker(composer: composer, replacing: lora)
    case .reference(let slot): ReferencePicker(composer: composer, slot: slot)
    case .mask(let id): MaskEditor(composer: composer, id: id)
    case .characters: CharacterChooser(composer: composer)
    case .suggestions: SuggestionPicker(composer: composer)
    case .change: ChangePrompt(composer: composer)
    }
  }
}

/// What an Iterate step works from and its settings, with the composer's own controls.
struct StepSettings: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  @Bindable var composer: Composer
  @State private var sheet: ComposerSheet?

  var body: some View {
    NavigationStack {
      Form {
        if !composer.slots.isEmpty { ReferenceSection(composer: composer, sheet: $sheet) }
        Section {
          Button("Characters…", systemImage: "person.crop.rectangle.stack") { sheet = .characters }
          if session.catalogue.writes { EnhanceMenu(composer: composer, now: false) }
        }
        if composer.takesLoras { LoraSection(composer: composer, sheet: $sheet) }
        ModelSection(composer: composer, sheet: $sheet)
        if composer.caps?.negative == true { Section("Negative Prompt") { NegativeField(composer: composer, sheet: $sheet) } }
        SettingsSection(composer: composer)
      }
      .formStyle(.grouped)
      .scrollDismissesKeyboard(.interactively)
      .navigationTitle("Step Settings")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar { CloseButton() }
      .navigationDestination(item: $sheet) { ComposerDestination(composer: composer, sheet: $0) }
      .navigationDestination(for: ComposerSheet.self) { ComposerDestination(composer: composer, sheet: $0) }
    }
    #if os(macOS)
      .frame(minWidth: 460, minHeight: 520)
    #endif
    // Undo for a stack, recipe or cleared prompts would otherwise show beneath the sheet.
    .aboveFoot()
    .showsNotices()
  }
}

enum ComposerSheet: Hashable, Identifiable {
  case model, loras, characters, suggestions, change
  case replace(lora: String)
  case recent(negative: Bool)
  case reference(ReferenceSlot)
  case mask(Int)

  var id: Self { self }
}

// MARK: Prompt

private struct PromptSection: View {
  @Environment(Session.self) private var session
  @Bindable var composer: Composer
  @Binding var sheet: ComposerSheet?
  var writing: FocusState<Bool>.Binding
  let generate: () -> Void

  var body: some View {
    Section {
      #if os(macOS)
        PromptEditor(composer: composer, title: title, hint: hint, version: "\(composer.kind.rawValue) \(composer.rewrites)") {
          guard session.catalogue.preferences?.enterToGenerate != false else { return false }
          if composer.blocker == nil, !composer.sending { generate() }
          return true
        } up: {
          sheet = .recent(negative: false)
        }
        .id("prompt")
      #else
        DraftField(composer: composer, field: \.prompt, title: title, hint: hint)
          .labelsHidden()
          .lineLimit(4...14)
          .focused(writing)
          .accessibilityIdentifier("prompt")
          .id("prompt")
      #endif
      if let busy = composer.busy {
        HStack {
          ProgressView().controlSize(.small)
          Text(busy).foregroundStyle(.secondary)
          Spacer()
          Button("Stop") { composer.stop() }
        }
        .font(.subheadline)
      } else if let replaced = composer.replaced {
        HStack {
          Text(replaced.why).foregroundStyle(.secondary)
          Spacer()
          Button("Undo") { composer.undo() }
        }
        .font(.subheadline)
      }
      ReviewRow(composer: composer)
      tools
      if composer.caps?.negative == true {
        NegativeField(composer: composer, sheet: $sheet)
      }
    }
  }

  private var tools: some View {
    FlowLayout(spacing: 8) {
      if session.catalogue.writes, composer.kind != .audio {
        EnhanceMenu(composer: composer)
        if composer.draft.prompt.isEmpty {
          if session.has(plugin: "taste") { Button("Ideas", systemImage: "lightbulb") { sheet = .suggestions } }
        } else {
          Menu("Change", systemImage: "wand.and.sparkles") {
            Button("Describe a Change…", systemImage: "pencil.line") { sheet = .change }
            Button("Suggestions…", systemImage: "lightbulb") { sheet = .suggestions }
            if composer.caps?.negative == true {
              Button("Write Negative", systemImage: "minus.circle") { composer.writeNegative() }
            }
            Section("Templates") {
              ForEach(groups, id: \.name) { group in
                if group.name.isEmpty { templates(group.items) } else { Menu(group.name) { templates(group.items) } }
              }
            }
          }
        }
      }
      if composer.kind == .image || (composer.caps?.videoReferences ?? 0) > 0 {
        Button("Characters", systemImage: "person.crop.rectangle.stack") { sheet = .characters }
      }
      Button("Recent", systemImage: "clock") { sheet = .recent(negative: false) }
      if !composer.draft.prompt.isEmpty {
        Button(.copy) { session.copy("Prompt", composer.draft.prompt) }
        Button("Pin", systemImage: "pin") { Task { await composer.pinPrompt() } }
          .keyboardShortcut("s")
          .help("Pin the Prompt in Recent")
      }
    }
    .chip()
    .controlSize(.small)
    .disabled(composer.busy != nil)
  }

  private var groups: [(name: String, items: [LibraryTemplate])] {
    Dictionary(grouping: composer.changes) { $0.group?.rawValue ?? "" }
      .map { (name: $0.key, items: $0.value.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }) }
      .sorted { $0.name < $1.name }
  }

  private func templates(_ list: [LibraryTemplate]) -> some View {
    ForEach(list, id: \.id) { template in
      Button { composer.change(template: template.id) } label: {
        Text(template.name)
        if !template.description.isEmpty { Text(template.description) }
      }
    }
  }

  private var title: String {
    guard composer.kind == .audio else { return "Prompt" }
    return composer.caps?.audioKind == "music" ? "Lyrics" : "Text"
  }

  private var hint: String {
    switch composer.kind {
    case .image: "Describe an image…"
    case .video: "Describe a video…"
    case .audio: composer.caps?.audioKind == "music" ? "Write the words sung…" : "Write the words spoken…"
    }
  }
}

/// What to keep out, with those used before.
private struct NegativeField: View {
  @Bindable var composer: Composer
  @Binding var sheet: ComposerSheet?

  var body: some View {
    HStack(alignment: .firstTextBaseline) {
      DraftField(composer: composer, field: \.negative, title: "Negative Prompt", hint: "What to keep out…")
        .labelsHidden()
        .accessibilityLabel("Negative Prompt")
        .lineLimit(1...5)
      if !composer.draft.negative.isEmpty {
        Button("Clear Negative Prompt", systemImage: "xmark.circle.fill") { composer.draft.negative = "" }.foregroundStyle(.secondary)
      }
      Button("Recent Negative Prompts", systemImage: "clock") { sheet = .recent(negative: true) }
    }
    .labelStyle(.iconOnly)
    .buttonStyle(.borderless)
  }
}

/// Keeps its own words, so a letter typed redraws only the field.
private struct DraftField: View {
  let composer: Composer
  let field: WritableKeyPath<Draft, String>
  let title: String
  let hint: String
  @State private var text = ""

  var body: some View {
    TextField(title, text: $text, prompt: Text(hint), axis: .vertical)
      .onChange(of: text) { composer.type(text, in: field) }
      .onChange(of: composer.rewrites, initial: true) { text = composer.draft[keyPath: field] }
      .onChange(of: composer.kind) { text = composer.draft[keyPath: field] }
  }
}

/// How Studio rewrites a prompt before it runs, and rewriting it now to read first.
private struct EnhanceMenu: View {
  @Environment(Session.self) private var session
  @Bindable var composer: Composer
  /// Whether there is a prompt here to rewrite and read first.
  var now = true

  var body: some View {
    Menu {
      if now {
        Button("Enhance Now", systemImage: "sparkles") { composer.enhanceNow() }.disabled(composer.draft.prompt.isEmpty)
        Toggle("Check Prompt First", isOn: Binding { composer.reviewsFirst } set: {
          session.catalogue.save(StorePreferencesInput(reviewFirst: $0))
        })
      }
      Section("When It Runs") {
        ForEach(composer.levels) { level in
          Toggle(isOn: Binding { composer.level == level.id } set: { _ in composer.draft.enhance = level.id }) {
            Text(level.name)
            if !level.hint.isEmpty { Text(level.hint) }
          }
        }
      }
      Section("Add-Ons") {
        ForEach(composer.addOns) { addOn in
          Toggle(isOn: Binding { composer.addOnsOn.contains(addOn.id) } set: { _ in composer.toggle(addOn: addOn.id) }) {
            Text(addOn.name)
            if !addOn.hint.isEmpty { Text(addOn.hint) }
          }
        }
      }
    } label: {
      Label(composer.level == Composer.off ? "Enhance Off" : composer.levels.first { $0.id == composer.level }?.name ?? "Enhance", systemImage: "sparkles")
    }
  }
}

// MARK: References

private struct ReferenceSection: View {
  @Environment(Session.self) private var session
  @Bindable var composer: Composer
  @Binding var sheet: ComposerSheet?

  var body: some View {
    Section {
      if composer.caps?.choosesReferences == true {
        Picker("Use", selection: $composer.draft.media) {
          Text("Frames").tag(false)
          Text("Reference Media").tag(true)
        }
        .pickerStyle(.segmented)
        .labelsHidden()
      }
      ScrollView(.horizontal) {
        HStack(alignment: .top, spacing: 10) {
          ForEach(shown) { slot in SlotTile(composer: composer, slot: slot, sheet: $sheet) }
        }
        .padding(.vertical, 2)
      }
      .scrollIndicators(.hidden)
      if let song = composer.songStart {
        Stepper(value: Binding { song.now } set: { composer.draft.guideFrame = $0 * song.fps }, in: 0...song.last) {
          LabeledContent("Song Starts At", value: "\(song.now) s").monospacedDigit()
        }
      }
      if composer.kind == .image, composer.painter != nil, let first = composer.draft.reference(ReferenceSlot(role: .reference, index: 0, title: "")) {
        HStack {
          Button(composer.draft.mask == nil ? "Paint Mask…" : "Change Mask…", systemImage: "paintbrush.pointed") { sheet = .mask(first.item) }
          if composer.draft.mask != nil {
            Spacer()
            Button("Remove", role: .destructive) { composer.draft.mask = nil }.buttonStyle(.borderless)
          }
        }
      }
    } header: {
      HStack {
        Text("References")
        Spacer()
        if composer.slots.contains(where: { composer.draft.reference($0) != nil }) {
          Button("Clear") { composer.clearReferences() }.accessibilityLabel("Clear References").buttonStyle(.borderless)
        }
      }
    } footer: {
      if !notes.isEmpty { Text(notes) }
    }
  }

  private var notes: String {
    let roles = Set(composer.slots.map(\.role))
    return [
      roles.contains(.video) ? "A clip sends its sound too, unless muted." : nil,
      roles.contains(.audio) ? "A sound is a video's soundtrack." : nil,
      roles.contains(.song) ? "The song plays as the video's soundtrack." : nil,
    ].compactMap(\.self).joined(separator: " ")
  }

  /// Those filled and the next one free of each kind, rather than a row of empty places.
  private var shown: [ReferenceSlot] {
    var free: Set<ReferenceRole> = []
    return composer.slots.filter { composer.draft.reference($0) != nil || free.insert($0.role).inserted }
  }
}

private struct SlotTile: View {
  @Environment(Session.self) private var session
  @Bindable var composer: Composer
  let slot: ReferenceSlot
  @Binding var sheet: ComposerSheet?

  private let side = 92.0

  var body: some View {
    let held = composer.draft.reference(slot)
    VStack(spacing: 4) {
      Group {
        if held == nil { place(held) } else { place(held).onDrag { composer.drag(slot) } }
      }
      .overlay(alignment: .topTrailing) {
        if held != nil {
          Button("Remove \(slot.title)", systemImage: "xmark.circle.fill") { composer.draft.empty(slot) }
            .labelStyle(.iconOnly)
            .symbolRenderingMode(.palette)
            .foregroundStyle(.white, .black.opacity(0.6))
            .font(.title3)
            .buttonStyle(.plain)
            .padding(5)
        }
      }
      .overlay(alignment: .bottomLeading) {
        if slot.role == .video, held != nil {
          let muted = held?.muted == true
          Button(muted ? "Send Its Sound" : "Leave Out Its Sound", systemImage: muted ? "speaker.slash.fill" : "speaker.wave.2.fill") {
            if let at = composer.draft.references.firstIndex(where: { $0.role == slot.role && $0.index == slot.index }) {
              composer.draft.references[at].muted.toggle()
            }
          }
          .labelStyle(.iconOnly)
          .font(.caption)
          .foregroundStyle(.white)
          .buttonStyle(.plain)
          .padding(7)
        }
      }
      Text(slot.title).font(.caption).foregroundStyle(.secondary).lineLimit(1)
    }
    .frame(width: side)
    .dropDestination(for: Brought.self) { brought, _ in
      guard let first = brought.first else { return false }
      return composer.take(first, into: slot)
    }
  }

  private func place(_ held: Draft.Reference?) -> some View {
    Button { sheet = .reference(slot) } label: {
      ZStack {
        RoundedRectangle(cornerRadius: 12).fill(.quaternary)
        if let held {
          if slot.role.kind == "audio" {
            Image(systemName: "waveform").font(.title2)
          } else {
            MediaImage(id: held.item, size: CGSize(width: side, height: side))
          }
        } else {
          Image(systemName: "plus").font(.title2).foregroundStyle(.tint)
        }
      }
      .frame(width: side, height: side)
      .clipShape(.rect(cornerRadius: 12))
    }
    .buttonStyle(.plain)
    .accessibilityLabel(held == nil ? "Add \(slot.title)" : "Change \(slot.title)")
  }
}

// MARK: Audio

private struct VoiceSection: View {
  @Environment(Session.self) private var session
  @Bindable var composer: Composer
  @State private var library: [String] = []

  private var music: Bool { composer.caps?.audioKind == "music" }

  var body: some View {
    if composer.caps?.instructions == true || takesVoice {
      Section {
        if composer.caps?.instructions == true {
          DraftField(
            composer: composer, field: \.instructions, title: music ? "Style" : "Instructions",
            hint: music ? "Genre, mood, instruments…" : "How it's spoken…")
            .labelsHidden()
            .accessibilityLabel(music ? "Style" : "Instructions")
            .lineLimit(2...6)
          if !composer.draft.instructions.isEmpty {
            Button(music ? "Clear Style" : "Clear Instructions") { composer.draft.instructions = "" }.font(.subheadline)
          }
        }
        if takesVoice {
          Picker("Voice", selection: $composer.draft.voice) {
            Text("Default Voice").tag("")
            ForEach(voices, id: \.self) { Text($0).tag($0) }
          }
          if composer.caps?.voiceFree == true { TextField("Voice Name", text: $composer.draft.voice) }
        }
      }
      .task(id: composer.model?.id) {
        guard composer.caps?.voiceLibrary == true else { return library = [] }
        library = (try? await session.send(API.getAudioVoices(model: composer.model?.id)))?.voices ?? []
      }
    }
  }

  private var takesVoice: Bool { composer.caps?.voice == true || composer.caps?.voiceLibrary == true }

  private var voices: [String] {
    var all = Set(library + (composer.caps?.builtInVoices ?? []))
    if !composer.draft.voice.isEmpty { all.insert(composer.draft.voice) }
    return all.sorted { $0.localizedStandardCompare($1) == .orderedAscending }
  }
}

// MARK: Model, size, count & length

private struct ModelSection: View {
  @Environment(Session.self) private var session
  @Bindable var composer: Composer
  @Binding var sheet: ComposerSheet?

  var body: some View {
    Section {
      NavigationLink(value: ComposerSheet.model) {
        LabeledContent {
          Text(composer.model?.name ?? "None")
        } label: {
          Label("Model", systemImage: composer.model?.cloud == true ? "cloud" : "cpu")
        }
      }
      .accessibilityIdentifier("model")
      if composer.kind == .image, session.has(plugin: "compare") {
        Button(.compare, "Compare…") { session.router.sheet = .comparison(.draft(composer.draft)) }
          .disabled(composer.draft.prompt.isEmpty)
      }
      if composer.kind != .audio, let model = composer.model { SizePicker(composer: composer, model: model) }
      if composer.kind == .image {
        Stepper(value: Binding { composer.count } set: { composer.draft.count = $0 }, in: 1...composer.mostImages) {
          LabeledContent("Images") { Text(composer.count, format: .number).monospacedDigit() }
        }
      } else if !lengths.isEmpty {
        Picker("Length", selection: Binding { composer.seconds } set: { composer.draft.seconds = $0 }) {
          if composer.kind == .audio { Text("Automatic").tag(0) }
          ForEach(lengths, id: \.self) { Text($0 == composer.usualSeconds ? "\($0) s (Default)" : "\($0) s").tag($0) }
        }
      }
    } footer: {
      if composer.missesModel, let name = composer.model?.name {
        Text("The draft's model isn't available, so Studio uses \(name).")
      } else if composer.kind == .video, let caps = composer.caps, composer.seconds > ModelProfile.lengths(caps).whole, !lengths.isEmpty {
        Text("Made in parts, each continuing the last.")
      }
    }
  }

  private var lengths: [Int] {
    guard let caps = composer.caps else { return [] }
    if composer.kind == .audio {
      let most = Int(caps.maxSeconds ?? 0)
      return most > 0 ? ModelProfile.audioLengths.filter { $0 < most } + [most] : []
    }
    let range = ModelProfile.lengths(caps)
    return range.choices.isEmpty ? [] : Set(range.choices + [composer.seconds]).filter { $0 > 0 }.sorted()
  }
}

/// Shapes drawn as they are, and how large.
private struct SizePicker: View {
  @Bindable var composer: Composer
  let model: MediaModel
  /// Asked for sides of its own, which are then typed.
  @State private var typing = false

  var body: some View {
    let caps = model.caps
    let custom = !model.cloud && (typing || own(size: composer.draft.size))
    let shapes = ModelProfile.aspects(video: caps.kind == "video", listed: model.aspects)
    VStack(alignment: .leading, spacing: 10) {
      LabeledContent("Size") { Text(name).foregroundStyle(.secondary).monospacedDigit() }
      ScrollView(.horizontal) {
        HStack(spacing: 6) {
          shape("Auto", on: composer.draft.size.isEmpty && !custom) { set("") }
          ForEach(shapes, id: \.self) { aspect in
            shape(aspect, ratio: ModelProfile.ratio(aspect), on: chosen == aspect && !custom) {
              set(ModelProfile.size(aspect, tier: tier, caps))
            }
          }
          if !model.cloud { shape("Custom", symbol: "pencil", on: custom) { typing = true } }
        }
      }
      .scrollIndicators(.hidden)
      if custom { SizeFields(composer: composer, model: model).id(model.id) }
      let resolutions = composer.draft.resolutions(of: model)
      if model.cloud, !resolutions.isEmpty {
        Picker(
          "Resolution", selection: Binding { composer.draft.resolution.flatMap { resolutions.contains($0) ? $0 : nil } } set: { composer.draft.resolution = $0 }
        ) {
          Text("Automatic").tag(String?.none)
          ForEach(resolutions, id: \.self) { Text(ModelProfile.resolutionName($0)).tag(String?.some($0)) }
        }
        .pickerStyle(.segmented)
        .labelsHidden()
      } else if !model.cloud, !custom, tiers.count > 1 {
        Picker("Resolution", selection: Binding { tier ?? tiers[0] } set: { next in
          composer.draft.size = ModelProfile.size(chosen ?? own, tier: next, caps)
        }) {
          ForEach(tiers, id: \.self) { Text($0.name).tag($0) }
        }
        .pickerStyle(.segmented)
        .labelsHidden()
      }
    }
  }

  private var tiers: [ModelProfile.Tier] { ModelProfile.tiers(model.caps) }

  private func set(_ size: String) {
    typing = false
    composer.draft.size = size
  }

  /// Whether a size is none of the shapes at none of the resolutions.
  private func own(size: String) -> Bool {
    guard let chosen, size != model.caps.defaultSize else { return false }
    return size != ModelProfile.size(chosen, tier: nil, model.caps)
      && !tiers.contains { size == ModelProfile.size(chosen, tier: $0, model.caps) || size == ModelProfile.size(chosen, pixels: $0.pixels, model.caps) }
  }

  private var chosen: String? {
    ModelProfile.sides(composer.draft.size).map {
      ModelProfile.aspect($0.w, $0.h, among: ModelProfile.aspects(video: model.caps.kind == "video", listed: model.aspects))
    }
  }

  /// The shape the model makes unasked.
  private var own: String { model.caps.defaultSize.flatMap(ModelProfile.sides).map { ModelProfile.aspect($0.w, $0.h) } ?? "1:1" }

  private var tier: ModelProfile.Tier? {
    guard let sides = ModelProfile.sides(composer.draft.size) else { return ModelProfile.usualTier(model.caps) }
    let pixels = Double(sides.w * sides.h)
    return tiers.min { abs($0.pixels - pixels) < abs($1.pixels - pixels) }
  }

  private var name: String {
    if model.cloud { return chosen ?? "Automatic" }
    if let sides = ModelProfile.sides(composer.draft.size) { return "\(sides.w) × \(sides.h)" }
    if composer.editing || composer.draft.sent(to: model.caps).contains(where: { $0.role == .start }) { return "As the Picture" }
    return model.caps.defaultSize.flatMap(ModelProfile.sides).map { "\($0.w) × \($0.h)" } ?? "Automatic"
  }

  private func shape(_ title: String, symbol: String = "aspectratio", ratio: Double? = nil, on: Bool, _ choose: @escaping () -> Void) -> some View {
    Button(action: choose) {
      Label {
        Text(title)
      } icon: {
        if let ratio {
          RoundedRectangle(cornerRadius: 2)
            .strokeBorder(lineWidth: 1.5)
            .frame(width: 16 * min(1, ratio), height: 16 / max(1, ratio))
        } else {
          Image(systemName: symbol)
        }
      }
      .labelStyle(.titleAndIcon)
    }
    .chip(on: on)
    // Named as it is drawn, with the spoken forms for Voice Control.
    .accessibilityLabel(title)
    .accessibilityInputLabels([title, title == "Auto" ? "Automatic" : title.replacing(":", with: " by ")])
    .accessibilityAddTraits(on ? .isSelected : [])
  }
}

/// Two sides as typed. The draft takes the nearest size the model makes, which shows once typing ends.
private struct SizeFields: View {
  @Bindable var composer: Composer
  let model: MediaModel
  @State private var width = ""
  @State private var height = ""
  @FocusState private var typing: Side?

  private enum Side { case width, height }

  var body: some View {
    HStack(spacing: 8) {
      field("Width", $width, .width)
      Text("×").foregroundStyle(.secondary)
      field("Height", $height, .height)
      Button("Swap Sides", systemImage: "arrow.left.arrow.right") {
        (width, height) = (height, width)
        apply()
      }
      .labelStyle(.iconOnly)
      .buttonStyle(.borderless)
    }
    .onAppear(perform: show)
    .onChange(of: typing) { if typing == nil { show() } }
    .onChange(of: composer.draft.size) { if typing == nil { show() } }
  }

  private func field(_ title: String, _ text: Binding<String>, _ side: Side) -> some View {
    TextField(title, text: Binding { text.wrappedValue } set: {
      text.wrappedValue = String($0.filter(\.isNumber).prefix(5))
      apply()
    })
    .labelsHidden()
    .textFieldStyle(.roundedBorder)
    .multilineTextAlignment(.center)
    .monospacedDigit()
    .focused($typing, equals: side)
    .onSubmit { typing = nil }
    #if os(iOS)
      .keyboardType(.numberPad)
    #endif
    .accessibilityLabel(title)
  }

  private func apply() {
    guard typing != nil || !width.isEmpty, let w = Int(width), let h = Int(height), w > 0, h > 0 else { return }
    let size = ModelProfile.customSize(w, h, model.caps)
    if composer.draft.size != size { composer.draft.size = size }
  }

  private func show() {
    guard let sides = ModelProfile.sides(composer.draft.size) ?? model.caps.defaultSize.flatMap(ModelProfile.sides) else { return }
    (width, height) = (String(sides.w), String(sides.h))
  }
}

// MARK: Settings

private struct SettingsSection: View {
  @Environment(Session.self) private var session
  @Bindable var composer: Composer
  @State private var advanced = false

  var body: some View {
    if let model = composer.model {
      let caps = model.caps
      Section {
        if model.cloud {
          if !model.qualities.isEmpty {
            Picker("Quality", selection: Binding { composer.draft.quality ?? model.qualities[0] } set: { composer.draft.quality = $0 }) {
              ForEach(model.qualities, id: \.self) { Text($0.capitalized).tag($0) }
            }
          }
          if caps.kind == "video", caps.audio == true { Toggle("Sound", isOn: $composer.draft.sound) }
        } else {
          local(model, caps)
        }
      } header: {
        HStack {
          Text("Settings")
          Spacer()
          if composer.draft.isTuned(on: model) {
            Button("Use Defaults") {
              var next = composer.draft
              next.untune(on: model)
              composer.replace(with: next, why: "Settings put back")
            }
            .buttonStyle(.borderless)
          }
        }
      }
    }
  }

  @ViewBuilder private func local(_ model: MediaModel, _ caps: QueueCapabilities) -> some View {
    if caps.strength == true, !composer.draft.sent(to: caps).isEmpty {
      Setting(title: "Strength", value: $composer.draft.strength, own: 1, range: 0.05...1, step: 0.05, digits: 2)
    }
    if caps.kind == "image", !session.catalogue.upscalers.isEmpty {
      Toggle(isOn: $composer.draft.upscale) {
        Text("Upscale")
        Text("Each image it makes is upscaled too.")
      }
      if composer.draft.upscale { UpscaleAfter(composer: composer) }
    }
    DisclosureGroup(isExpanded: $advanced) {
      if let own = caps.guidance, open(caps.guidanceRange) {
        Setting(title: "Guidance", value: $composer.draft.guidance, own: own,
          range: (caps.guidanceRange.first ?? 1)...(caps.guidanceRange.last ?? 10), step: 0.1, digits: 1)
      }
      if caps.kind != "audio", (caps.fixedSteps ?? 0) == 0, open(caps.stepRange) {
        let own = caps.defaultSteps ?? 20
        Setting(
          title: "Steps", value: Binding { composer.draft.steps.map(Double.init) } set: { composer.draft.steps = $0.map { Int($0) } },
          own: Double(own),
          range: min(caps.stepRange.first ?? 1, Double(own))...max(caps.stepRange.last ?? Double(caps.maxSteps ?? 60), Double(own)),
          step: 1, digits: 0)
      }
      if caps.samplers.count > 1 {
        Picker("Sampler", selection: Binding { composer.draft.sampler ?? caps.samplers[0] } set: { composer.draft.sampler = $0 == caps.samplers[0] ? nil : $0 }) {
          ForEach(caps.samplers, id: \.self) { Text(ModelProfile.samplerName($0)).tag($0) }
        }
      }
      if !caps.rebalance.isEmpty {
        Picker("Rebalance", selection: $composer.draft.rebalance) {
          Text("Default").tag(JSONValue?.none)
          ForEach(caps.rebalance, id: \.self) { value in Text(Draft.name(rebalance: value)).tag(JSONValue?.some(value)) }
        }
      }
      if caps.feather == true, composer.draft.mask != nil {
        Setting(
          title: "Edge Softness", value: Binding { composer.draft.feather.map(Double.init) } set: { composer.draft.feather = $0.map { Int($0) } },
          own: 0, range: 0...64, step: 1, digits: 0)
      }
      if model.twoWays, caps.kind == "image" {
        Picker("Speed", selection: Binding { composer.draft.speed ?? "" } set: { composer.draft.speed = $0.isEmpty ? nil : $0 }) {
          Text("Automatic").tag("")
          Text("Full Speed").tag("full-speed")
          Text("Side by Side").tag("side-by-side")
        }
      }
      HStack {
        Text("Seed")
        TextField(
          "Seed", text: Binding { composer.draft.seed.map { String($0) } ?? "" } set: { composer.draft.seed = UInt64($0.filter(\.isNumber)) },
          prompt: Text("Random"))
          .labelsHidden()
          .accessibilityLabel("Seed")
          .multilineTextAlignment(.trailing)
          #if os(iOS)
            .keyboardType(.numberPad)
          #endif
          .monospacedDigit()
        if composer.draft.seed != nil {
          Button("Clear Seed", systemImage: "xmark.circle.fill") { composer.draft.seed = nil }.foregroundStyle(.secondary)
        }
        Button("New Seed", systemImage: "dice") { composer.draft.seed = UInt64.random(in: 1..<4_294_967_296) }
      }
      .labelStyle(.iconOnly)
      .buttonStyle(.borderless)
      if caps.transparent == true { Toggle("Transparent Background", isOn: $composer.draft.transparent) }
    } label: {
      let changed = composer.draft.tuned(on: model)
      VStack(alignment: .leading, spacing: 2) {
        Text("Advanced Settings")
        if !changed.isEmpty { Text(changed.joined(separator: " · ")).font(.footnote).foregroundStyle(.secondary) }
      }
    }
    // A draft opened with some of these changed shows them.
    .onChange(of: composer.draft.tuned(on: model).isEmpty, initial: true) { _, plain in if !plain { advanced = true } }
  }

  private func open(_ range: [Double]) -> Bool { range.count < 2 || range[0] != range[1] }
}

private struct UpscaleAfter: View {
  @Environment(Session.self) private var session
  @Bindable var composer: Composer

  var body: some View {
    let engines = session.catalogue.upscalers
    let chosen = composer.draft.upscaleModel ?? session.catalogue.preferences?.upscaleEngine
    let engine = engines.first { $0.id == chosen } ?? engines[0]
    let sizes = [UpscaleSize.scale(2), .scale(4)] + engine.targets.map(UpscaleSize.target)
    let size = UpscaleSize(composer.draft.upscaleSize ?? session.catalogue.preferences?.upscaleSize)
    Picker("Upscale Model", selection: Binding { engine.id } set: { composer.draft.upscaleModel = $0 }) {
      ForEach(engines, id: \.id) { Text($0.name).tag($0.id) }
    }
    Picker("Upscale Size", selection: Binding { sizes.contains(size) ? size : .scale(4) } set: { composer.draft.upscaleSize = $0.key }) {
      ForEach(sizes, id: \.self) { Text($0.title).tag($0) }
    }
  }
}

extension Draft {
  /// The advanced settings changed from the model's own, by name.
  fileprivate func tuned(on model: MediaModel) -> [String] {
    let caps = model.caps
    guard !model.cloud else { return [] }
    return [
      guidance.map { "Guidance \($0.formatted())" },
      steps.map { "\($0) Steps" },
      sampler.map(ModelProfile.samplerName),
      rebalance.map { "Rebalance \(Self.name(rebalance: $0))" },
      caps.feather == true && mask != nil ? feather.map { "Edge Softness \($0)" } : nil,
      speed.map { $0 == "full-speed" ? "Full Speed" : "Side by Side" },
      seed.map { "Seed \($0)" },
      transparent ? "Transparent" : nil,
    ].compactMap(\.self)
  }

  fileprivate static func name(rebalance value: JSONValue) -> String {
    if let text = value.text { return text.capitalized }
    if let number = value.number { return number.formatted() }
    return value == .bool(true) ? "On" : "Off"
  }
}

/// A number between a model's limits, by slider or typed, with its own put back in a tap.
private struct Setting: View {
  let title: String
  @Binding var value: Double?
  let own: Double
  let range: ClosedRange<Double>
  let step: Double
  let digits: Int

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      HStack {
        Text(title)
        Spacer()
        if value != nil { Button("Default") { value = nil }.buttonStyle(.borderless).font(.subheadline).accessibilityLabel("Default \(title)") }
        NumberField(title: title, value: Binding { value ?? own } set: { value = abs($0 - own) < step / 2 ? nil : $0 }, range: range, digits: digits)
      }
      // Drawn without the step, as SwiftUI marks each one, and rounded to it instead.
      Slider(value: Binding { min(max(value ?? own, range.lowerBound), range.upperBound) } set: {
        let next = ($0 / step).rounded() * step
        value = abs(next - own) < step / 2 ? nil : next
      }, in: range) { Text(title) }
        .labelsHidden()
    }
  }
}

// MARK: Generate

private struct GenerateBar: View {
  @Bindable var composer: Composer
  let generate: () -> Void

  var body: some View {
    VStack(spacing: 8) {
      if let failure = composer.failure {
        Label(failure, systemImage: "exclamationmark.triangle.fill").foregroundStyle(.red).font(.footnote)
      } else if let blocker = composer.blocker {
        HStack(spacing: 8) {
          Text(blocker).foregroundStyle(.secondary)
          if let other { Button("Switch to \(other.name)") { composer.draft.move(to: other) }.buttonStyle(.borderless) }
        }
        .font(.footnote)
      } else if let text = estimate {
        Text(text).font(.footnote).foregroundStyle(.secondary).monospacedDigit()
      }
      Button(action: generate) {
        HStack {
          if composer.sending { ProgressView().controlSize(.small) } else { Image(systemName: "sparkles") }
          Text(composer.action).contentTransition(.numericText()).moves(with: composer.action)
        }
        .frame(maxWidth: .infinity)
      }
      .prominent()
      .controlSize(.large)
      .disabled(composer.blocker != nil || composer.sending)
      .keyboardShortcut(.return, modifiers: .command)
      .accessibilityIdentifier("generate")
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 8)
    // It stands over the draft, which needs the room at the largest sizes.
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
    .task(id: composer.estimated) { await composer.readEstimate() }
  }

  /// Another model to run on, where this one can't.
  private var other: MediaModel? {
    guard let model = composer.model, !model.runs else { return nil }
    return Catalogue.first(composer.models.filter { $0.id != model.id && $0.runs })
  }

  private var estimate: String? {
    guard let estimate = composer.estimate, let seconds = estimate.seconds, seconds > 0 else { return nil }
    let time = Self.time(seconds)
    if let wait = estimate.wait, wait >= 5 { return "About \(time), after a wait of \(Self.time(wait))" }
    return "About \(time)"
  }

  private static func time(_ seconds: Double) -> String {
    Duration.seconds(max(1, seconds.rounded())).formatted(.units(allowed: [.hours, .minutes, .seconds], width: .abbreviated, maximumUnitCount: 2))
  }
}

/// Changes and LoRAs offered beneath a prompt the assistant wrote, until it is typed over.
private struct ReviewRow: View {
  @Environment(Session.self) private var session
  let composer: Composer

  var body: some View {
    if let review = composer.review, composer.busy == nil, review.prompt == composer.draft.prompt,
      review.reading > 0 || !review.changes.isEmpty || !review.loras.isEmpty
    {
      HStack(spacing: 8) {
        ScrollView(.horizontal) {
          HStack(spacing: 8) {
            ForEach(review.loras, id: \.name) { pick in
              let on = composer.draft.loras.contains { $0.name == pick.name }
              Button(session.catalogue.loras[pick.name]?.name ?? pick.name, systemImage: on ? "checkmark" : "square.stack.3d.up") {
                composer.toggle(lora: pick)
              }
              .accessibilityAddTraits(on ? .isSelected : [])
              .help(pick.reason)
            }
            ForEach(review.changes, id: \.label) { step in
              Button(step.label, systemImage: "sparkles") { composer.change(step.request) }.help(step.brief ?? step.request)
            }
            if review.reading > 0 {
              ProgressView().controlSize(.small)
              if review.changes.isEmpty, review.loras.isEmpty { Text("Reviewing prompt…").foregroundStyle(.secondary) }
            }
          }
          .chip()
          .controlSize(.small)
        }
        .scrollIndicators(.hidden)
        Button("Dismiss Suggestions", systemImage: "xmark") { composer.endReview() }.labelStyle(.iconOnly).buttonStyle(.borderless)
      }
      .accessibilityElement(children: .contain)
      .accessibilityLabel("Prompt Review")
    }
  }
}
