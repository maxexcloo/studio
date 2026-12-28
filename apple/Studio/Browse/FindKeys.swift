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

/// How the Mac's lists answer the arrow keys, Return, Delete, and a click with ⌘ or ⇧ held. iPhone and iPad keep to taps.
extension View {
  /// Return opens the marked row, and Delete asks to delete it.
  @ViewBuilder func rowKeys<ID: Hashable>(on marked: ID?, open: @escaping (ID) -> Void, delete: @escaping (ID) -> Void) -> some View {
    #if os(macOS)
      onKeyPress(.return) {
        guard let marked else { return .ignored }
        open(marked)
        return .handled
      }
      .onDeleteCommand(perform: marked.map { id in { delete(id) } })
    #else
      self
    #endif
  }
}

extension Binding {
  /// The row the Mac's arrow keys are on, while no rows are being chosen.
  func marking<ID: Hashable>(unless choosing: Bool) -> Binding<ID?>? where Value == ID? {
    #if os(macOS)
      choosing ? nil : self
    #else
      nil
    #endif
  }
}

extension Set {
  /// The rows chosen once one is clicked with ⌘ held, or with ⇧ every row from the last, as in Finder; none for a plain click.
  static func clicked(_ id: Element, in all: [Element], from last: Element?, having chosen: Self?) -> Self? {
    #if os(macOS)
      let held = NSEvent.modifierFlags
      if held.contains(.shift), let from = last.flatMap({ all.firstIndex(of: $0) }), let to = all.firstIndex(of: id) {
        return (chosen ?? []).union(all[Swift.min(from, to)...Swift.max(from, to)])
      }
      return held.contains(.command) || held.contains(.shift) ? (chosen ?? []).symmetricDifference([id]) : nil
    #else
      nil
    #endif
  }
}
