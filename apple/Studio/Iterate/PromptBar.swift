import StudioKit
import SwiftUI

/// Where the next step is typed: an image to describe, then changes to it, with the model, shape and
/// number it makes.
struct PromptBar: View {
  @Environment(Session.self) private var session
  @FocusState.Binding var typing: Bool
  /// Whether the session has no prompt yet for a change to rewrite.
  let first: Bool
  /// The last change is still being written, and the next one starts from it.
  let waits: Bool
  let send: (MediaModel, Int) -> Void

  @State private var settings = false

  private var store: IterateStore { session.iterate }
  private var catalogue: Catalogue { session.catalogue }
  private var models: [MediaModel] { catalogue.offered(.image, keeping: store.draft.model) }

  /// The model chosen, else Studio's default, else the first ready.
  private var model: MediaModel? {
    models.first { $0.id == store.draft.model } ?? catalogue.work.flatMap { work in models.first { $0.id == work.imageModel } }
      ?? Catalogue.first(models)
  }

  private var count: Int {
    let wanted = store.draft.count
    return model?.cloud == true ? min(max(wanted, 1), 8) : wanted > 0 ? wanted : max(catalogue.work?.imageCount ?? 1, 1)
  }

  private var varying: String? { if case .varying(let prompt) = store.mode { prompt } else { nil } }

  private var placeholder: String {
    if varying != nil { return "What to vary? (e.g. outfits, lighting)…" }
    return first || store.mode == .editing ? "Describe an image…" : "Describe a change…"
  }

  /// Why nothing typed can be sent yet.
  private var blocker: String? {
    guard let model else { return catalogue.loaded ? "No model makes images here." : "Loading models…" }
    if !model.runs { return "\(model.name) \(model.status == .failed ? "failed to start" : "is offline")." }
    if waits, store.mode == .change { return "Wait for the last change to be written." }
    return store.next.uploads > 0 ? "Wait for the reference upload to finish." : nil
  }

