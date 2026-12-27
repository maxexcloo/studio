import StudioKit
import SwiftUI

/// What a new comparison starts from: a draft, a draft whose LoRAs vary, or an earlier comparison's setup.
enum CompareStart: Hashable {
  case draft(Draft)
  case loras(Draft)
  case comparison(Int)
}

/// Sets up a comparison of images: one thing varies across a set of runs that open side by side.
struct CompareSetup: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.dismiss) private var dismiss

  let start: CompareStart

  @State private var draft = Draft()
  @State private var comparing = Comparing()
  @State private var prompts = ""
  @State private var aspect = ""
  /// The LoRAs the model takes, once read.
  @State private var fits: [String]?
  @State private var ready = false
  @State private var failure: String?
  @State private var refused: String?
  /// Whether words were typed, which a tap outside the sheet must not lose.
  @State private var edited = false

  private var catalogue: Catalogue { session.catalogue }
  private var models: [MediaModel] { catalogue.offered(.image, keeping: draft.model) }
  private var model: MediaModel? { catalogue.model(draft.model) }
  private var prompt: String { draft.prompt.trimmingCharacters(in: .whitespacesAndNewlines) }
  private var problem: String? { comparing.problem(on: model, all: models, prompt: prompt) }

  /// Only what the model can vary, and the axis already chosen.
  private var axes: [Comparing.Axis] {
    Comparing.Axis.allCases.filter { axis in
      switch axis {
      case _ where axis == comparing.axis: true
      case .lora: model?.caps.loras == true && session.me?.access.features["loras"] != false
      case .size: model?.cloud == false && sizes.count > 1
      default: true
      }
    }
  }

  private struct Size: Identifiable {
    let name: String
    let value: String
    var id: String { name }
  }

  private var sizes: [Size] {
    guard let caps = model?.caps else { return [] }
    return ModelProfile.tiers(caps).map { Size(name: $0.name, value: ModelProfile.size(aspect, tier: $0, caps)) }
  }

  var body: some View {
    NavigationStack {
      Group {
        if let failure {
          LoadFailure(message: failure) { await open() }
        } else if ready {
          form
        } else {
          ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        }
      }
      .navigationTitle("Comparison")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() } }
        ToolbarItem(placement: .confirmationAction) {
          AsyncButton(comparing.runs > 0 ? "Compare · \(comparing.runs)" : "Compare", action: run)
            .disabled(!ready || problem != nil)
        }
      }
    }
    .presentationDetents([.large])
    .presentationSizing(.form)
    .interactiveDismissDisabled(edited)
    #if os(macOS)
      .frame(width: 520, height: 600)
    #endif
    .task(id: catalogue.loaded) { await open() }
    .task(id: draft.model) {
      guard let model, model.caps.loras == true else { return fits = [] }
      fits = nil
      fits = try? await catalogue.loras(for: model.id)
    }
  }

  private var form: some View {
    Form {
      Section {
        Picker("Vary", selection: Binding { comparing.axis } set: { begin($0) }) {
          ForEach(axes) { Label($0.title, systemImage: $0.symbol).tag($0) }
        }
        .accessibilityIdentifier("vary")
      } footer: {
        if let text = refused ?? problem {
          Text(text).foregroundStyle(refused == nil ? AnyShapeStyle(.secondary) : AnyShapeStyle(.red))
        }
      }
      switch comparing.axis {
      case .lora: loras
      case .model: modelChecks
      case .prompt: promptLines
      case .matrix:
        promptLines
        rounds
        modelChecks
      case .size: resolutions
      case .seed: seeds
      }
      shared
    }
    .formStyle(.grouped)
    .onChange(of: comparing) { remember(); refused = nil }
    .onChange(of: draft) { refused = nil }
    .onChange(of: [draft.prompt, prompts]) { edited = true }
    .sensoryFeedback(.selection, trigger: comparing.runs)
  }

  // MARK: What every run shares

  @ViewBuilder private var shared: some View {
    Section(comparing.axis == .prompt || comparing.axis == .matrix ? "Every Run" : "Prompt") {
      if comparing.axis != .prompt, comparing.axis != .matrix {
        TextField("Prompt", text: $draft.prompt, prompt: Text("Describe an image…"), axis: .vertical)
          .labelsHidden()
          .accessibilityLabel("Prompt")
          .lineLimit(2...8)
          .accessibilityIdentifier("prompt")
      }
      if comparing.axis != .model, comparing.axis != .matrix {
        Picker("Model", selection: Binding { draft.model } set: { choose($0) }) {
          ForEach(families, id: \.name) { family in
            Section(family.name) { ForEach(family.models) { Text($0.name).tag($0.id) } }
          }
        }
      }
      Picker("Shape", selection: $aspect) {
        ForEach(ModelProfile.aspects(video: false, listed: model?.aspects ?? []), id: \.self) { Text($0) }
      }
      .onChange(of: aspect) { reshape() }
    }
  }

  private var families: [(name: String, models: [MediaModel])] {
    Dictionary(grouping: models, by: \.family).sorted { $0.key.localizedStandardCompare($1.key) == .orderedAscending }
      .map { ($0.key, $0.value.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }) }
  }

  // MARK: Axes

  private var modelChecks: some View {
    ForEach(families, id: \.name) { family in
      Section(family.name) {
        ForEach(family.models) { model in
          CheckRow(title: model.name, detail: model.statusName, on: comparing.models.contains(model.id)) {
            comparing.models.toggle(model.id)
          }
          .disabled(!model.runs && !comparing.models.contains(model.id))
        }
      }
    }
  }

  private var promptLines: some View {
    Section("Prompts") {
      TextField("Prompts", text: $prompts, prompt: Text("One prompt per line"), axis: .vertical)
        .labelsHidden()
        .accessibilityLabel("Prompts")
        .lineLimit(4...12)
        .accessibilityIdentifier("prompts")
        .onChange(of: prompts) {
          comparing.prompts = prompts.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        }
    }
  }

  private var rounds: some View {
    Section {
      Stepper(value: $comparing.count, in: 1...100) { LabeledContent("Images Each", value: comparing.count, format: .number) }
      Toggle(isOn: $comparing.scout) {
        Text("Scout First")
        Text("Makes two images on each model, then waits for you to choose which continue.")
      }
    }
  }

  private var resolutions: some View {
    Section("Resolutions") {
      ForEach(sizes) { size in
        CheckRow(title: size.name, detail: size.value.replacing("x", with: " × "), on: comparing.sizes.contains(size.value)) {
          comparing.sizes.toggle(size.value)
        }
      }
    }
  }

  private var seeds: some View {
    Section {
      Stepper(value: Binding { comparing.seeds.count } set: { comparing.seeds = Comparing.randomSeeds($0) }, in: 2...100) {
        LabeledContent("Seeds", value: comparing.seeds.count, format: .number)
      }
      Button("New Seeds", systemImage: "dice") { comparing.seeds = Comparing.randomSeeds(comparing.seeds.count) }
    }
  }

  @ViewBuilder private var loras: some View {
    ForEach($comparing.loras) { $lora in
      let info = catalogue.loras[lora.name]
      Section {
        Strengths(values: $lora.strengths)
      } header: {
        HStack {
          Text(info?.name ?? lora.name)
          Spacer()
          Button("Remove", systemImage: "xmark.circle.fill") { comparing.loras.removeAll { $0.name == lora.name } }
            .labelStyle(.iconOnly)
            .buttonStyle(.borderless)
            .foregroundStyle(.secondary)
            .accessibilityLabel("Remove \(info?.name ?? lora.name)")
        }
      } footer: {
        if let range = info?.range { Text("Suggested \(plain(range.lowerBound)) to \(plain(range.upperBound))") }
      }
    }
    Section {
      NavigationLink {
        LoraChecks(ids: fits, chosen: Set(comparing.loras.map(\.name))) { id in
          if let at = comparing.loras.firstIndex(where: { $0.name == id }) {
            comparing.loras.remove(at: at)
          } else {
            comparing.loras.append(.init(name: id, strengths: Comparing.sweep(catalogue.loras[id]?.range)))
          }
        }
      } label: {
        Label(comparing.loras.isEmpty ? "Choose LoRAs" : "Add or Remove LoRAs", systemImage: "plus")
      }
      if comparing.loras.count > 1 {
        Toggle(isOn: $comparing.mix) {
          Text("Mix Selected LoRAs")
          Text("Runs every combination of the strengths.")
        }
      }
      Toggle(isOn: $comparing.without) {
        Text("Include Without")
        Text("Adds a run with them off.")
      }
    }
  }

  // MARK: Setting up

  private func open() async {
    guard !ready, catalogue.loaded else { return }
    failure = nil
    let last = LastComparing.read()
    do {
      switch start {
      case .draft(let given):
        draft = given
      case .loras(let given):
        draft = given
        comparing.axis = .lora
        comparing.loras = stack
      case .comparison(let id):
        let run = try await session.send(API.getCompareComparisonsRecreate(id: id))
        draft = Draft(run)
        if let set = Comparing(run) {
          comparing = set
          if set.axis == .prompt { draft.prompt = run.prompt }
          if set.axis == .seed || set.axis == .matrix { draft.seed = nil }
        }
      }
    } catch is CancellationError {
      return
    } catch {
      failure = error.localizedDescription
      return
    }
    // A model that has gone, or none chosen, gives way to the usual one.
    if catalogue.model(draft.model) == nil {
      let usual = catalogue.work.flatMap { catalogue.model($0.imageModel) }
      draft.model = (usual ?? Catalogue.first(models))?.id ?? ""
    }
    let sides = ModelProfile.sides(draft.size) ?? model?.caps.defaultSize.flatMap(ModelProfile.sides)
    aspect = sides.map { ModelProfile.aspect($0.w, $0.h) } ?? "1:1"
    if comparing.runs < 2 { begin(axes(for: last.axis), last: last) }
    prompts = comparing.prompts.joined(separator: "\n")
    ready = true
  }

  private func axes(for wanted: Comparing.Axis) -> Comparing.Axis { axes.contains(wanted) ? wanted : .model }

  /// Starts an axis from what was last chosen on it, as far as it is still offered.
  private func begin(_ axis: Comparing.Axis, last: LastComparing = .read()) {
    var next = Comparing()
    next.axis = axis
    let kept = last.models.filter { id in models.contains { $0.id == id } }
    switch axis {
    case .model, .matrix:
      next.models = kept.isEmpty ? [draft.model].filter { !$0.isEmpty } : kept
      if axis == .matrix { next.prompts = lines }
    case .prompt: next.prompts = lines
    case .size: next.sizes = sizes.filter { last.sizes.contains($0.name) }.map(\.value)
    case .seed: next.seeds = Comparing.randomSeeds(max(2, last.seeds))
    case .lora:
      next.loras = last.loras.isEmpty ? stack : last.loras
      next.mix = last.mix
      next.without = last.without
    }
    comparing = next
    prompts = next.prompts.joined(separator: "\n")
  }

  /// The draft's LoRAs, each across its own range.
  private var stack: [Comparing.Lora] {
    draft.loras.filter(\.enabled).map { Comparing.Lora(name: $0.name, strengths: Comparing.sweep(catalogue.loras[$0.name]?.range)) }
  }

  /// The prompts typed so far, else the one prompt.
  private var lines: [String] { comparing.prompts.isEmpty ? [prompt].filter { !$0.isEmpty } : comparing.prompts }

  private func remember() {
    var last = LastComparing.read()
    last.axis = comparing.axis
    switch comparing.axis {
    case .model, .matrix: last.models = comparing.models
    case .size: last.sizes = sizes.filter { comparing.sizes.contains($0.value) }.map(\.name)
    case .seed: last.seeds = comparing.seeds.count
    case .lora: (last.loras, last.mix, last.without) = (comparing.loras, comparing.mix, comparing.without)
    case .prompt: break
    }
    last.save()
  }

  private func choose(_ id: String) {
    guard let next = catalogue.model(id) else { return }
    draft.move(to: next)
    reshape()
  }

  /// Keeps the chosen shape and resolutions as the model or shape under them changes.
  private func reshape() {
    guard let caps = model?.caps else { return }
    let names = LastComparing.read().sizes
    let size = ModelProfile.size(aspect, tier: nil, caps)
    draft.size = size == caps.defaultSize ? "" : size
    if comparing.axis == .size { comparing.sizes = sizes.filter { names.contains($0.name) }.map(\.value) }
  }

  private func run() async {
    guard let model = model ?? Catalogue.first(models) else { return }
    var sending = draft
    if let fits { sending.loras.removeAll { !fits.contains($0.name) } }
    let base = CompareVariantInputInput(
      kind: "image", model: model.id, provider: model.provider, settings: sending.request(on: model, count: 1, seconds: 0))
    let input = comparing.input(base, prompt: prompt)
    await session.perform {
      // A comparison of prompts is checked on its first, as it runs none of the draft's own.
      var checked = base.settings ?? StoreJobInputInput()
      checked.prompt = input.prompt
      let check = try await session.send(
        API.postJobsCheck(body: HttpapiJobFormInput(kind: base.kind, model: base.model, provider: base.provider, request: checked)))
      guard check.problems.isEmpty else { return refused = check.problems.map(\.message).joined(separator: " ") }
      let made = try await session.send(API.postCompareComparisons(body: input))
      dismiss()
      router.open(.comparison(made.id))
    }
  }
}

