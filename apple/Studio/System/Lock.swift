import LocalAuthentication
import SwiftUI

/// Hides Studio until its person unlocks it, while the setting is on, and in the app switcher.
@Observable
final class Lock {
  static let shared = Lock()

  /// Whether it asks for Face ID, Touch ID or the passcode.
  var on: Bool {
    didSet { UserDefaults.standard.set(on, forKey: "lock") }
  }
  private(set) var locked: Bool
  /// Whether something covers the app: it is locked, or leaving the screen.
  private(set) var covered: Bool
  private var asking = false
  /// Each window's phase, as one closing or put away isn't leaving the app while another is open.
  @ObservationIgnored private var phases: [UUID: ScenePhase] = [:]

  private init() {
    let saved = UserDefaults.standard.bool(forKey: "lock")
    (on, locked, covered) = (saved, saved, saved)
  }

  /// What this device unlocks with, in its own words.
  static let method: String = {
    let context = LAContext()
    _ = context.canEvaluatePolicy(.deviceOwnerAuthenticationWithBiometrics, error: nil)
    return switch context.biometryType {
    case .faceID: "Face ID"
    case .touchID: "Touch ID"
    case .opticID: "Optic ID"
    default: "Passcode"
    }
  }()

  func moved(_ window: UUID, to next: ScenePhase?) {
    phases[window] = next
    guard let phase = [ScenePhase.active, .inactive, .background].first(where: phases.values.contains) else { return }
    guard on else { return covered = false }
    switch phase {
    case .active: if locked { Task { await unlock() } } else { covered = false }
    // The system's own sheet makes the app inactive, which isn't leaving it.
    case .inactive: if !asking { covered = true }
    case .background: (locked, covered) = (true, true)
    @unknown default: break
    }
  }

  func unlock() async {
    guard locked, !asking else { return }
    asking = true
    defer { asking = false }
    if await ask("Unlock Studio") { (locked, covered) = (false, false) }
  }

  /// Turns the lock on or off, once the person proves it is theirs.
  func set(_ next: Bool) async {
    asking = true
    defer { asking = false }
    if await ask(next ? "Lock Studio" : "Stop locking Studio") { on = next }
  }

  private func ask(_ why: String) async -> Bool {
    (try? await LAContext().evaluatePolicy(.deviceOwnerAuthentication, localizedReason: why)) ?? false
  }
}

private struct LockCover: View {
  private let lock = Lock.shared

  var body: some View {
    ZStack {
      Rectangle().fill(.background)
      Image("StudioMark").resizable().scaledToFit().frame(width: 72, height: 72).accessibilityHidden(true)
      if lock.locked {
        VStack {
          Spacer()
          Button("Unlock Studio") { Task { await lock.unlock() } }.prominent().controlSize(.large).padding(.bottom, 48)
        }
      }
    }
    .ignoresSafeArea()
  }
}

extension View {
  /// Covers a window, and everything over it, while Studio is locked.
  func locks() -> some View { modifier(Locking()) }
}

private struct Locking: ViewModifier {
  @Environment(\.scenePhase) private var phase
  @State private var window = UUID()

  func body(content: Content) -> some View {
    content
      .onChange(of: phase, initial: true) { Lock.shared.moved(window, to: phase) }
      .onDisappear { Lock.shared.moved(window, to: nil) }
      #if os(iOS)
        // Sheets stand over the app's own window, so the cover has one above them.
        .background { CoverWindow(shown: Lock.shared.covered) }
      #else
        .overlay { if Lock.shared.covered { LockCover() } }
      #endif
  }
}

#if os(iOS)
  private struct CoverWindow: UIViewRepresentable {
    let shown: Bool

    func makeUIView(context: Context) -> Holder { Holder() }
    func updateUIView(_ view: Holder, context: Context) { view.shown = shown }

    final class Holder: UIView {
      var shown = false { didSet { if shown != oldValue { show() } } }
      private var cover: UIWindow?

      override func didMoveToWindow() {
        super.didMoveToWindow()
        show()
      }

      private func show() {
        guard shown, let scene = window?.windowScene else {
          cover?.isHidden = true
          cover = nil
          return
        }
        guard cover == nil else { return }
        let next = UIWindow(windowScene: scene)
        next.windowLevel = .alert + 1
        next.rootViewController = UIHostingController(rootView: LockCover())
        next.isHidden = false
        cover = next
      }
    }
  }
#endif
