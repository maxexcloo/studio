import StudioKit
import SwiftUI

/// What stands in for a screen that couldn't load.
struct LoadFailure: View {
  let message: String
  let retry: () async -> Void

  var body: some View {
    ContentUnavailableView {
      Label("Can't Load This", systemImage: "wifi.exclamationmark")
    } description: {
      Text(message)
    } actions: {
      AsyncButton("Try Again", action: retry)
        .buttonStyle(.bordered)
    }
  }
}

/// A button whose action takes a while, during which it can't be pressed again.
struct AsyncButton<Label: View>: View {
  var role: ButtonRole?
  let action: () async -> Void
  @ViewBuilder let label: Label

  @State private var busy = false

  var body: some View {
    Button(role: role) {
      busy = true
      Task {
        await action()
        busy = false
      }
    } label: {
      label
    }
    .disabled(busy)
  }
}

extension AsyncButton where Label == Text {
  init(_ title: String, role: ButtonRole? = nil, action: @escaping () async -> Void) {
    self.init(role: role, action: action) { Text(title) }
  }
}

/// Puts text on the clipboard.
func copy(_ text: String) {
  #if os(iOS)
    UIPasteboard.general.string = text
  #else
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(text, forType: .string)
  #endif
}

extension View {
  /// A screen's main button, in the tint.
  @ViewBuilder func prominent(glass: Bool = true) -> some View {
    if glass { buttonStyle(.glassProminent) } else { buttonStyle(.borderedProminent) }
  }

  /// The system's bordered capsule, for a button that filters, switches or leads on: its words in the label's own colour, or on
  /// the tint while it is the one chosen.
  func chip(on: Bool = false) -> some View { modifier(ChipStyle(on: on)) }
}

private struct ChipStyle: ViewModifier {
  let on: Bool
  @AppStorage("appearance.accent") private var accent = "studio"

  @ViewBuilder func body(content: Content) -> some View {
    if on {
      // Beside others, whose tint is the label's colour.
      content.buttonStyle(.borderedProminent).buttonBorderShape(.capsule).tint(StoreAccent(rawValue: accent).tint)
    } else {
      content.buttonStyle(.bordered).buttonBorderShape(.capsule).tint(.primary)
    }
  }
}
