import SwiftUI

/// What was just done, or began, said for a moment at the foot of the screen with at most one way on or back.
struct Notice: Identifiable {
  enum Kind {
    /// Something small the person did.
    case done
    /// Something under way: it stays until another notice takes its place.
    case working
    /// Something waited for that has come.
    case finished
    case failed
  }

  let id = UUID()
  let text: String
  var kind = Kind.done
  var action: (title: String, run: () -> Void)?
  /// What Edit's Undo names, where the action takes something back.
  var undoes: String?
  /// What waits until it can no longer be taken back.
  var lapsed: (() -> Void)?

  func seconds(spoken: Bool) -> Double { action == nil ? (spoken ? 8 : 3) : spoken ? 30 : undoes == nil ? 6 : 8 }
}

/// Where the bars of a screen begin, so a notice stands over whichever is highest. Each window and sheet has its own.
@Observable
final class Foot {
  private var tops: [UUID: Double] = [:]
  var top: Double? { tops.values.min() }

  fileprivate func set(_ id: UUID, _ top: Double?) { if tops[id] != top { tops[id] = top } }
}

extension View {
  /// Marks a bar at the foot of the screen, which notices stand over. `ActionBar` marks itself.
  func onFoot(_ on: Bool = true) -> some View { modifier(OnFoot(on: on, edge: \.minY)) }

  /// Marks a screen, whose safe area ends where the tabs or the keyboard begin.
  func aboveFoot() -> some View { background { Color.clear.modifier(OnFoot(on: true, edge: \.maxY)) } }

  /// Says what the session has to say at the foot of a window or sheet, over its bars.
  func showsNotices(_ shown: Bool = true) -> some View { modifier(ShowsNotices(shown: shown)) }

  /// Lets ⌘Z, a shake and a three-finger swipe take back the last of what a screen did, as its own Undo does.
  /// `last` changes with each thing done or taken back.
  func undoes(_ name: String, last: AnyHashable?, when can: Bool, undo: @escaping () -> Void) -> some View {
    modifier(Undoes(name: name, last: last, can: can, undo: undo))
  }
}

private struct OnFoot: ViewModifier {
  @Environment(Foot.self) private var foot: Foot?
  let on: Bool
  let edge: KeyPath<CGRect, CGFloat> & Sendable
  @State private var id = UUID()
  @State private var top: Double?

  func body(content: Content) -> some View {
    if on {
      content
        .onGeometryChange(for: Double.self) { [edge] in $0.frame(in: .global)[keyPath: edge] } action: {
          top = $0
          foot?.set(id, $0)
        }
        .onAppear { foot?.set(id, top) }
        .onDisappear { foot?.set(id, nil) }
    } else {
      content
    }
  }
}

private struct ShowsNotices: ViewModifier {
  let shown: Bool
  @State private var foot = Foot()

  func body(content: Content) -> some View {
    content
      .environment(foot)
      .overlay {
        GeometryReader { space in
          let foot = foot.top.map { max(0, space.frame(in: .global).maxY - $0) } ?? space.safeAreaInsets.bottom
          VStack {
            Spacer(minLength: 0)
            if shown { NoticeBar() }
          }
          .frame(maxWidth: .infinity)
          .padding(.bottom, foot + 8)
        }
        .ignoresSafeArea()
      }
      .modifier(UndoesNotices())
  }
}

private struct NoticeBar: View {
  @Environment(Session.self) private var session
  @Environment(\.dynamicTypeSize) private var type
  @Environment(\.accessibilityReduceMotion) private var calm
  @Environment(\.accessibilityVoiceOverEnabled) private var spoken

  var body: some View {
    ZStack {
      if let notice = session.notice {
        HStack(spacing: 12) {
          if notice.kind == .working { ProgressView().controlSize(.small) }
          if notice.kind == .failed { Image(systemName: "exclamationmark.triangle").foregroundStyle(.red).accessibilityHidden(true) }
          Text(notice.text).lineLimit(type.isAccessibilitySize ? 4 : 2).padding(.vertical, 12)
          if let action = notice.action {
            Button(action.title) { session.act(on: notice) }
              .buttonStyle(.borderless)
              .fontWeight(.semibold)
              .hitArea()
          }
        }
        .font(.subheadline)
        .padding(.horizontal, 16)
        .glassEffect(.regular.interactive(), in: .capsule)
        .padding(.horizontal, 16)
        .gesture(DragGesture(minimumDistance: 10).onEnded { if $0.translation.height > 0 { session.quiet(notice) } })
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("notice")
        .transition(calm ? .opacity : .move(edge: .bottom).combined(with: .opacity))
        .task(id: notice.id) {
          let way = notice.action.map { ". \($0.title) is at the foot of the screen." } ?? ""
          AccessibilityNotification.Announcement(notice.text + way).post()
          guard notice.kind != .working, (try? await Task.sleep(for: .seconds(notice.seconds(spoken: spoken)))) != nil else { return }
          session.quiet(notice)
        }
      }
    }
    .moves(with: session.notice?.id)
    .sensoryFeedback(trigger: session.notice?.id) { _, _ in
      switch session.notice?.kind {
      case .finished: .finished
      case .failed: .failed
      default: nil
      }
    }
  }
}

private struct UndoesNotices: ViewModifier {
  @Environment(Session.self) private var session

  func body(content: Content) -> some View {
    let notice = session.notice
    content.undoes(notice?.undoes ?? "", last: notice?.id, when: notice?.undoes != nil) { if let notice { session.act(on: notice) } }
  }
}

private struct Undoes: ViewModifier {
  @Environment(\.undoManager) private var manager
  let name: String
  let last: AnyHashable?
  let can: Bool
  let undo: () -> Void

  /// What the undo manager keeps for the screen, and drops when it goes.
  private final class Target { var undo: () -> Void = {} }
  @State private var target = Target()

  func body(content: Content) -> some View {
    let _ = target.undo = undo
    content
      .onChange(of: last, initial: true) { offer() }
      .onChange(of: can) { offer() }
      .onDisappear { manager?.removeAllActions(withTarget: target) }
  }

  private func offer() {
    guard let manager, !manager.isUndoing else { return again() }
    manager.removeAllActions(withTarget: target)
    guard can else { return }
    manager.registerUndo(withTarget: target) { target in MainActor.assumeIsolated { target.undo() } }
    manager.setActionName(name)
  }

  /// Taken back through the system, which is still at it: what was done before is offered once it has finished.
  private func again() {
    guard manager != nil else { return }
    Task { offer() }
  }
}
