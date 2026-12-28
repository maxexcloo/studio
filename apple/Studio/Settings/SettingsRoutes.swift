import SwiftUI

struct SettingsRoutes: View {
  let route: Route

  var body: some View { screen.calmed() }

  @ViewBuilder private var screen: some View {
    if case .settingsPage(let page) = route {
      switch page {
      case .account: AccountSettings()
      case .appearance: AppearanceSettings()
      case .chat: ChatSettingsView()
      case .connections: ConnectionSettings()
      case .mcp: McpSettings()
      case .models: ModelSettings()
      case .device: DeviceSettings()
      case .prompts: PromptSettings()
      case .shortcuts: ShortcutsView()
      case .stats: StatsView()
      }
    } else {
      SettingsView()
    }
  }
}
