import StudioKit
import SwiftUI

/// The account's own outside accounts: Civitai's, whose collections Studio's sync with.
struct ConnectionSettings: View {
  @Environment(Session.self) private var session

  @State private var status: CivitaiSyncStatus?
  @State private var connecting = false
  @State private var leaving = false
  @State private var checking = false
  @State private var key = ""

  var body: some View {
    SettingsForm(page: .connections, value: $status) {
      try await session.send(API.getCivitaiSync())
    } content: { status in
      Section("Civitai") {
        if let username = status.username, !username.isEmpty {
          LabeledContent {
            if status.syncing { ProgressView().controlSize(.small) }
          } label: {
            Text(username)
            Text(line(status))
          }
          Button("Sync Now") { sync() }.disabled(status.syncing)
          Button("Disconnect…", role: .destructive) { leaving = true }
        } else {
          Button {
            key = ""
            connecting = true
          } label: {
            HStack {
              Text(checking ? "Connecting…" : "Connect…")
              if checking { ProgressView().controlSize(.small) }
            }
          }
          .disabled(checking)
        }
      }
    }
    .task(id: status?.syncing) {
      // A sync says nothing as it ends, so it is asked after while it runs.
      while status?.syncing == true, !Task.isCancelled {
        try? await Task.sleep(for: .seconds(3))
        if let next = try? await session.send(API.getCivitaiSync()) { status = next }
      }
    }
    .alert("Connect Civitai", isPresented: $connecting) {
      SecureField("API Key", text: $key)
      Button("Cancel", role: .cancel) { key = "" }
      Button("Connect") {
        let given = key.trimmed
        key = ""
        checking = true
        Task {
          await session.perform { status = try await session.send(API.putCivitaiSync(body: CivitaiKeyFormInput(key: given))) }
          checking = false
        }
      }
      .disabled(key.trimmed.isEmpty)
    } message: {
      Text("Paste an API key from your Civitai account settings.")
    }
    .confirmationDialog("Disconnect Civitai", isPresented: $leaving, titleVisibility: .visible) {
      Button("Disconnect", role: .destructive) {
        Task {
          await session.perform {
            _ = try await session.send(API.deleteCivitaiSync())
            status = try await session.send(API.getCivitaiSync())
          }
        }
      }
    } message: {
      Text("Your collections here and on Civitai stay as they are, and stop syncing.")
    }
  }

  private func line(_ status: CivitaiSyncStatus) -> String {
    if status.syncing { return "Syncing…" }
    if let failed = status.failed, !failed.isEmpty { return failed }
    guard let at = status.syncedAt, at > 0 else { return "Not synced yet" }
    return "Synced \(Date(studio: at).formatted(.relative(presentation: .named)))"
  }

  private func sync() {
    let before = status
    status?.syncing = true
    Task {
      if await !session.perform({ _ = try await session.send(API.postCivitaiSync()) }) { status = before }
    }
  }
}
