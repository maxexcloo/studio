import StudioKit
import SwiftUI

/// The LoRAs the model takes, each ticked while it is in the draft, and stacks of several.
struct LoraPicker: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  let composer: Composer
  /// The one a choice takes the place of.
  var replacing: String?

  private enum Order: String, CaseIterable, Identifiable {
    case name = "Name A–Z"
    case reversed = "Name Z–A"
    case liked = "Liked First"
    case disliked = "Disliked First"
    case most = "Most Used"
    case least = "Least Used"

    var id: Self { self }
  }

  /// What the list is made from, so it is sorted once for each change rather than each time it draws.
  private struct Inputs: Equatable {
    var search: String
    var order: Order
    var family: String
    var all: Bool
    var fits: [String]?
    var records: Int
    var uses: [String: Int]
    var rated: Bool
  }

  private struct Row: Identifiable, Equatable {
    let lora: LoraInfo
    let family: String
    let about: String
    let cover: Int?

    var id: String { lora.id }
  }

  private struct Stack: Identifiable {
    let stack: StoreLoRAStack
    let words: String
    let fits: Bool

    var id: String { stack.name }
  }

  @AppStorage("composer.loras.order") private var order = Order.name
  @State private var search = ""
  @State private var family = ""
  @State private var all = false
  @State private var ids: [String]?
  @State private var uses: [String: LibraryLoraUse] = [:]
  @State private var rows: [Row] = []
  @State private var families: [String] = []
  /// Combinations the account likes most, besides those it saved.
  @State private var liked: [LibraryLikedStack] = []
  @State private var failure: String?
  /// The LoRAs being named as a stack.
  @State private var naming: [StoreLoRAInput]?
  @State private var name = ""

  private var rates: Bool { session.has(plugin: "taste") }
  private var on: [Draft.Lora] { composer.draft.loras.filter(\.enabled) }
  private var taken: Bool { saved.contains { $0.name.caseInsensitiveCompare(name.trimmed) == .orderedSame } }
  private var saved: [StoreLoRAStack] { session.catalogue.preferences?.loraStacks ?? [] }

  private var inputs: Inputs {
    Inputs(
      search: search, order: order, family: family, all: all, fits: ids, records: session.catalogue.loras.count,
      uses: uses.mapValues(\.uses), rated: session.library.loaded)
  }

  var body: some View {
    List {
      Section { choices }
      if search.isEmpty, replacing == nil {
        stackRows
        likedRows
      }
      Section("LoRAs") {
        ForEach(rows) { row in line(row) }
      }
    }
    .buttonStyle(.plain)
    .overlay {
      if let failure {
        LoadFailure(message: failure, retry: load)
      } else if ids == nil {
        ProgressView()
      } else if rows.isEmpty {
        if search.isEmpty { ContentUnavailableView("No LoRAs Fit This Model", systemImage: "square.stack.3d.up") } else { ContentUnavailableView.search(text: search) }
      }
    }
    .searchable(text: $search, prompt: "Search LoRAs")
    .safeAreaInset(edge: .bottom) {
      NotReviewed(count: session.catalogue.unreviewed(among: ids, keeping: Set(composer.draft.loras.map(\.name))), page: .loras)
    }
    .navigationTitle(replacing == nil ? "LoRAs" : "Replace LoRA")
    .toolbar {
      if replacing == nil {
        ToolbarItem(placement: .primaryAction) {
          if session.catalogue.writes, !composer.draft.prompt.isEmpty {
            Button("Suggest LoRAs", systemImage: "sparkles") { composer.suggestLoras() }
              .disabled(composer.busy != nil)
              .help("Suggest LoRAs for the Prompt")
          }
        }
        ToolbarItem(placement: .primaryAction) {
          Button("Save Stack", systemImage: "bookmark") {
            ask(on.map { StoreLoRAInput(name: $0.name, strength: $0.strength, triggers: $0.triggers) })
          }
          .disabled(on.isEmpty)
          .help("Save the LoRAs That Are On as a Stack")
        }
      }
    }
    .alert("Save Stack", isPresented: $naming.presence()) {
      TextField("Name", text: $name)
      Button("Cancel", role: .cancel) {}
      Button("Save") { if let naming { keep(naming, as: name.trimmed) } }.disabled(name.trimmed.isEmpty || taken)
    } message: {
      Text(taken ? "Another stack has that name." : "Keeps these LoRAs with their strengths.")
    }
    .task { await load() }
    .task { if rates { await session.library.start() } }
    .task(id: inputs) { arrange() }
  }

  private var choices: some View {
    ScrollView(.horizontal) {
      HStack(spacing: 8) {
        Picker("Show", selection: $all) {
          Text("Fits This Model").tag(false)
          Text("All LoRAs").tag(true)
        }
        if all, families.count > 1 {
          Picker("Family", selection: $family) {
            Text("All Families").tag("")
            ForEach(families, id: \.self) { Text($0).tag($0) }
          }
        }
        Picker("Sort", selection: $order) {
          ForEach(Order.allCases.filter { rates || ($0 != .liked && $0 != .disliked) }) { Text($0.rawValue).tag($0) }
        }
      }
      .pickerStyle(.menu)
      .labelsHidden()
      .fixedSize()
    }
    .scrollIndicators(.hidden)
  }

  private func line(_ row: Row) -> some View {
    let lora = row.lora
    let chosen = composer.draft.loras.contains { $0.name == lora.id }
    let rating = rates ? session.library.ratings[lora.id] : nil
    return HStack(spacing: 12) {
      Button { choose(lora) } label: {
        HStack(spacing: 12) {
          Group {
            if let cover = row.cover {
              MediaImage(id: cover, size: CGSize(width: 52, height: 52))
            } else {
              Image(systemName: "square.stack.3d.up").foregroundStyle(.secondary).frame(width: 52, height: 52).background(.quaternary)
            }
          }
          .clipShape(.rect(cornerRadius: 8))
          VStack(alignment: .leading, spacing: 2) {
            Text(lora.name).lineLimit(2)
            if !lora.summary.isEmpty { Text(lora.summary).font(.footnote).foregroundStyle(.secondary).lineLimit(2) }
            if !row.about.isEmpty { Text(row.about).font(.caption).foregroundStyle(.secondary) }
          }
          Spacer(minLength: 0)
          Image(systemName: chosen ? "checkmark.circle.fill" : "circle")
            .foregroundStyle(chosen ? AnyShapeStyle(.tint) : AnyShapeStyle(.tertiary))
            .font(.title3)
        }
        .contentShape(.rect)
      }
      .disabled(replacing == nil ? !chosen && composer.enabledLoras >= Composer.mostLoras : chosen)
      .accessibilityAddTraits(chosen ? .isSelected : [])
      if rates, replacing == nil {
        Button("Like \(lora.name)", systemImage: rating == true ? "hand.thumbsup.fill" : "hand.thumbsup") { session.library.rate(lora.id, true) }
          .foregroundStyle(rating == true ? AnyShapeStyle(.tint) : AnyShapeStyle(.secondary))
          .accessibilityAddTraits(rating == true ? .isSelected : [])
        Button("Dislike \(lora.name)", systemImage: rating == false ? "hand.thumbsdown.fill" : "hand.thumbsdown") { session.library.rate(lora.id, false) }
          .foregroundStyle(rating == false ? AnyShapeStyle(.tint) : AnyShapeStyle(.secondary))
          .accessibilityAddTraits(rating == false ? .isSelected : [])
      }
    }
    .labelStyle(.iconOnly)
  }

  // MARK: Stacks

  @State private var stacks: [Stack] = []

  @ViewBuilder private var stackRows: some View {
    if !stacks.isEmpty {
      Section("Stacks") {
        ForEach(stacks) { entry in
          HStack(spacing: 16) {
            Button { apply(entry.stack.loras) } label: {
              VStack(alignment: .leading, spacing: 2) {
                Text(entry.stack.name)
                Text(entry.words).font(.footnote).foregroundStyle(.secondary).lineLimit(2)
              }
              .frame(maxWidth: .infinity, alignment: .leading)
              .contentShape(.rect)
            }
            .disabled(!entry.fits)
            Button("Update \(entry.stack.name)", systemImage: "square.and.arrow.down") { update(entry.stack.name) }
              .help("Update With the LoRAs That Are On")
              .disabled(on.isEmpty)
            Button("Delete \(entry.stack.name)", systemImage: "trash") { remove(entry.stack.name) }
              .help("Delete Stack")
          }
          .labelStyle(.iconOnly)
          .swipeActions { Button("Delete", systemImage: "trash", role: .destructive) { remove(entry.stack.name) } }
        }
      }
    }
  }

  @ViewBuilder private var likedRows: some View {
    if !liked.isEmpty {
      Section("Often Liked") {
        ForEach(Array(liked.enumerated()), id: \.offset) { _, stack in
          HStack(spacing: 16) {
            Button { apply(stack.loras) } label: {
              VStack(alignment: .leading, spacing: 2) {
                Text(names(stack.loras).joined(separator: " + "))
                Text("Liked \(stack.liked) times").font(.footnote).foregroundStyle(.secondary)
              }
              .frame(maxWidth: .infinity, alignment: .leading)
              .contentShape(.rect)
            }
            Button("Save Stack", systemImage: "bookmark") { ask(input(stack.loras)) }.labelStyle(.iconOnly).help("Save as a Stack")
          }
        }
      }
    }
  }

  private func names(_ loras: [StoreLoRA]) -> [String] { loras.map { session.catalogue.loras[$0.name]?.name ?? $0.name } }

  private func input(_ loras: [StoreLoRA]) -> [StoreLoRAInput] {
    loras.map { StoreLoRAInput(name: $0.name, strength: $0.strength, triggers: $0.triggers) }
  }

  private func ask(_ loras: [StoreLoRAInput]) {
    name = String(loras.map { session.catalogue.loras[$0.name]?.name ?? $0.name }.joined(separator: " + ").prefix(60))
    naming = loras
  }

  private func keep(_ loras: [StoreLoRAInput], as name: String) {
    let others = saved.filter { $0.name != name }.map { StoreLoRAStackInput(loras: input($0.loras), name: $0.name) }
    session.catalogue.save(StorePreferencesInput(loraStacks: others + [StoreLoRAStackInput(loras: loras, name: name)]))
    arrangeStacks()
  }

  private func update(_ name: String) {
    let before = saved.first { $0.name == name }
    keep(on.map { StoreLoRAInput(name: $0.name, strength: $0.strength, triggers: $0.triggers) }, as: name)
    session.say("Stack updated") { restore(before) }
  }

  private func remove(_ name: String) {
    let before = saved.first { $0.name == name }
    store(saved.filter { $0.name != name })
    session.say("Stack deleted") { restore(before) }
  }

  /// Puts one back beside any saved since.
  private func restore(_ stack: StoreLoRAStack?) {
    if let stack { store(saved.filter { $0.name != stack.name } + [stack]) }
  }

  private func store(_ stacks: [StoreLoRAStack]) {
    session.catalogue.save(StorePreferencesInput(loraStacks: stacks.map { StoreLoRAStackInput(loras: input($0.loras), name: $0.name) }))
    arrangeStacks()
  }

  private func apply(_ loras: [StoreLoRA]) {
    var next = composer.draft
    next.loras = loras.map { Draft.Lora(name: $0.name, strength: $0.strength, triggers: $0.triggers.isEmpty ? nil : $0.triggers) }
    composer.replace(with: next, why: "LoRAs replaced")
    dismiss()
  }

  // MARK: Reading

  private func load() async {
    guard let model = composer.model else { return }
    do {
      let fits = try await session.catalogue.loras(for: model.id)
      ids = fits
      failure = nil
      arrangeStacks()
      guard let used = try? await session.send(API.getLibraryLorasUsage()) else { return }
      uses = Dictionary(used.items.map { ($0.name, $0) }) { $1 }
      let known = Set(saved.map { Set($0.loras.map(\.name)) })
      liked = used.stacks.filter { stack in
        !known.contains(Set(stack.loras.map(\.name))) && stack.loras.contains { fits.contains($0.name) }
      }
    } catch is CancellationError {
    } catch { failure = error.localizedDescription }
  }

  private func arrangeStacks() {
    let fits = Set(ids ?? [])
    stacks = saved.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }.map { stack in
      let count = stack.loras.count { fits.contains($0.name) }
      let words = count < stack.loras.count ? "\(count) of \(stack.loras.count) fit this model." : names(stack.loras).joined(separator: ", ")
      return Stack(stack: stack, words: words, fits: count > 0)
    }
  }

  private func arrange() {
    guard let ids else { return }
    let catalogue = session.catalogue
    let held = Set(composer.draft.loras.map(\.name))
    let editing = composer.editing
    let offered = (all ? Array(Set(ids).union(catalogue.loras.keys)) : ids).map { catalogue.loras[$0] ?? LoraInfo(unrecorded: $0) }
      .filter { lora in
        held.contains(lora.id) || (!lora.hidden && !lora.unreviewed && lora.role != "speed" && (editing || lora.role != "edit"))
      }
    func family(of lora: LoraInfo) -> String { session.library.row(.loras, lora.id)?.family ?? lora.family }
    families = Set(offered.map(family)).filter { !$0.isEmpty }.sorted { $0.localizedStandardCompare($1) == .orderedAscending }
    let filter = all && families.contains(self.family) ? self.family : ""
    var found = offered.filter { lora in
      (filter.isEmpty || family(of: lora) == filter)
        && (search.isEmpty || ([lora.name, lora.id, lora.summary] + lora.triggers).contains { $0.localizedCaseInsensitiveContains(search) })
    }
    found.sort { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    let ratings = session.library.ratings
    func rank(_ lora: LoraInfo) -> Int {
      switch order {
      case .name, .reversed: 0
      case .liked: ratings[lora.id].map { $0 ? 0 : 2 } ?? 1
      case .disliked: ratings[lora.id].map { $0 ? 2 : 0 } ?? 1
      case .most: -(uses[lora.id]?.uses ?? 0)
      case .least: uses[lora.id]?.uses ?? 0
      }
    }
    if order == .reversed { found.reverse() } else if order != .name {
      // Ties keep their names' order.
      found = found.enumerated().map { (rank($1), $0, $1) }.sorted { ($0.0, $0.1) < ($1.0, $1.1) }.map(\.2)
    }
    rows = found.map { lora in
      let used = uses[lora.id]?.uses ?? 0
      let about = [all ? family(of: lora) : "", used > 0 ? "Used \(used == 1 ? "once" : "\(used.formatted()) times")" : ""]
      return Row(
        lora: lora, family: family(of: lora), about: about.filter { !$0.isEmpty }.joined(separator: " · "),
        cover: lora.cover ?? uses[lora.id].flatMap { $0.latest > 0 ? $0.latest : nil })
    }
    arrangeStacks()
  }

  private func choose(_ lora: LoraInfo) {
    if let replacing {
      composer.swap(lora: replacing, for: lora)
      dismiss()
    } else if composer.draft.loras.contains(where: { $0.name == lora.id }) {
      composer.draft.loras.removeAll { $0.name == lora.id }
    } else {
      composer.draft.loras.append(Draft.Lora(name: lora.id, strength: lora.strength))
    }
  }
}
