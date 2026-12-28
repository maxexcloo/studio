import SwiftUI

extension FocusedValues {
  @Entry var actions: ScreenActions?
}

/// What the screen in front can have done, for the Mac's menu bar. It is one object for as long as the screen shows,
/// as the system makes its menus again for a new one.
final class ScreenActions {
  var groups: () -> [MenuGroup] = { [] }
}

/// The Mac's menu for the screen in front: a chat, comparison, session, storyboard or find.
struct ActionCommands: Commands {
  @FocusedValue(\.actions) private var actions

  var body: some Commands {
    CommandMenu("Actions") {
      if let actions { Rows(actions: actions) } else { Button("No Actions Here") {}.disabled(true) }
    }
  }

  private struct Rows: View {
    let actions: ScreenActions

    var body: some View { MenuGroups(groups: actions.groups().filter { !$0.rows.isEmpty }) }
  }
}

extension View {
  /// Gives the menu bar what this screen can have done, read as the menu is made.
  func menuBar(_ groups: @escaping () -> [MenuGroup]) -> some View { modifier(OffersActions(groups: groups)) }
}

private struct OffersActions: ViewModifier {
  let groups: () -> [MenuGroup]
  @State private var actions = ScreenActions()

  func body(content: Content) -> some View {
    let _ = actions.groups = groups
    content.focusedSceneValue(\.actions, actions)
  }
}
