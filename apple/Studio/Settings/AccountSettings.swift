import StudioKit
import SwiftUI

/// What Studio offers this person, where they are signed in, and their gallery's export.
struct AccountSettings: View {
  @Environment(AppModel.self) private var app
  @Environment(Session.self) private var session

  private enum Editing: Identifiable {
    case password, username
    var id: Self { self }
  }

  @State private var deployment: HttpapiDeployment?
  @State private var sessions: [StoreSessionDevice] = []
  /// The session being signed out, or "others" for every one but this.
  @State private var ending: String?
  @State private var resetting = false
  @State private var editing: Editing?
  @State private var uncensored: Bool?
  @State private var exporting = false
  @State private var export: ExportedFile?

  private var preferences: StorePreferences? { session.catalogue.preferences }
  private var features: [String: Bool] { session.me?.access.features ?? [:] }

  var body: some View {
    SettingsForm(page: .account, value: $deployment) {
      try await session.send(API.getSettingsDeployment())
    } content: { deployment in
      content
      if !deployment.singleUser {
        signIns
        account
      }
      gallery
    }
    .task(id: deployment?.singleUser) { if deployment?.singleUser == false { await readSessions() } }
    .onChange(of: session.me) { uncensored = nil }
    .onStudioEvent { event in
      if case .sessionRevoked(let gone) = event { withAnimation { sessions.removeAll { $0.id == gone.id } } }
    }
    .confirmationDialog(
      ending == "others" ? "Sign Out Others" : "Sign Out Session", isPresented: $ending.presence(), titleVisibility: .visible,
      presenting: ending
    ) { id in
      Button(id == "others" ? "Sign Out Others" : "Sign Out", role: .destructive) { end(id) }
    } message: { id in
      Text(id == "others" ? "Every other device signs out now. This one stays signed in." : "That device signs out now.")
    }
    .confirmationDialog("Reset All Settings", isPresented: $resetting, titleVisibility: .visible) {
      Button("Reset", role: .destructive) {
        Task {
          await session.perform {
            session.tell(.preferencesChanged(try await session.send(API.deletePreferences())))
          }
        }
      }
    } message: {
      Text("Your Appearance, Models and other settings return to Studio's defaults. Your \(stays)")
    }
    .sheet(item: $editing) { SignInEditor(changesPassword: $0 == .password) }
    .fileMover(isPresented: $export.presence(), file: export?.url) { _ in export = nil }
  }

  // MARK: Content

  private var content: some View {
    Section("Content") {
      if session.has(plugin: "chat"), features["promptAssistant"] == true { EnhanceRows() }
      SettingToggle(
        "Recent Prompts", "Keeps your prompts for the composer's Recent, where Clear All forgets them.",
        isOn: preferences?.promptHistory ?? false
      ) { session.catalogue.save(StorePreferencesInput(promptHistory: $0)) }
      #if os(macOS)
        SettingToggle(
          "Return to Generate", "Return generates, and Shift-Return starts a new line.", isOn: preferences?.enterToGenerate ?? true
        ) { session.catalogue.save(StorePreferencesInput(enterToGenerate: $0)) }
      #endif
      SettingToggle("Uncensored", uncensoredHint, isOn: allowed) { allow($0) }
      if allowed {
        SettingToggle(
          "Uncensored Writing", "Writes prompts, titles and ideas with an uncensored text model first.",
          isOn: preferences?.uncensoredWriting ?? false
        ) { session.catalogue.save(StorePreferencesInput(uncensoredWriting: $0)) }
      }
    }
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

  // MARK: Signing in

  private var signIns: some View {
    Section("Sessions") {
      ForEach(sessions.sorted { ($0.current ? 1 : 0, $0.usedAt) > ($1.current ? 1 : 0, $1.usedAt) }, id: \.id) { device in
        LabeledContent {
          Button("Sign Out") { if device.current { app.signOut() } else { ending = device.id } }
            .buttonStyle(.borderless)
        } label: {
          Text(device.current ? "This Device" : device.name)
          Text("\(device.current ? "\(device.name) · " : "")Signed in \(Date(studio: device.createdAt).formatted(date: .abbreviated, time: .shortened))")
        }
      }
      if sessions.contains(where: { !$0.current }) {
        Button("Sign Out Others", role: .destructive) { ending = "others" }
      }
    }
  }

  private var account: some View {
    Section("Sign-In") {
      LabeledContent {
        Text(session.administrator ? "Administrator" : session.me?.groupName ?? "")
      } label: {
        Text("Access")
        Text(
          session.administrator
            ? "Full access, including Studio's settings and accounts." : "Your group sets the models and features you can use.")
      }
      if session.me?.password == true {
        LabeledContent {
          Button("Change…") { editing = .password }.buttonStyle(.borderless)
        } label: {
          Text("Password")
          Text("Changing it signs your other devices out.")
        }
        LabeledContent {
          Button("Change…") { editing = .username }.buttonStyle(.borderless)
        } label: {
          Text("Username")
          Text(session.me?.name ?? "")
        }
      } else {
        LabeledContent {
          Text(session.me?.name ?? "")
        } label: {
          Text("Name")
          Text("The name your sign-in gives Studio.")
        }
      }
    }
  }

  private func readSessions() async {
    if let list = try? await session.send(API.getSessions()) { sessions = list }
  }

  private func end(_ id: String) {
    let before = sessions
    withAnimation { sessions.removeAll { id == "others" ? !$0.current : $0.id == id } }
    Task {
      let ended = await session.perform {
        if id == "others" {
          sessions = try await session.send(API.deleteSessions())
        } else {
          _ = try await session.send(API.deleteSessions(id: id))
        }
      }
      if !ended { sessions = before }
    }
  }

  // MARK: Gallery

  private var stays: String {
    session.has(plugin: "chat") ? "gallery, chats and library stay." : "gallery and library stay."
  }

  @ViewBuilder private var gallery: some View {
    Section {
      AsyncButton {
        await session.perform {
          let file = try await session.account.client.download(API.getGalleryExport())
          export = try ExportedFile(file, named: "Studio Gallery.zip")
        }
      } label: {
        Text("Export Gallery")
      }
    } header: {
      Text("Gallery")
    } footer: {
      Text("Downloads a ZIP of everything you haven't disliked.")
    }
    Section {
      Button("Reset All Settings…", role: .destructive) { resetting = true }
    } footer: {
      Text("Returns your settings to Studio's defaults; your \(stays)")
    }
  }
}

/// A download under the name it should be kept by.
struct ExportedFile {
  let url: URL

