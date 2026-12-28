import SwiftUI

// What every screen shares, so that each looks, moves and feels as the others do.

// MARK: Shape & size

extension Shape where Self == RoundedRectangle {
  /// A thumbnail's corners.
  static var thumbnail: Self { .rect(cornerRadius: 8) }
  /// A card's corners, and those of a panel with words in it.
  static var card: Self { .rect(cornerRadius: 16) }
}

extension View {
  /// Room to tap a small control, without moving what is around it.
  @ViewBuilder func hitArea() -> some View {
    #if os(iOS)
      frame(minWidth: 44, minHeight: 44).contentShape(.rect).padding(.vertical, -8)
    #else
      frame(minWidth: 28, minHeight: 28).contentShape(.rect)
    #endif
  }
}

// MARK: Motion & haptics

/// Changes state as every screen does, or at once where the person asked for less motion.
func withMotion<Result>(_ animation: Animation? = .snappy, _ body: () throws -> Result) rethrows -> Result {
  #if os(iOS)
    let calm = UIAccessibility.isReduceMotionEnabled
  #else
    let calm = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
  #endif
  return try withAnimation(calm ? nil : animation, body)
}

extension View {
  /// Moves with a value as `withMotion` does.
  func moves(with value: some Equatable) -> some View { modifier(Moves(value: value)) }
}

private struct Moves<Value: Equatable>: ViewModifier {
  @Environment(\.accessibilityReduceMotion) private var calm
  let value: Value

  func body(content: Content) -> some View { content.animation(calm ? nil : .snappy, value: value) }
}

extension SensoryFeedback {
  /// A rating given or a switch turned.
  static let toggled = Self.selection
  /// Something waited for came.
  static let finished = Self.success
  static let failed = Self.error
  /// A card let go.
  static let thrown = Self.impact(weight: .light)
}

// MARK: Growing from a button

extension EnvironmentValues {
  /// Where the buttons that sheets grow from are, in each window.
  @Entry var growth: Namespace.ID?
}

extension View {
  /// Marks a button that opens a sheet, which grows from it.
  func growsFrom(_ id: String) -> some View { modifier(GrowsFrom(id: id)) }

  /// Has a sheet's content grow from the button that opened it.
  func grows(from id: String) -> some View { modifier(Grows(id: id)) }
}

private struct GrowsFrom: ViewModifier {
  @Environment(\.growth) private var space
  let id: String

  func body(content: Content) -> some View {
    if let space { content.matchedTransitionSource(id: id, in: space) } else { content }
  }
}

private struct Grows: ViewModifier {
  @Environment(\.growth) private var space
  let id: String

  func body(content: Content) -> some View {
    #if os(iOS)
      if let space, UIDevice.current.userInterfaceIdiom == .phone { content.navigationTransition(.zoom(sourceID: id, in: space)) } else { content }
    #else
      content
    #endif
  }
}

// MARK: Closing

/// Closes a sheet with nothing to save. It goes first in the bar.
struct CloseButton: ToolbarContent {
  @Environment(\.dismiss) private var dismiss
  var close: (() -> Void)?

  var body: some ToolbarContent {
    ToolbarItem(placement: .cancellationAction) {
      Button("Close", systemImage: "xmark", role: .close) { if let close { close() } else { dismiss() } }
    }
  }
}

extension View {
  /// Cancel for a sheet with something to save, inside its navigation stack. With unsaved changes, Cancel and a
  /// swipe down ask first.
  func cancels(unsaved: Bool) -> some View { modifier(Cancels(unsaved: unsaved)) }
}

private struct Cancels: ViewModifier {
  @Environment(\.dismiss) private var dismiss
  let unsaved: Bool
  @State private var asking = false

  func body(content: Content) -> some View {
    content
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel", role: .cancel) { if unsaved { asking = true } else { dismiss() } }
            .confirmationDialog("Discard Changes?", isPresented: $asking, titleVisibility: .visible) {
              Button("Discard Changes", role: .destructive) { dismiss() }
              Button("Keep Editing", role: .cancel) {}
            }
        }
      }
      .interactiveDismissDisabled(unsaved)
      #if os(iOS)
        .background { SwipeRefused { asking = true } }
      #endif
  }
}

