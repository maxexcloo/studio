import StudioKit
import SwiftUI

/// Where a person is signed in and how, and their gallery's export.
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
  @State private var exporting = false
  @State private var export: ExportedFile?

  var body: some View {
    SettingsForm(page: .account, value: $deployment) {
      try await session.send(API.getSettingsDeployment())
    } content: { deployment in
      if !deployment.singleUser {
        signIns
        account
      }
      gallery
    }
    .task(id: deployment?.singleUser) { if deployment?.singleUser == false { await readSessions() } }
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
  @FocusState private var field: Field?

  private var ready: Bool {
    guard !current.isEmpty else { return false }
    return changesPassword ? password.count >= 8 && confirmation == password : !username.trimmed.isEmpty && username.trimmed != session.me?.name
  }

  /// Why it can't be saved yet.
  private var lacks: String? {
    if ready { return nil }
    if changesPassword {
      if !confirmation.isEmpty, confirmation != password { return "The new passwords don't match." }
      if !password.isEmpty, password.count < 8 { return "The new password needs at least 8 characters." }
      return "Enter your current password, then the new one twice."
    }
    return username.trimmed == session.me?.name ? "Enter another username and your current password." : "Enter your current password to save it."
  }

  private enum Field { case username, current, password, confirmation }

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
              .focused($field, equals: .username).submitLabel(.next).onSubmit { field = .current }
          }
          SecureField("Current Password", text: $current).textContentType(.password)
            .focused($field, equals: .current).submitLabel(changesPassword ? .next : .done).onSubmit { if changesPassword { field = .password } }
          if changesPassword {
            SecureField("New Password", text: $password, prompt: Text("At least 8 characters")).textContentType(.newPassword)
              .focused($field, equals: .password).submitLabel(.next).onSubmit { field = .confirmation }
            SecureField("Confirm New Password", text: $confirmation).textContentType(.newPassword)
              .focused($field, equals: .confirmation).submitLabel(.done)
          }
        } footer: {
          if let problem { Text(problem).foregroundStyle(.red) } else if let lacks { Text(lacks) }
        }
      }
      .formStyle(.grouped)
      .navigationTitle(changesPassword ? "Change Password" : "Change Username")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        ToolbarItem(placement: .confirmationAction) {
          AsyncButton("Save") { await save() }.disabled(!ready)
        }
      }
      .cancels(unsaved: !current.isEmpty || !password.isEmpty || !confirmation.isEmpty || (!username.isEmpty && username != session.me?.name))
      .onAppear { username = session.me?.name ?? "" }
    }
    .presentationSizing(.form)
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
