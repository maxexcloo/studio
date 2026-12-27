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

/// A screen a later part of the app fills in.
struct Unbuilt: View {
  let title: String
  let symbol: String

  var body: some View {
    ContentUnavailableView(title, systemImage: symbol, description: Text("Not in the app yet."))
      .navigationTitle(title)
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
  /// A screen's main button, in the account's accent.
  func prominent(glass: Bool = true) -> some View { modifier(Prominent(glass: glass)) }
}

private struct Prominent: ViewModifier {
  let glass: Bool
  @AppStorage("appearance.accent") private var accent = "studio"

  func body(content: Content) -> some View {
    let fill = StoreAccent(rawValue: accent).fill
    if glass {
      content.buttonStyle(.glassProminent).tint(fill)
    } else {
      content.buttonStyle(.borderedProminent).tint(fill)
    }
  }
}
