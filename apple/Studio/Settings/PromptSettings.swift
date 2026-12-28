import StudioKit
import SwiftUI

/// How prompts are written before they run, what is kept of them, and what they may hold.
struct PromptSettings: View {
  @Environment(Session.self) private var session
  @State private var uncensored: Bool?

  private var preferences: StorePreferences? { session.catalogue.preferences }
  private var features: [String: Bool] { session.me?.access.features ?? [:] }

  var body: some View {
    Form {
      Section("Prompts") {
        if session.has(plugin: "chat"), features["promptAssistant"] == true { EnhanceRows() }
        SettingToggle(
          "Recent Prompts", "Keeps your prompts for Recent in Create, where Clear All forgets them.",
          isOn: preferences?.promptHistory ?? false
        ) { session.catalogue.save(StorePreferencesInput(promptHistory: $0)) }
        #if os(macOS)
          SettingToggle(
            "Return to Generate", "Return generates, and Shift-Return starts a new line.", isOn: preferences?.enterToGenerate ?? true
          ) { session.catalogue.save(StorePreferencesInput(enterToGenerate: $0)) }
        #endif
      }
      Section("Content") {
        SettingToggle("Uncensored", uncensoredHint, isOn: allowed) { allow($0) }
        if allowed {
          SettingToggle(
            "Uncensored Writing", "Writes prompts, titles and ideas with an uncensored text model first.",
            isOn: preferences?.uncensoredWriting ?? false
          ) { session.catalogue.save(StorePreferencesInput(uncensoredWriting: $0)) }
        }
      }
    }
    .formStyle(.grouped)
    .navigationTitle(SettingsPage.prompts.title)
    .onChange(of: session.me) { uncensored = nil }
  }

  private var allowed: Bool { uncensored ?? features["uncensoredModels"] ?? false }

  private var uncensoredHint: String {
    let more = [session.has(plugin: "taste") ? "prompt ideas" : nil, session.has(plugin: "dream") ? "Dream themes" : nil]
      .compactMap(\.self)
    return "Offers uncensored models" + (more.isEmpty ? "" : " and allows explicit " + more.joined(separator: " and ")) + "."
  }

  private func allow(_ on: Bool) {
    uncensored = on
    Task {
      let saved = await session.perform {
        _ = try await session.send(API.putMeFeatures(body: HttpapiPersonalFeaturesInput(uncensoredModels: on)))
      }
      if !saved { uncensored = nil }
    }
  }
}

/// How prompts are improved before they run, and the extras on top.
private struct EnhanceRows: View {
  @Environment(Session.self) private var session

  private struct Choice: Identifiable {
    let id: String
    let name: String
    let hint: String
  }

  private static let levels = [
    Choice(id: "off", name: "Off", hint: "Sends as typed."),
    Choice(id: "improve:tidy", name: "Tidy", hint: "Cleans up wording, adds nothing."),
    Choice(id: "improve:enhance", name: "Enhance", hint: "Makes what's there specific."),
    Choice(id: "improve:creative", name: "Creative", hint: "Builds a vivid scene."),
  ]
  private static let builtIn = [
    Choice(id: "guides", name: "Follow Guides", hint: "Follows the model's guide."),
    Choice(id: "negative", name: "Negative Prompt", hint: "Writes what to keep out."),
  ]

  private var templates: [LibraryTemplate] { session.catalogue.templates["improve"] ?? [] }

  private func known(_ id: String) -> Bool { templates.isEmpty || templates.contains { $0.id == id } }

  private var level: String {
    let chosen = session.catalogue.preferences?.enhance.flatMap { $0.isEmpty ? nil : $0 } ?? "improve:enhance"
    return known(chosen) ? chosen : "off"
  }

  private var custom: [Choice] {
    templates.filter { $0.modifier != true && !Self.levels.map(\.id).contains($0.id) }
      .map { Choice(id: $0.id, name: $0.name, hint: $0.description) }
      .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
  }

  private var addOns: [Choice] {
    (Self.builtIn + templates.filter { $0.modifier == true }.map { Choice(id: $0.id, name: $0.name, hint: $0.description) })
      .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
  }

  private var ticked: [String] {
    let kept = session.catalogue.preferences?.enhanceAddOns ?? (level == "off" ? ["guides"] : ["guides", "negative", "improve:fix"])
    return kept.filter { $0 == "guides" || $0 == "negative" || known($0) }
  }

  var body: some View {
    Picker(selection: Binding { level } set: { session.catalogue.save(StorePreferencesInput(enhance: $0)) }) {
      ForEach(Self.levels) { Text($0.name) }
      if !custom.isEmpty { Section("Custom") { ForEach(custom) { Text($0.name) } } }
    } label: {
      Text("Enhance Prompts")
      Text((Self.levels + custom).first { $0.id == level }?.hint ?? "Rewrites each prompt to suit its model.")
    }
    DisclosureGroup {
      ForEach(addOns) { addOn in
        SettingToggle(addOn.name, addOn.hint, isOn: ticked.contains(addOn.id)) { on in
          session.catalogue.save(
            StorePreferencesInput(enhanceAddOns: on ? ticked + [addOn.id] : ticked.filter { $0 != addOn.id }))
        }
      }
    } label: {
      LabeledContent {
        Text("\(addOns.count { ticked.contains($0.id) }) on")
      } label: {
        Text("Enhance Add-Ons")
        Text("Extras applied on top of Enhance Prompts.")
      }
    }
  }
}
