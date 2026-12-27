import StudioKit
import SwiftUI

/// Makes an item again here in one go, showing first what stands in for its model and LoRAs.
struct CloneView: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  let item: CivitaiItem

  @State private var used: [CivitaiUsedResource]?
  @State private var characters: [StoreCharacter] = []
  @State private var picked: String?
  @State private var off: Set<String> = []
  @State private var person: Int?
  @State private var failure: String?

  private var civitai: CivitaiStore { session.browse.civitai }
  private var kind: GalleryQuery.Kind { item.video ? .video : .image }
  private var loras: [ClonePlan.Lora] { ClonePlan.loras(item.generation, named: used ?? [], library: civitai.loras) }
  /// The model that made it, where Studio runs it.
  private var same: String? { (used ?? []).lazy.compactMap { civitai.serving($0.modelId)?.id }.first }

  /// Models that suit it, the one that made it first.
  private var suited: [String] {
    let bases = loras.map(\.base) + [item.baseModel ?? ""]
    return [same].compactMap(\.self) + bases.filter { !$0.isEmpty }.flatMap { civitai.takers($0).map(\.id) }
  }
  private var models: [MediaModel] { session.catalogue.offered(kind, keeping: picked ?? suited.first ?? "").filter { !$0.cloud } }
  private var model: MediaModel? {
    let models = models
    return picked.flatMap { id in models.first { $0.id == id } } ?? suited.lazy.compactMap { id in models.first { $0.id == id } }.first
  }

  /// Why a LoRA is left out, if it is.
  private func without(_ lora: ClonePlan.Lora) -> String? {
    if session.me?.access.features["loras"] == false { return "Your account can't use LoRAs" }
    if let model, model.caps.loras != true || (!lora.base.isEmpty && !civitai.takers(lora.base).contains { $0.id == model.id }) {
      return "Won't run on \(model.name)"
    }
    if lora.installed != nil { return nil }
    if lora.version == nil { return "Not listed by Civitai" }
    return civitai.installs ? nil : "Not installed"
  }

  var body: some View {
    let taken = loras.filter { without($0) == nil && !off.contains($0.id) }
    let missing = taken.filter { $0.installed == nil }
    NavigationStack {
      Form {
        Section {
          Picker("Model", selection: Binding { model?.id } set: { picked = $0 }) {
            if model == nil { Text("Choose a Model").tag(String?.none) }
            ForEach(models) { Text($0.name).tag(String?.some($0.id)) }
          }
        } footer: {
          if let theirs { Text("Made with \(theirs)") }
        }
        if !loras.isEmpty {
          Section("LoRAs") {
            ForEach(loras) { lora in
              let reason = without(lora)
              Toggle(isOn: Binding { reason == nil && !off.contains(lora.id) } set: { if $0 { off.remove(lora.id) } else { off.insert(lora.id) } }) {
                Text(lora.name)
                Text(reason ?? (lora.installed == nil ? "Installs first" : "Installed"))
              }
              .disabled(reason != nil)
            }
          }
        }
        if !characters.isEmpty {
          Section {
            Picker("Character", selection: $person) {
              Text("As Posted").tag(Int?.none)
              ForEach(characters, id: \.id) { Text($0.name).tag(Int?.some($0.id)) }
            }
          } footer: {
            Text("Puts one of your characters in it.")
          }
        }
        if let failure { Section { Text(failure).foregroundStyle(.red) } }
      }
      .formStyle(.grouped)
      .navigationTitle("Clone")
      .inlineTitle()
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() } }
        ToolbarItem(placement: .confirmationAction) {
          AsyncButton(missing.isEmpty ? "Generate" : "Generate When Ready") { await run(taken, missing) }
            .disabled(model == nil || used == nil)
        }
      }
      .task {
        used = (try? await civitai.resources(of: item)) ?? []
        characters = (try? await session.send(API.getCharacters())) ?? []
      }
    }
    .sheetSize()
  }

  private var theirs: String? {
    used?.first { CivitaiTerms.type($0.type) == "Checkpoint" }?.name ?? item.generation?.model ?? item.baseModel
  }

  private func run(_ taken: [ClonePlan.Lora], _ missing: [ClonePlan.Lora]) async {
    guard let model else { return }
    let request = ClonePlan.request(
      item, on: model.caps, loras: taken, same: model.id == same, character: characters.first { $0.id == person })
    do {
      if missing.isEmpty {
        _ = try await session.send(API.postJobs(body: HttpapiJobFormInput(kind: item.kind, model: model.id, provider: .radiance, request: request)))
        session.browse.notice = Notice(text: "Added to Activity", action: ("View", { session.router.sheet = .activity }))
      } else {
        let loras = missing.map { CivitaiRunLoraInput(strength: $0.strength, triggers: $0.triggers, version: $0.version!) }
        civitai.waited(
          try await session.send(
            API.postCivitaiRuns(body: CivitaiRunFormInput(kind: item.kind, loras: loras, media: item.id, model: model.id, request: request))))
        session.browse.notice = Notice(
          text: missing.count == 1 ? "Starts once its LoRA installs" : "Starts once its \(missing.count) LoRAs install")
      }
      // Kept beside what it inspired.
      if item.mediaId == nil { Task { _ = try? await session.browse.take(.media(item)) } }
      dismiss()
    } catch {
      failure = error.localizedDescription
    }
  }
}