#if os(iOS)
  /// Hears of a swipe down that `interactiveDismissDisabled` refused, which SwiftUI keeps to itself.
  private struct SwipeRefused: UIViewControllerRepresentable {
    let heard: () -> Void

    func makeUIViewController(context: Context) -> Listener { Listener() }
    func updateUIViewController(_ listener: Listener, context: Context) { listener.relay.heard = heard }

    final class Listener: UIViewController {
      let relay = Relay()

      override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        var top: UIViewController = self
        while let parent = top.parent { top = parent }
        guard let sheet = top.presentationController, sheet.delegate !== relay else { return }
        relay.system = sheet.delegate
        sheet.delegate = relay
      }
    }

    /// Stands before SwiftUI's own delegate, which still answers everything.
    final class Relay: NSObject, UIAdaptivePresentationControllerDelegate {
      // UIKit asks on the main thread alone, though it declares it for any.
      nonisolated(unsafe) weak var system: UIAdaptivePresentationControllerDelegate?
      var heard: () -> Void = {}

      func presentationControllerDidAttemptToDismiss(_ controller: UIPresentationController) {
        system?.presentationControllerDidAttemptToDismiss?(controller)
        heard()
      }

      nonisolated override func responds(to selector: Selector!) -> Bool {
        super.responds(to: selector) || system?.responds(to: selector) == true
      }

      nonisolated override func forwardingTarget(for selector: Selector!) -> Any? { system }
    }
  }
#endif

// MARK: Selecting

/// The bar while rows or tiles are chosen: Select All first, how many between, and Done last.
struct SelectionToolbar: ToolbarContent {
  /// What is chosen, in the plural.
  let things: String
  let count: Int
  /// Whether everything is chosen.
  let all: Bool
  let selectAll: () -> Void
  let selectNone: () -> Void
  let done: () -> Void

  var body: some ToolbarContent {
    ToolbarItem(placement: .cancellationAction) {
      Button(all ? "Select None" : "Select All") { all ? selectNone() : selectAll() }
    }
    ToolbarItem(placement: .principal) {
      Text(count == 0 ? "Select \(things)" : "\(count) Selected")
        .font(.headline)
        .monospacedDigit()
        .contentTransition(.numericText())
        .moves(with: count)
    }
    ToolbarItem(placement: .confirmationAction) { Button("Done", action: done) }
  }
}

// MARK: Nothing to show

/// A list with nothing in it yet: what it lacks, a line on it, and one way to begin.
struct EmptyList: View {
  let title, symbol: String
  var about = ""
  var action: (title: String, run: () -> Void)?

  init(_ title: String, symbol: String, about: String = "", action: (title: String, run: () -> Void)? = nil) {
    (self.title, self.symbol, self.about, self.action) = (title, symbol, about, action)
  }

  var body: some View {
    ContentUnavailableView {
      Label(title, systemImage: symbol)
    } description: {
      if !about.isEmpty { Text(about) }
    } actions: {
      if let action { Button(action.title, action: action.run).buttonStyle(.bordered) }
    }
  }
}

/// A search or filter that found nothing, with Clear Filters where there are some.
struct NoResults: View {
  var search = ""
  var clear: (() -> Void)?

  var body: some View {
    if let clear {
      ContentUnavailableView {
        Label("No Results", systemImage: "magnifyingglass")
      } description: {
        Text(search.isEmpty ? "Nothing fits the filters." : "Nothing fits “\(search)” and the filters.")
      } actions: {
        Button("Clear Filters", action: clear).buttonStyle(.bordered)
      }
    } else {
      ContentUnavailableView.search(text: search)
    }
  }
}

/// Something opened that has been deleted since.
struct NotFound: View {
  let thing: String
  var symbol = "questionmark.square.dashed"

  var body: some View { ContentUnavailableView("\(thing) Not Found", systemImage: symbol) }
}