extension Draft {
  /// The first variant's prompt, model and settings.
  init(_ run: CompareRunInput) {
    let first = run.variants.first
    let settings = first?.settings.flatMap { given in
      try? JSONDecoder().decode(StoreSettings.self, from: JSONEncoder().encode(given))
    }
    self.init()
    if let settings {
      self.init(
        settings: settings, prompt: first?.settings?.prompt ?? run.prompt, model: first?.model ?? "",
        kind: first?.kind.hasSuffix("video") == true ? .video : .image)
    } else {
      prompt = run.prompt
      model = first?.model ?? ""
    }
  }
}

extension Array where Element: Equatable {
  fileprivate mutating func toggle(_ element: Element) {
    if let at = firstIndex(of: element) { remove(at: at) } else { append(element) }
  }
}

/// A row that is on or off, with a tick.
struct CheckRow: View {
  let title: String
  var detail = ""
  let on: Bool
  let toggle: () -> Void

  var body: some View {
    Button(action: toggle) {
      HStack {
        Text(title)
        Spacer()
        if !detail.isEmpty { Text(detail).foregroundStyle(.secondary).monospacedDigit() }
        Image(systemName: "checkmark").fontWeight(.semibold).foregroundStyle(.tint).opacity(on ? 1 : 0)
      }
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityAddTraits(on ? .isSelected : [])
  }
}

/// The LoRAs a model takes, to pick several of.
private struct LoraChecks: View {
  @Environment(Session.self) private var session
  let ids: [String]?
  @State var chosen: Set<String>
  let toggle: (String) -> Void

