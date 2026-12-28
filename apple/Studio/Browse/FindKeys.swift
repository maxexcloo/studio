import SwiftUI

extension View {
  /// Keys iPad keeps from a view with the focus, though not from a shortcut: the arrows and Escape. On the Mac the view hears them itself.
  @ViewBuilder func arrows(_ keys: [KeyboardShortcut: () -> Void]) -> some View {
    #if os(iOS)
      background {
        ForEach(Array(keys.keys), id: \.self) { key in
          Button("") { keys[key]?() }.keyboardShortcut(key)
        }
        .opacity(0)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
      }
    #else
      self
    #endif
  }
}

/// What keys do on a screen, while nothing is being typed.
struct FindKeys: ViewModifier {
  /// Whether something over the screen takes the keys for now.
  let covered: Bool
  let keys: [KeyEquivalent: () -> Void]
  @FocusState private var keyed: Bool

  func body(content: Content) -> some View {
    #if os(iOS)
      // The system keeps the arrows and Escape from a view with the focus, though not from a shortcut.
      content.background {
        ForEach(Array(keys.keys), id: \.self) { key in
          Button("") { keys[key]?() }.keyboardShortcut(key, modifiers: [])
        }
        .opacity(0)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
      }
    #else
      content
        .focusable()
        .focused($keyed)
        .focusEffectDisabled()
        .onAppear { keyed = true }
        .onChange(of: covered) { if !covered { keyed = true } }
        .onKeyPress(keys: Set(keys.keys)) { press in
          guard press.modifiers.isDisjoint(with: [.command, .control, .option]), let run = keys[press.key] else { return .ignored }
          run()
          return .handled
        }
    #endif
  }
}