  init(_ file: URL, named name: String) throws {
    let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    url = folder.appending(path: name)
    try FileManager.default.moveItem(at: file, to: url)
  }
}

extension StoreSessionDevice {
  /// The app or browser and what it runs on, from how it names itself.
  var name: String {
    if userAgent.isEmpty { return "Unknown Device" }
    let apps = [("Studio/", "Studio"), ("Edg/", "Edge"), ("Firefox/", "Firefox"), ("Chrome/", "Chrome"), ("Safari/", "Safari")]
    let systems = [
      ("iPhone", "iPhone"), ("iPad", "iPad"), ("Android", "Android"), ("Mac", "Mac"), ("Windows", "Windows"), ("Linux", "Linux"),
    ]
    let app = apps.first { userAgent.contains($0.0) }?.1 ?? "Browser"
    return systems.first { userAgent.contains($0.0) }.map { "\(app) on \($0.1)" } ?? app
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

/// Changes the password or username, which asks for the current password either way.
private struct SignInEditor: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  let changesPassword: Bool

  @State private var current = ""
  @State private var username = ""
  @State private var password = ""
  @State private var confirmation = ""
  @State private var problem: String?

  private var ready: Bool {
    guard !current.isEmpty else { return false }
    return changesPassword ? password.count >= 8 && confirmation == password : !username.trimmed.isEmpty && username.trimmed != session.me?.name
  }

  var body: some View {
    NavigationStack {
      Form {
        Section {
          if !changesPassword {
            TextField("Username", text: $username)
              .textContentType(.username)
              .autocorrectionDisabled()
              #if os(iOS)
                .textInputAutocapitalization(.never)
              #endif
          }
          SecureField("Current Password", text: $current).textContentType(.password)
          if changesPassword {
            SecureField("New Password", text: $password, prompt: Text("At least 8 characters")).textContentType(.newPassword)
            SecureField("Confirm New Password", text: $confirmation).textContentType(.newPassword)
          }
        } footer: {
          if let problem { Text(problem).foregroundStyle(.red) }
        }
      }
      .formStyle(.grouped)
      .navigationTitle(changesPassword ? "Change Password" : "Change Username")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        ToolbarItem(placement: .cancellationAction) { Button("Cancel", role: .cancel) { dismiss() } }
        ToolbarItem(placement: .confirmationAction) {
          AsyncButton("Save") { await save() }.disabled(!ready)
        }
      }
      .onAppear { username = session.me?.name ?? "" }
    }
    .presentationDetents([.medium])
    #if os(macOS)
      .frame(width: 380, height: 280)
    #endif
  }

  private func save() async {
    // Past the session, which takes a wrong password's refusal for having been signed out.
    let client = session.account.client
    do {
      if changesPassword {
        _ = try await client.send(API.putMePassword(body: HttpapiPasswordChangeInput(current: current, password: password)))
      } else {
        _ = try await client.send(API.putMeUsername(body: HttpapiUsernameChangeInput(current: current, username: username.trimmed)))
      }
      dismiss()
    } catch is CancellationError {
    } catch {
      problem = error.localizedDescription
    }
  }
}
