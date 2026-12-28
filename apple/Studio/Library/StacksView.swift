import StudioKit
import SwiftUI

/// LoRAs kept together under a name, and those the person often likes together.
struct StacksView: View {
  @AppStorage("appearance.accent") private var accent = "studio"
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.dynamicTypeSize) private var type

  @State private var naming: StoreLoRAStack?
  @State private var name = ""

  private var library: Library { session.library }
  private var saved: [StoreLoRAStack] { session.catalogue.preferences?.loraStacks ?? [] }

  /// A stack as its row says it.
  private struct Row: Identifiable, Equatable {
    let id: String
    let title: String
    let line: String
    let covers: [Int?]
    let loras: [StoreLoRA]
    var liked = 0
  }

  @State private var mine: [Row] = []
  @State private var often: [Row] = []

  /// What the rows are made from.
  private struct Arranging: Equatable {
    let saved: [StoreLoRAStack]
    let liked: [LibraryLikedStack]
    let loras: [LibraryRow]
  }

  private func arrange() {
    func key(_ loras: [StoreLoRA]) -> [String] { loras.map(\.name).sorted() }
    func row(_ title: String, _ loras: [StoreLoRA], liked: Int = 0) -> Row {
      Row(
        id: liked > 0 ? key(loras).joined(separator: "\n") : title, title: title,
        line: loras.map { "\(self.title($0)) \($0.strength.formatted())" }.joined(separator: ", "),
        covers: loras.prefix(3).map { library.row(.loras, $0.name)?.cover }, loras: loras, liked: liked)
    }
    let known = Set(saved.map { key($0.loras) })
    mine = saved.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }.map { row($0.name, $0.loras) }
    often = library.liked.filter { !known.contains(key($0.loras)) }
      .map { row($0.loras.map(title).joined(separator: " + "), $0.loras, liked: $0.liked) }
  }

  private func title(_ lora: StoreLoRA) -> String { library.row(.loras, lora.name)?.name ?? lora.name }

  var body: some View {
    List {
      if !mine.isEmpty { Section("Saved") { ForEach(mine) { row($0) } } }
      if !often.isEmpty { Section("Often Liked") { ForEach(often) { row($0) } } }
    }
    .overlay {
      if mine.isEmpty, often.isEmpty {
        if library.loaded {
          ContentUnavailableView(
            "No Stacks", systemImage: LibraryList.stacks.symbol,
            description: Text("Save the LoRAs you use together from the composer."))
        } else if let problem = library.problem {
          LoadFailure(message: problem) { await library.load() }
        } else {
          ProgressView()
        }
      }
    }
    .animation(.snappy, value: mine)
    .onChange(of: Arranging(saved: saved, liked: library.liked, loras: library.loras), initial: true) { arrange() }
    .navigationTitle("Stacks")
    .task { await library.start() }
    .alert("Save Stack", isPresented: $naming.presence(), presenting: naming) { stack in
      TextField("Name", text: $name)
      Button("Cancel", role: .cancel) {}
      Button("Save") { store(saved + [StoreLoRAStack(name: String(name.trimmed.prefix(60)), loras: stack.loras)]) }
        .disabled(name.trimmed.isEmpty || saved.contains { $0.name.lowercased() == name.trimmed.lowercased() })
    } message: { stack in
      Text(stack.loras.map(title).joined(separator: ", "))
    }
  }

  private func row(_ stack: Row) -> some View {
    let beside = type.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 12))
    return beside {
      Button { router.sheet = .composer(library.draft(stack.loras)) } label: {
        beside {
          HStack(spacing: -18) {
            ForEach(stack.covers.indices, id: \.self) { index in
              Cover(id: stack.covers[index], symbol: "wand.and.sparkles", width: 44)
                .background(.background)
                .clipShape(.rect(cornerRadius: 10))
                .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(.background, lineWidth: 1.5) }
            }
          }
          VStack(alignment: .leading, spacing: 3) {
            Text(stack.title).font(.body.weight(.medium)).lineLimit(2)
            Text(stack.line).font(.subheadline).foregroundStyle(.secondary).lineLimit(type.isAccessibilitySize ? nil : 2)
            if stack.liked > 0 {
              Text("Liked ^[\(stack.liked) time](inflect: true).").font(.caption).foregroundStyle(.secondary)
            }
          }
          Spacer(minLength: 0)
        }
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .accessibilityHint("Opens the composer with these LoRAs.")
      change(stack)
        .labelStyle(TallTitle())
        .buttonStyle(.light)
        .foregroundStyle(stack.liked > 0 ? AnyShapeStyle(.tint) : AnyShapeStyle(.red))
    }
    .swipeActions { change(stack).tint(stack.liked > 0 ? StoreAccent(rawValue: accent).color : .red) }
    .contextMenu {
      Button("Use in Composer", systemImage: "sparkles") { router.sheet = .composer(library.draft(stack.loras)) }
      change(stack)
    }
  }

  @ViewBuilder private func change(_ stack: Row) -> some View {
    if stack.liked > 0 {
      Button("Save Stack…", systemImage: "bookmark") { ask(stack.loras) }
    } else {
      Button("Delete", systemImage: "trash", role: .destructive) { delete(stack.title) }
    }
  }

  private func ask(_ loras: [StoreLoRA]) {
    name = String(loras.map(title).joined(separator: " + ").prefix(60)).trimmed
    naming = StoreLoRAStack(name: name, loras: loras)
  }

  private func delete(_ name: String) {
    guard let before = saved.first(where: { $0.name == name }) else { return }
    store(saved.filter { $0.name != name })
    // Beside any saved since.
    session.say("Stack deleted") { store(saved.filter { $0.name != name } + [before]) }
  }

  private func store(_ stacks: [StoreLoRAStack]) {
    session.catalogue.save(
      StorePreferencesInput(
        loraStacks: stacks.map { stack in
          StoreLoRAStackInput(
            loras: stack.loras.map { StoreLoRAInput(name: $0.name, strength: $0.strength, triggers: $0.triggers) }, name: stack.name)
        }))
  }
}

nonisolated extension StoreLoRA: @retroactive Hashable {
  public func hash(into hasher: inout Hasher) { hasher.combine(name) }
}

nonisolated extension StoreLoRAStack {
  init(name: String, loras: [StoreLoRA]) {
    let fields = JSONValue.object([
      "name": .string(name),
      "loras": .array(
        loras.map {
          .object(["name": .string($0.name), "strength": .number($0.strength), "triggers": .array($0.triggers.map(JSONValue.string))])
        }),
    ])
    self = try! JSONDecoder().decode(Self.self, from: JSONEncoder().encode(fields))
  }
}

/// An action's name with room for a thumb around it.
private struct TallTitle: LabelStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.title.font(.subheadline).frame(minHeight: 44)
  }
}