  @State private var search = ""

  private struct Entry: Identifiable {
    let id: String
    let name: String
    let detail: String
  }

  private var entries: [Entry] {
    let loras = session.catalogue.loras
    return (ids ?? [])
      .filter { chosen.contains($0) || loras[$0].map { !$0.hidden && !$0.unreviewed } ?? true }
      .map { Entry(id: $0, name: loras[$0]?.name ?? $0, detail: loras[$0]?.family ?? "") }
      .filter { search.isEmpty || $0.name.localizedStandardContains(search) }
      .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
  }

  var body: some View {
    List(entries) { entry in
      CheckRow(title: entry.name, detail: entry.detail, on: chosen.contains(entry.id)) {
        if chosen.remove(entry.id) == nil { chosen.insert(entry.id) }
        toggle(entry.id)
      }
    }
    .overlay {
      if ids == nil {
        ProgressView()
      } else if entries.isEmpty {
        if search.isEmpty {
          ContentUnavailableView("No LoRAs for This Model", systemImage: "slider.horizontal.3")
        } else {
          ContentUnavailableView.search(text: search)
        }
      }
    }
    .searchable(text: $search, prompt: "Search LoRAs")
    .safeAreaInset(edge: .bottom) { NotReviewed(count: session.catalogue.unreviewed(among: ids, keeping: chosen), page: .loras) }
    .navigationTitle("LoRAs")
  }
}

/// Strengths as chips, each removable, and a field that adds one.
private struct Strengths: View {
  @Binding var values: [Double]
  @State private var text = ""

  private var typed: Double? {
    Double(text.trimmingCharacters(in: .whitespaces).replacing(",", with: ".")).flatMap { $0 > 0 && $0 <= 2 ? $0 : nil }
  }

  var body: some View {
    ScrollView(.horizontal) {
      HStack(spacing: 8) {
        ForEach(values, id: \.self) { value in
          Button { values.removeAll { $0 == value } } label: {
            HStack(spacing: 4) {
              Text(plain(value)).monospacedDigit()
              Image(systemName: "xmark").font(.caption2.bold()).foregroundStyle(.secondary)
            }
          }
          .buttonStyle(.bordered)
          .buttonBorderShape(.capsule)
          .tint(.primary)
          .accessibilityLabel("Remove \(plain(value))")
        }
      }
    }
    .scrollIndicators(.hidden)
    HStack {
      TextField("Add Strength", text: $text, prompt: Text("Add Strength"))
        #if os(iOS)
          .keyboardType(.decimalPad)
        #endif
        .onSubmit(add)
      Button("Add", action: add).disabled(typed == nil).buttonStyle(.borderless)
    }
  }

  private func add() {
    guard let typed else { return }
    values = Set(values + [typed]).sorted()
    text = ""
  }
}
