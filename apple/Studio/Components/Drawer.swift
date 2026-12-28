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
        // Thick enough that words read over any picture.
        .presentationBackground(.thickMaterial)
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

extension View {
  /// Details of what is on screen: a column beside it, or on iPhone a drawer with its title and Done.
  func details(isPresented: Binding<Bool>, @ViewBuilder content: @escaping () -> some View) -> some View {
    modifier(Details(shown: isPresented, content: content))
  }
}

private struct Details<Words: View>: ViewModifier {
  @Environment(Router.self) private var router
  @Binding var shown: Bool
  @ViewBuilder let content: () -> Words
  /// How deep the screen was as a sheet took the place of its details, which come back once that closes.
  @State private var hidden: Int?

  func body(content screen: Content) -> some View {
    #if os(iOS)
      if UIDevice.current.userInterfaceIdiom == .phone {
        // An inspector here takes a navigation stack for the screen's own, and closes the screen.
        screen.sheet(isPresented: $shown) {
          NavigationStack {
            content()
              .drawerGround()
              .navigationTitle("Details")
              .navigationBarTitleDisplayMode(.inline)
              .toolbar { CloseButton { shown = false } }
          }
          .grows(from: "details")
          .drawer()
          // What it is about stays bright and in use behind it.
          .presentationBackgroundInteraction(.enabled(upThrough: .medium))
        }
        // What details lead to would open under them, or wait for them to close.
        .onChange(of: router[router.place].count) { shown = false }
        .onChange(of: router.sheet == nil) { _, clear in
          let depth = router[router.place].count
          if !clear {
            hidden = shown ? depth : nil
            shown = false
          } else if hidden == depth {
            (shown, hidden) = (true, nil)
          }
        }
      } else {
        screen.inspector(isPresented: $shown) { content().contentMargins(.top, 20, for: .scrollContent) }
      }
    #else
      screen.inspector(isPresented: $shown) { content().contentMargins(.top, 20, for: .scrollContent) }
    #endif
  }
}
