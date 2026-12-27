import SwiftUI

struct SettingsRoutes: View {
  let route: Route

  var body: some View {
    if case .settingsPage(let page) = route {
      switch page {
      case .account: AccountSettings()
      case .appearance: AppearanceSettings()
      case .chat: Unbuilt(title: "Chat", symbol: page.symbol)
      case .connections: ConnectionSettings()
      case .mcp: McpSettings()
      case .models: ModelSettings()
      case .notifications: NotificationSettings()
      case .stats: StatsView()
      }
    } else {
      SettingsView()
    }
  }
}
