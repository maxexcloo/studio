import SwiftUI

extension EnvironmentValues {
  /// Whether this stands on a drawer's glass, half way up an iPhone's screen.
  @Entry var overGlass = false
}

extension View {
  /// A sheet over a screen that still matters: half height to begin with, on the system's glass, with its grabber.
  func drawer() -> some View { modifier(Drawer()) }

  /// Lets a half-height drawer's glass through its form or list, which paints over it otherwise.
  func drawerGround() -> some View { modifier(DrawerGround()) }
}

private struct Drawer: ViewModifier {
  #if os(iOS)
    @Environment(\.verticalSizeClass) private var height
    @State private var detent = PresentationDetent.medium
  #endif

  func body(content: Content) -> some View {
    #if os(iOS)
      content
        .environment(\.overGlass, detent == .medium && height == .regular && UIDevice.current.userInterfaceIdiom == .phone)
        .presentationDetents([.medium, .large], selection: $detent)
        .presentationDragIndicator(.visible)
    #else
      content
    #endif
  }
}

private struct DrawerGround: ViewModifier {
  @Environment(\.overGlass) private var overGlass

  func body(content: Content) -> some View {
    #if os(iOS)
      content
        .scrollContentBackground(overGlass ? .hidden : .automatic)
        .containerBackground(overGlass ? AnyShapeStyle(.clear) : AnyShapeStyle(Color(.systemGroupedBackground)), for: .navigation)
    #else
      content
    #endif
  }
}

/// What an inspector shows: a column beside the screen, or on iPhone a drawer with its title and Done.
struct InspectorDrawer<Content: View>: View {
  let title: String
  @Binding var shown: Bool
  @ViewBuilder let content: Content

  var body: some View {
    #if os(iOS)
      if UIDevice.current.userInterfaceIdiom == .phone {
        NavigationStack {
          content
            .drawerGround()
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { shown = false } } }
        }
        .drawer()
        // What it is about stays bright and in use behind it.
        .presentationBackgroundInteraction(.enabled(upThrough: .medium))
      } else {
        content.contentMargins(.top, 20, for: .scrollContent)
      }
    #else
      content.contentMargins(.top, 20, for: .scrollContent)
    #endif
  }
}
