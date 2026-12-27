import StudioKit
import SwiftUI

/// Edit & Run: a call's prompts, model, shape, count, LoRAs and items, run as a new call once changed.
struct CallEditor: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  let call: ChatCall
  let thread: ChatThread
  private let before: CallInputs
  @State private var inputs: CallInputs
  @State private var problem: String?

  init(call: ChatCall, inputs: CallInputs, thread: ChatThread) {
    self.call = call
    self.thread = thread
    // It starts from the call as it was: one without a count made one, and one without words has an empty field.
    var start = inputs
    let fields = CallInputs.fields(call.name)
    if start.prompts.isEmpty, fields?.prompt != nil { start.prompts = [""] }
    start.count = (fields?.count ?? 0) > 0 ? max(inputs.count, 1) : 0
    before = start
    _inputs = State(initialValue: start)
  }

  private var generates: Bool { call.name == "generate" }
  private var most: Int { CallInputs.fields(call.name)?.count ?? 0 }

  private var written: CallInputs {
    var next = inputs
    next.prompts = inputs.prompts.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty || !generates }
    return next
  }

  private var ready: Bool {
    generates ? !written.prompts.isEmpty : before.items.isEmpty || !inputs.items.isEmpty
  }

  var body: some View {
    NavigationStack {
      Form {
        ForEach(inputs.prompts.indices, id: \.self) { at in
          Section(inputs.prompts.count > 1 ? "Prompt \(at + 1)" : "Prompt") {
            TextField("Prompt", text: $inputs.prompts[at], axis: .vertical).labelsHidden().lineLimit(3...10)
          }
        }
        Section {
          if !before.model.isEmpty || call.name != "more_like_this" { model }
          if generates { aspect }
          if most > 0 { Stepper("Count: \(inputs.count)", value: $inputs.count, in: 1...most) }
        }
        if !inputs.loras.isEmpty {
          Section("LoRAs") {
            ForEach(inputs.loras) { lora in
              removable(lora.words(session.catalogue)) { inputs.loras.removeAll { $0 == lora } }
            }
          }
        }
        if !inputs.items.isEmpty {
          Section("References") {
            FlowLayout(spacing: 8) {
              ForEach(inputs.items, id: \.self) { id in
                MediaImage(id: id, size: CGSize(width: 64, height: 64)).clipShape(.rect(cornerRadius: 8))
                  .overlay(alignment: .topTrailing) {
                    if CallInputs.fields(call.name)?.single == false {
                      Button("Remove Reference", systemImage: "xmark.circle.fill") { inputs.items.removeAll { $0 == id } }
                        .labelStyle(.iconOnly).symbolRenderingMode(.palette).foregroundStyle(.white, .black.opacity(0.6))
                        .buttonStyle(.plain).padding(3)
                    }
                  }
              }
            }
          }
        }
        if let problem { Text(problem).foregroundStyle(.red) }
      }
      .formStyle(.grouped)
      .navigationTitle("Edit & Run")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() } }
        ToolbarItem(placement: .confirmationAction) { AsyncButton("Run", action: run).disabled(!ready) }
      }
    }
    #if os(macOS)
      .frame(width: 520, height: 560)
    #endif
  }

  private var model: some View {
    Picker("Model", selection: $inputs.model) {
      Text(before.recipe.isEmpty ? "Default" : before.recipe).tag("")
      let offered = session.catalogue.offered(inputs.video ? .video : .image, keeping: before.model)
      if !before.model.isEmpty, !offered.contains(where: { $0.id == before.model }) { Text(before.model).tag(before.model) }
      ForEach(offered) { Text($0.name).tag($0.id) }
    }
  }

  private var aspect: some View {
    Picker("Aspect", selection: $inputs.aspect) {
      Text("Default").tag("")
      let listed = inputs.video ? ModelProfile.videoAspects : ModelProfile.imageAspects
      ForEach(listed.contains(inputs.aspect) || inputs.aspect.isEmpty ? listed : [inputs.aspect] + listed, id: \.self) { Text($0).tag($0) }
    }
  }

  private func removable(_ title: String, remove: @escaping () -> Void) -> some View {
    HStack {
      Text(title)
      Spacer()
      Button("Remove \(title)", systemImage: "minus.circle.fill", role: .destructive, action: remove).labelStyle(.iconOnly).buttonStyle(.borderless)
    }
  }

  private func run() async {
    do {
      try await thread.run(call, with: written.written(into: call.arguments, of: call.name, from: before))
      dismiss()
    } catch {
      problem = error.localizedDescription
    }
  }
}