  // A prompt being varied needs nothing typed: Studio then chooses what to vary.
  private var ready: Bool {
    blocker == nil && (varying != nil || !store.draft.prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
  }

  var body: some View {
    @Bindable var store = store
    VStack(alignment: .leading, spacing: 8) {
      if let failure = store.failure {
        Text(failure).font(.footnote).foregroundStyle(.red).padding(.horizontal, 4)
      }
      if let blocker, !store.draft.prompt.isEmpty || varying != nil {
        Text(blocker).font(.footnote).foregroundStyle(.secondary).padding(.horizontal, 4)
      }
      if store.mode != .change {
        HStack(spacing: 6) {
          Image(systemName: varying == nil ? "pencil" : "shuffle")
          Text(varying.map { "Vary “\($0)”" } ?? "Edit Prompt").lineLimit(1)
          Spacer(minLength: 0)
          Button("Cancel", systemImage: "xmark.circle.fill") { store.cancelMode() }.labelStyle(.iconOnly).buttonStyle(.plain)
        }
        .font(.footnote)
        .foregroundStyle(.secondary)
        .padding(.horizontal, 4)
      }
      if let replaced = store.next.replaced {
        HStack {
          Text(replaced.why)
          Spacer(minLength: 0)
          Button("Undo") { store.undo() }
        }
        .font(.footnote)
        .foregroundStyle(.secondary)
        .padding(.horizontal, 4)
      }
      TextField("Prompt", text: $store.draft.prompt, prompt: Text(placeholder), axis: .vertical)
        .textFieldStyle(.plain)
        .lineLimit(1...6)
        .focused($typing)
        .padding(.horizontal, 6)
        .padding(.top, 4)
        .accessibilityIdentifier("change")
        .onKeyPress(.escape) {
          guard store.mode != .change else { return .ignored }
          store.cancelMode()
          return .handled
        }
        .onKeyPress(.return, phases: .down) { key in
          guard key.modifiers.isEmpty || key.modifiers == .command else { return .ignored }
          submit()
          return .handled
        }
      HStack(spacing: 4) {
        ScrollView(.horizontal) { choices }.scrollIndicators(.hidden).scrollBounceBehavior(.basedOnSize, axes: .horizontal)
        Button("Generate", systemImage: "arrow.up", action: submit)
          .labelStyle(.iconOnly)
          .fontWeight(.semibold)
          .prominent(glass: false)
          .buttonBorderShape(.circle)
          .disabled(!ready)
      }
    }
    .boxed()
    .frame(maxWidth: 760)
    .padding(.horizontal, 12)
    .padding(.bottom, 8)
    .dropDestination(for: Brought.self) { brought, _ in _ = store.next.take(brought) }
    .sheet(isPresented: $settings) { StepSettings(composer: store.next) }
  }

  /// What the next step works from beyond its prompt, named on the button that changes it.
  private var extras: String {
    guard let model else { return "" }
    let draft = store.draft
    let loras = model.caps.loras == true && !model.cloud ? draft.loras.count(where: \.enabled) : 0
    let references = draft.sent(to: model.caps).count
    return [
      references > 0 ? Studio.count(references, "Reference") : "", loras > 0 ? Studio.count(loras, "LoRA") : "",
      draft.seed == nil ? "" : "Seed",
    ].filter { !$0.isEmpty }.joined(separator: " · ")
  }

  private var choices: some View {
    @Bindable var store = store
    return HStack(spacing: 4) {
      Menu {
        ForEach(families, id: \.name) { family in
          Section(family.name) {
            ForEach(family.models) { item in
              Toggle(isOn: Binding { item.id == model?.id } set: { _ in store.draft.move(to: item) }) {
                Text(item.name)
                if item.status != .ready { Text(item.statusName) }
              }
              .disabled(!item.runs)
            }
          }
        }
      } label: { Chip(text: model?.name ?? "Model", symbol: "cube") }
      .accessibilityLabel("Model")
      .accessibilityValue(model?.name ?? "")
      if let model {
        Menu {
          Picker("Shape", selection: Binding { aspect } set: { store.draft.size = size($0, model) }) {
            ForEach(ModelProfile.aspects(video: false, listed: model.aspects), id: \.self) { Text($0) }
          }
          .pickerStyle(.inline)
        } label: { Chip(text: aspect, symbol: "aspectratio") }
        .accessibilityLabel("Shape")
        .accessibilityValue(aspect)
        Menu {
          Picker("Images", selection: Binding { count } set: { store.draft.count = $0 }) {
            ForEach(Array(Set((model.cloud ? [1, 2, 3, 4, 6, 8] : [1, 2, 3, 4, 6, 8, 12, 16]) + [count])).sorted(), id: \.self) { Text($0, format: .number) }
          }
          .pickerStyle(.inline)
        } label: { Chip(text: "\(count)", symbol: "square.stack") }
        .accessibilityLabel("Images")
        .accessibilityValue("\(count)")
        Button { settings = true } label: {
          Chip(text: extras.isEmpty ? "Settings" : extras, symbol: "slider.horizontal.3").foregroundStyle(extras.isEmpty ? .secondary : .primary)
        }
        .accessibilityLabel("References, LoRAs & Settings")
        .accessibilityValue(extras)
        .help("References, LoRAs & Settings")
      }
      if store.writers.count > 1 || !store.writer.isEmpty, store.mode != .editing, !first || varying != nil {
        Menu {
          Picker("Writing Model", selection: Binding { store.writer } set: { store.chosenWriter = $0 }) {
            ForEach(store.writers, id: \.id) { Text($0.name).tag($0.id) }
          }
          .pickerStyle(.inline)
          if !store.chosenWriter.isEmpty { Button("Use Default") { store.chosenWriter = "" } }
        } label: { Chip(text: store.writers.first { $0.id == store.writer }?.name ?? "Model", symbol: "text.bubble") }
        .accessibilityLabel("Writing Model")
      }
    }
    .menuIndicator(.hidden)
    .menuStyle(.button)
    .buttonStyle(.plain)
  }

  private var families: [(name: String, models: [MediaModel])] {
    Dictionary(grouping: models, by: \.family).sorted { $0.key.localizedStandardCompare($1.key) == .orderedAscending }.map { ($0.key, $0.value) }
  }

  private var aspect: String {
    guard let model else { return "1:1" }
    let sides = ModelProfile.sides(store.draft.size) ?? model.caps.defaultSize.flatMap(ModelProfile.sides)
    return sides.map { ModelProfile.aspect($0.w, $0.h) } ?? "1:1"
  }

  private func size(_ aspect: String, _ model: MediaModel) -> String {
    let size = ModelProfile.size(aspect, tier: nil, model.caps)
    return size == model.caps.defaultSize ? "" : size
  }

  private func submit() {
    guard ready, let model else { return }
    send(model, count)
  }
}

private struct Chip: View {
  let text: String
  let symbol: String

  var body: some View {
    Label(text, systemImage: symbol)
      .labelIconToTitleSpacing(4)
      .font(.footnote)
      .lineLimit(1)
      .padding(.horizontal, 8)
      .frame(minHeight: 36)
      .contentShape(.rect)
      .foregroundStyle(.secondary)
  }
}
