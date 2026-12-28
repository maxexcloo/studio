import StudioKit
import SwiftUI

/// The parts of an account's own Settings.
enum SettingsPage: String, Hashable, CaseIterable, Identifiable {
  case account, appearance, chat, connections, device, mcp, models, prompts, shortcuts, stats

  var id: Self { self }

  var title: String {
    switch self {
    case .account: "Account"
    case .appearance: "Appearance"
    case .chat: "Chat"
    case .connections: "Connections"
    case .device: "This Device"
    case .mcp: "MCP"
    case .models: "Models"
    case .prompts: "Prompts & Content"
    case .shortcuts: "Keyboard Shortcuts"
    case .stats: "Stats"
    }
  }

  var symbol: String {
    switch self {
    case .account: "person.crop.circle"
    case .appearance: "paintpalette"
    case .chat: "bubble.left.and.bubble.right"
    case .connections: "cable.connector"
    case .device: "iphone.gen3"
    case .mcp: "powerplug"
    case .models: "cube"
    case .prompts: "text.quote"
    case .shortcuts: "keyboard"
    case .stats: "chart.xyaxis.line"
    }
  }

  var plugin: String? {
    switch self {
    case .chat: "chat"
    case .connections: "civitai"
    case .mcp: "mcp"
    case .account, .appearance, .device, .models, .prompts, .shortcuts, .stats: nil
    }
  }
}

/// A settings page that reads something before it can show.
struct SettingsForm<Value, Content: View>: View {
  let page: SettingsPage
  @Binding var value: Value?
  let load: () async throws -> Value
  @ViewBuilder let content: (Value) -> Content

  @State private var failure: String?

  var body: some View {
    Form {
      if let value { content(value) }
    }
    .formStyle(.grouped)
    .overlay {
      if value == nil {
        if let failure { LoadFailure(message: failure, retry: read) } else { ProgressView() }
      }
    }
    .navigationTitle(page.title)
    .task { await read() }
    .refreshable { await read() }
  }

  private func read() async {
    do {
      value = try await load()
      failure = nil
    } catch is CancellationError {
    } catch {
      failure = error.localizedDescription
    }
  }
}

/// A switch with a line on what it does.
struct SettingToggle: View {
  let title: String
  let hint: String
  let isOn: Bool
  let change: (Bool) -> Void

  init(_ title: String, _ hint: String, isOn: Bool, change: @escaping (Bool) -> Void) {
    (self.title, self.hint, self.isOn, self.change) = (title, hint, isOn, change)
  }

  var body: some View {
    Toggle(isOn: Binding { isOn } set: { change($0) }) {
      Text(title)
      Text(hint)
    }
  }
}

extension Date {
  /// A time as Studio sends it.
  init(studio milliseconds: Int) { self.init(timeIntervalSince1970: Double(milliseconds) / 1000) }
}
