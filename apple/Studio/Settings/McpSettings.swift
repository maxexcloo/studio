import StudioKit
import SwiftUI

/// What outside apps need to use Studio: the endpoint they connect to and the tokens they sign in with.
struct McpSettings: View {
  @Environment(Session.self) private var session

  /// A token's secret, shown to copy.
  private struct Secret: Identifiable {
    let label: String
    let token: String
    var id: String { label }
  }

  @State private var tokens: [McpToken]?
  @State private var endpoint = ""
  @State private var naming = false
  @State private var name = ""
  @State private var rotating: McpToken?
  @State private var revoking: McpToken?
  @State private var secret: Secret?

  var body: some View {
    SettingsForm(page: .mcp, value: $tokens) {
      if let deployment = try? await session.send(API.getSettingsDeployment()) {
        let address = deployment.publicUrl.isEmpty ? session.account.session.server.url.absoluteString : deployment.publicUrl
        endpoint = "\(address)/mcp"
      }
      return try await session.send(API.getMcpTokens())
    } content: { tokens in
      Section {
        LabeledContent {
          Button("Copy", systemImage: "doc.on.doc") { Pasteboard.copy(endpoint) }
            .labelStyle(.iconOnly)
            .buttonStyle(.borderless)
        } label: {
          Text(endpoint).font(.callout.monospaced()).textSelection(.enabled)
        }
      } header: {
        Text("Endpoint")
      } footer: {
        Text("Where other apps connect to use Studio's tools.")
      }
      Section("Tokens") {
        ForEach(tokens.sorted { $0.label.localizedStandardCompare($1.label) == .orderedAscending }, id: \.id) { row($0) }
        Button("New Token…", systemImage: "plus") {
          name = ""
          naming = true
        }
      }
    }
    .onStudioEvent { event in
      if case .mcpTokenChanged = event { Task { if let next = try? await session.send(API.getMcpTokens()) { tokens = next } } }
    }
    .alert("New Token", isPresented: $naming) {
      TextField("Claude Desktop", text: $name)
      Button("Cancel", role: .cancel) {}
      Button("Create Token") { issue(String(name.trimmed.prefix(100))) }.disabled(name.trimmed.isEmpty)
    }
    .confirmationDialog("Rotate Token", isPresented: $rotating.presence(), titleVisibility: .visible, presenting: rotating) { token in
      Button("Rotate", role: .destructive) {
        Task {
          await session.perform {
            secret = Secret(label: token.label, token: try await session.send(API.postMcpTokensRotate(id: token.id)).token)
          }
        }
      }
    } message: { token in
      Text("MCP clients using \(token.label) lose access until they have its new token.")
    }
    .confirmationDialog("Revoke Token", isPresented: $revoking.presence(), titleVisibility: .visible, presenting: revoking) { token in
      Button("Revoke", role: .destructive) { revoke(token) }
    } message: { token in
      Text("MCP clients using \(token.label) lose access immediately.")
    }
    .sheet(item: $secret) { TokenSecret(label: $0.label, token: $0.token) }
  }

  private func row(_ token: McpToken) -> some View {
    LabeledContent {
      Menu("\(token.label) Actions", systemImage: "ellipsis") { actions(token) }
        .labelStyle(.iconOnly)
        .menuIndicator(.hidden)
    } label: {
      Text(token.label)
      Text("Created \(Date(studio: token.createdAt).formatted(date: .abbreviated, time: .shortened))")
    }
    .contextMenu { actions(token) }
  }

  @ViewBuilder private func actions(_ token: McpToken) -> some View {
    Section {
      if token.kept {
        Button("Show…", systemImage: "eye") {
          Task {
            await session.perform {
              secret = Secret(label: token.label, token: try await session.send(API.getMcpTokensSecret(id: token.id)).token)
            }
          }
        }
      }
      Button("Rotate…", systemImage: "arrow.clockwise") { rotating = token }
    }
    Section { Button("Revoke…", systemImage: "trash", role: .destructive) { revoking = token } }
  }

  private func issue(_ label: String) {
    Task {
      await session.perform {
        let made = try await session.send(API.postMcpTokens(body: McpNewTokenInput(label: label)))
        secret = Secret(label: label, token: made.token)
        tokens = try await session.send(API.getMcpTokens())
      }
    }
  }

  private func revoke(_ token: McpToken) {
    let before = tokens
    withAnimation { tokens?.removeAll { $0.id == token.id } }
    Task {
      if await !session.perform({ _ = try await session.send(API.deleteMcpTokens(id: token.id)) }) { tokens = before }
    }
  }
}

/// A token's secret, hidden until revealed.
private struct TokenSecret: View {
  @Environment(\.dismiss) private var dismiss
  let label: String
  let token: String

  @State private var shown = false

  var body: some View {
    NavigationStack {
      Form {
        Section {
          Text(shown ? token : String(repeating: "•", count: 24))
            .font(.callout.monospaced())
            .textSelection(.enabled)
            .privacySensitive()
            .accessibilityLabel(shown ? token : "Hidden Token")
          Button(shown ? "Hide" : "Show", systemImage: shown ? "eye.slash" : "eye") { shown.toggle() }
          Button("Copy", systemImage: "doc.on.doc") { Pasteboard.copy(token) }
        }
      }
      .formStyle(.grouped)
      .navigationTitle(label)
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
    }
    .presentationDetents([.medium])
    #if os(macOS)
      .frame(width: 420, height: 240)
    #endif
  }
}
