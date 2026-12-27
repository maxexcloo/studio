import StudioKit
import SwiftUI

/// A picture filling a shape the layout gives it, or a symbol where there is none.
struct Cover: View {
  let id: Int?
  var hash: String?
  var ratio = 1.0
  /// Shows a wide sheet whole rather than filling the shape.
  var whole = false
  var symbol = "photo"
  /// How wide it is where that is known, which saves a list from measuring every row twice.
  var width: Double?

  var body: some View {
    if let width { sized(CGSize(width: width, height: width / ratio)) } else { measured }
  }

  private func sized(_ size: CGSize) -> some View {
    Group {
      if let id {
        MediaImage(id: id, hash: hash, size: size, fill: !whole)
      } else {
        standIn
      }
    }
    .frame(width: size.width, height: size.height)
    .clipped()
    .accessibilityHidden(true)
  }

  private var standIn: some View {
    ZStack {
      Rectangle().fill(.quaternary.opacity(0.6))
      Image(systemName: symbol)
        .font(.title2)
        .foregroundStyle(.secondary)
    }
  }

  private var measured: some View {
    Color.clear
      .aspectRatio(ratio, contentMode: .fit)
      .overlay {
        if let id {
          GeometryReader { space in
            MediaImage(id: id, hash: hash, size: space.size, fill: !whole)
          }
        } else {
          standIn
        }
      }
      .clipped()
      .accessibilityHidden(true)
  }
}

/// A button as only its label, for the many in a long list: a Mac makes a control of its own for each
/// borderless one, which takes longer than a frame.
struct LightButton: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .opacity(configuration.isPressed ? 0.5 : 1)
      .contentShape(.rect)
  }
}

extension ButtonStyle where Self == LightButton {
  static var light: LightButton { LightButton() }
}

/// What can be done with a row, named under it, and in more than one line where they need it.
struct RowActions<Buttons: View>: View {
  @ViewBuilder let buttons: Buttons

  var body: some View {
    FlowLayout(spacing: 8) { buttons }
      .labelStyle(.titleOnly)
      .buttonStyle(.bordered)
      .menuStyle(.button)
  }
}

/// A line that says something was taken away, with its Undo.
struct UndoNotice: Equatable {
  let id = UUID()
  let text: String
  let undo: () -> Void

  static func == (a: Self, b: Self) -> Bool { a.id == b.id }
}

extension View {
  func undoNotice(_ notice: Binding<UndoNotice?>) -> some View { modifier(UndoShowing(notice: notice)) }

  /// Changes at once where the person asked for less motion, rather than sliding and springing.
  func calmed() -> some View { modifier(Calming()) }

  /// Says what went wrong over a sheet, where the screen under it can't.
  func showsProblems() -> some View { modifier(ProblemShowing()) }
}

private struct Calming: ViewModifier {
  @Environment(\.accessibilityReduceMotion) private var still

  func body(content: Content) -> some View {
    content.transaction { if still { $0.animation = nil } }
  }
}

private struct UndoShowing: ViewModifier {
  @Environment(\.accessibilityVoiceOverEnabled) private var spoken
  @Binding var notice: UndoNotice?

  func body(content: Content) -> some View {
    content
      .overlay(alignment: .bottom) {
        if let shown = notice {
          HStack(spacing: 16) {
            Text(shown.text).lineLimit(2)
            Button("Undo") {
              shown.undo()
              notice = nil
            }
            .fontWeight(.semibold)
          }
          .padding(.horizontal, 20)
          .padding(.vertical, 12)
          .glassEffect()
          .padding()
          .transition(.move(edge: .bottom).combined(with: .opacity))
          .task(id: shown.id) {
            // Said, and left up long enough to be reached.
            AccessibilityNotification.Announcement("\(shown.text). Undo is at the bottom of the screen.").post()
            try? await Task.sleep(for: .seconds(spoken ? 30 : 6))
            if !Task.isCancelled { notice = nil }
          }
        }
      }
      .animation(.snappy, value: notice)
  }
}

private struct ProblemShowing: ViewModifier {
  @Environment(Session.self) private var session

  func body(content: Content) -> some View {
    content.alert("Something Went Wrong", isPresented: session.problemShown, presenting: session.problem) { _ in
      Button("OK") {}
    } message: { problem in
      Text(problem)
    }
  }
}
