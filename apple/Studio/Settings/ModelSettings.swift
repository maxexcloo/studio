import StudioKit
import SwiftUI

/// What this account's new work starts with, over Studio's own defaults.
struct ModelSettings: View {
  @Environment(Session.self) private var session

  @State private var text: ChatTextModels?

  private var catalogue: Catalogue { session.catalogue }
  private var mine: StorePreferences? { catalogue.preferences }
  private var studio: StoreWorkDefaults? { catalogue.work }

  private static let drafts = [0, 10, 20, 40, 80]
  private static let counts = [1, 2, 3, 4, 8, 16, 32, 100]
  private static let lengths = [5, 8, 10, 15]

  var body: some View {
    Form {
      Section("Images") {
        number(
          "Image Count", "Images a run makes unless the composer sets a count.", Self.counts, mine?.imageCount ?? 0,
          unset: studio?.imageCount, automatic: "Automatic · 1", name: { "\($0)" }
        ) { StorePreferencesInput(imageCount: $0) }
        model("Image Model", "New images start on this model.", catalogue.offered(.image, keeping: mine?.imageModel ?? ""), mine?.imageModel, studio?.imageModel) {
          StorePreferencesInput(imageModel: $0)
        }
        Picker(selection: Binding { mine?.draftBulkMin ?? 0 } set: { catalogue.save(StorePreferencesInput(draftBulkMin: $0)) }) {
          ForEach(Self.drafts, id: \.self) { Text($0 == 0 ? "Off" : "\($0) Images") }
        } label: {
          Text("Bulk Draft")
          Text("Runs batches of at least this many images at ~1K and upgrades the ones you like.")
        }
        if (mine?.draftBulkMin ?? 0) > 0 {
          Picker(
            selection: Binding { mine?.draftBulkImages == .remake ? .remake : .upscale } set: {
              catalogue.save(StorePreferencesInput(draftBulkImages: $0))
            }
          ) {
            Text("Upscale Liked").tag(StoreDraftMode.upscale)
            Text("Native Remake").tag(StoreDraftMode.remake)
          } label: {
            Text("Bulk Draft Upgrade")
            Text("How a liked bulk draft is upgraded to higher resolution.")
          }
        }
      }
      if session.has(plugin: "chat") {
        Section("Text") {
          Picker(selection: chosen(mine?.textModel) { StorePreferencesInput(textModel: $0) }) {
            Text(unset(studio?.textModel, text.map(\.automatic), name: { id in texts.first { $0.id == id }?.name ?? id })).tag("")
            if let gone { Text(catalogue.model(gone)?.name ?? gone).tag(gone) }
            ForEach(texts, id: \.id) { Text($0.name).tag($0.id) }
          } label: {
            Text("Text Model")
            Text("New chats and prompt writing start on this model.")
          }
        }
      }
      Section("Videos") {
        number(
          "Video Length", "How long a video runs unless the composer sets a length.", Self.lengths, mine?.videoSeconds ?? 0,
          unset: studio?.videoSeconds, automatic: "Automatic · Model's Own", name: { "\($0) Seconds" }
        ) { StorePreferencesInput(videoSeconds: $0) }
        model("Video Model", "New videos and Animate start on this model.", catalogue.offered(.video, keeping: mine?.videoModel ?? ""), mine?.videoModel, studio?.videoModel) {
          StorePreferencesInput(videoModel: $0)
        }
      }
    }
    .formStyle(.grouped)
    .disabled(mine == nil)
    .navigationTitle("Models")
    .task {
      if session.has(plugin: "chat") { text = try? await session.send(API.getChatModels()) }
    }
  }

  private var texts: [(id: String, name: String)] {
    (text?.data ?? []).compactMap { model in
      model.fields["id"]?.text.map { ($0, model.fields["name"]?.text ?? $0) }
    }
    .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
  }

  /// The model chosen, where Studio no longer lists it.
  private var gone: String? { mine?.textModel.flatMap { id in id.isEmpty || texts.contains { $0.id == id } ? nil : id } }

  private func chosen(_ value: String?, _ change: @escaping (String) -> StorePreferencesInput) -> Binding<String> {
    Binding { value ?? "" } set: { catalogue.save(change($0)) }
  }

  /// What an unset model comes to: Studio's own choice, else the first ready.
  private func unset(_ studio: String?, _ automatic: String?, name: (String) -> String) -> String {
    if let studio, !studio.isEmpty { return "Default · \(name(studio))" }
    if let automatic, !automatic.isEmpty { return "Automatic · \(name(automatic))" }
    return "Automatic"
  }

  private func model(
    _ title: String, _ hint: String, _ models: [MediaModel], _ value: String?, _ studio: String?,
    _ change: @escaping (String) -> StorePreferencesInput
  ) -> some View {
    Picker(selection: chosen(value, change)) {
      Text(unset(studio, Catalogue.first(models)?.id) { id in catalogue.model(id)?.name ?? id }).tag("")
      ForEach(Dictionary(grouping: models, by: \.family).sorted { $0.key.localizedStandardCompare($1.key) == .orderedAscending }, id: \.key) { family, models in
        Section(family) { ForEach(models) { Text($0.name).tag($0.id) } }
      }
    } label: {
      Text(title)
      Text(hint)
    }
  }

  private func number(
    _ title: String, _ hint: String, _ choices: [Int], _ value: Int, unset: Int?, automatic: String, name: @escaping (Int) -> String,
    _ change: @escaping (Int) -> StorePreferencesInput
  ) -> some View {
    Picker(selection: Binding { value } set: { catalogue.save(change($0)) }) {
      Text(unset.flatMap { $0 > 0 ? "Default · \(name($0))" : nil } ?? automatic).tag(0)
      // One set elsewhere stays in the list so it shows.
      ForEach((choices + (value > 0 && !choices.contains(value) ? [value] : [])).sorted(), id: \.self) { Text(name($0)).tag($0) }
    } label: {
      Text(title)
      Text(hint)
    }
  }
}
