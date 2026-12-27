import StudioKit
import SwiftUI

/// Tests a LoRA by comparing its strengths on one image model.
struct StrengthTest: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.dismiss) private var dismiss
  let id: String

  @State private var model = ""
  @State private var prompt = ""
  @State private var info: LibraryLoraInfo?

  private var row: LibraryRow? { session.library.row(.loras, id) }
  private var models: [MediaModel] {
    session.catalogue.offered(.image).filter { !$0.cloud }.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
  }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          Picker("Model", selection: $model) {
            ForEach(Dictionary(grouping: models, by: \.family).sorted { $0.key < $1.key }, id: \.key) { family, models in
              Section(family) { ForEach(models) { Text("\($0.name) · \($0.statusName)").tag($0.id) } }
            }
          }
          if let info, info.managed {
            AsyncButton(info.available ? "Unload" : "Load") { await load(!info.available) }
          }
        } footer: {
          if let info { Text(info.available ? "Radiance offers it for this model." : "Radiance doesn't offer it for this model.") }
        }
        Section("Prompt") {
          TextField("Prompt", text: $prompt, axis: .vertical)
            .labelsHidden()
            .accessibilityLabel("Prompt")
            .lineLimit(3...8)
        }
        if let row {
          Section("Strengths") {
            Text(row.sweep.map { $0.formatted() }.joined(separator: ", ")).monospacedDigit()
            Button("Set Up Comparison…", systemImage: "slider.horizontal.3", action: setUp).disabled(model.isEmpty)
          }
        }
      }
      .formStyle(.grouped)
      .navigationTitle("Test \(row?.name ?? "")")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() } }
        ToolbarItem(placement: .confirmationAction) {
          AsyncButton("Compare · \(row?.sweep.count ?? 0)") { await compare() }
            .disabled(model.isEmpty || prompt.trimmed.isEmpty)
        }
      }
    }
    .task { await session.library.start() }
    .onChange(of: models, initial: true) { choose() }
    .onChange(of: row, initial: true) {
      choose()
      if prompt.isEmpty, let row { prompt = row.triggers.isEmpty ? row.name : row.triggers.joined(separator: ", ") }
    }
    .task(id: model) {
      guard !model.isEmpty else { return }
      info = nil
      await readInfo()
    }
    .showsProblems()
    #if os(macOS)
      .frame(width: 460, height: 460)
    #endif
  }

  /// Starts on a model of the LoRA's family, which can load it.
  private func choose() {
    guard model.isEmpty, let row else { return }
    let fitting = models.filter { $0.family == row.family && $0.caps.loras == true }
    model = (Catalogue.first(fitting) ?? Catalogue.first(models))?.id ?? ""
  }

  private func readInfo() async {
    info = try? await session.send(API.getLibraryLorasInfo(id: id, model: model))
  }

  private func load(_ load: Bool) async {
    await session.perform {
      let body = LibraryAdapterFormInput(id: id)
      _ = try await session.send(load ? API.postLibraryLorasActivation(body: body) : API.deleteLibraryLorasActivation(body: body))
      await readInfo()
    }
  }

  /// Opens the comparison's own setup, to change its strengths, shape or LoRAs first.
  private func setUp() {
    var draft = Draft()
    (draft.model, draft.prompt) = (model, prompt)
    draft.loras = [Draft.Lora(name: id, strength: 1)]
    router.sheet = .comparison(.loras(draft))
  }

  private func compare() async {
    guard let row else { return }
    await session.perform {
      let run = CompareRunInputInput(
        prompt: prompt, title: "\(row.name) Strengths",
        vary: CompareVariationInput(
          axis: "strength", base: CompareVariantInputInput(kind: "image", model: model, settings: StoreJobInputInput(count: 1)),
          lora: id, values: row.sweep.map(JSONValue.number)))
      let made = try await session.send(API.postCompareComparisons(body: run))
      dismiss()
      router.open(.comparison(made.id))
    }
  }
}
