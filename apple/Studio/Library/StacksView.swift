import StudioKit
import SwiftUI

/// LoRAs kept together under a name, and those the person often likes together.
struct StacksView: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router

  @State private var naming: StoreLoRAStack?
  @State private var name = ""
  @State private var notice: UndoNotice?

  private var library: Library { session.library }
  private var saved: [StoreLoRAStack] {
    (session.catalogue.preferences?.loraStacks ?? []).sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
  }
  private var liked: [LibraryLikedStack] {
    let known = Set(saved.map { key($0.loras) })
    return library.liked.filter { !known.contains(key($0.loras)) }
  }

  private func key(_ loras: [StoreLoRA]) -> [String] { loras.map(\.name).sorted() }
  private func title(_ lora: StoreLoRA) -> String { library.row(.loras, lora.name)?.name ?? lora.name }

  var body: some View {
    List {
      if !saved.isEmpty {
        Section("Saved") {
          ForEach(saved, id: \.name) { stack in
            row(stack.name, stack.loras)
              .swipeActions { Button("Delete", systemImage: "trash", role: .destructive) { delete(stack) } }
              .contextMenu {
                use(stack.loras)
                Section { Button("Delete", systemImage: "trash", role: .destructive) { delete(stack) } }
              }
          }
        }
      }
      if !liked.isEmpty {
        Section("Often Liked") {
          ForEach(liked, id: \.loras) { stack in
            row(stack.loras.map(title).joined(separator: " + "), stack.loras, about: "Liked ^[\(stack.liked) time](inflect: true).")
              .swipeActions { Button("Save", systemImage: "bookmark") { ask(stack.loras) }.tint(.accentColor) }
              .contextMenu {
                use(stack.loras)
                Button("Save Stack…", systemImage: "bookmark") { ask(stack.loras) }
              }
          }
        }
      }
    }
    .overlay {
      if saved.isEmpty, liked.isEmpty {
        if library.loaded {
          ContentUnavailableView(
            "No Stacks", systemImage: LibraryList.stacks.symbol,
            description: Text("Save the LoRAs you use together from the composer."))
        } else {
          ProgressView()
        }
      }
    }
    .animation(.snappy, value: saved)
    .navigationTitle("Stacks")
    .task { await library.start() }
    .undoNotice($notice)
    .alert("Save Stack", isPresented: $naming.presence(), presenting: naming) { stack in
      TextField("Name", text: $name)
      Button("Cancel", role: .cancel) {}
      Button("Save") { store(saved + [StoreLoRAStack(name: String(name.trimmed.prefix(60)), loras: stack.loras)]) }
        .disabled(name.trimmed.isEmpty || saved.contains { $0.name.lowercased() == name.trimmed.lowercased() })
    } message: { stack in
      Text(stack.loras.map(title).joined(separator: ", "))
    }
  }

  private func row(_ title: String, _ loras: [StoreLoRA], about: LocalizedStringKey? = nil) -> some View {
    Button { router.sheet = .composer(library.draft(loras)) } label: {
      HStack(spacing: 12) {
        HStack(spacing: -18) {
          ForEach(loras.prefix(3), id: \.name) { lora in
            Cover(id: library.row(.loras, lora.name)?.cover, symbol: "wand.and.sparkles")
              .frame(width: 44)
              .background(.background)
              .clipShape(.rect(cornerRadius: 10))
              .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(.background, lineWidth: 1.5) }
          }
        }
        VStack(alignment: .leading, spacing: 3) {
          Text(title).font(.body.weight(.medium)).lineLimit(2)
          Text(loras.map { "\(self.title($0)) \($0.strength.formatted())" }.joined(separator: ", "))
            .font(.subheadline).foregroundStyle(.secondary).lineLimit(2)
          if let about { Text(about).font(.caption).foregroundStyle(.secondary) }
        }
        Spacer(minLength: 0)
      }
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityHint("Opens the composer with these LoRAs.")
  }

  private func use(_ loras: [StoreLoRA]) -> some View {
    Button("Use in Composer", systemImage: "sparkles") { router.sheet = .composer(library.draft(loras)) }
  }

  private func ask(_ loras: [StoreLoRA]) {
    name = String(loras.map(title).joined(separator: " + ").prefix(60)).trimmed
    naming = StoreLoRAStack(name: name, loras: loras)
  }

  private func delete(_ stack: StoreLoRAStack) {
    let before = saved
    store(before.filter { $0.name != stack.name })
    notice = UndoNotice(text: "Stack deleted") { store(before) }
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
