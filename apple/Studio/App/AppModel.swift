import Foundation
import Observation
import StudioKit
import WidgetKit

/// Which Studio the app is connected to, and as whom.
@Observable
final class AppModel {
  enum Phase {
    case starting
    case signedOut(notice: String?)
    case signedIn(Session)
  }

  private(set) var phase = Phase.starting
  @ObservationIgnored private var starting = false
  /// Whether every window is in the background.
  @ObservationIgnored var paused = false {
    didSet { session?.live(paused: paused) }
  }
  /// The address last signed in to, which sign-in offers again.
  @ObservationIgnored private(set) var address = UserDefaults.standard.string(forKey: "server") ?? ""

  var session: Session? {
    if case .signedIn(let session) = phase { session } else { nil }
  }

  func start() async {
    // Every window asks, and a second account opened over the first would follow it unseen.
    guard case .starting = phase, !starting else { return }
    starting = true
    #if DEBUG
      // `-connect <address>` opens a single-user Studio, for trying the app without typing.
      if let server = UserDefaults.standard.string(forKey: "connect").flatMap(StudioServer.init) {
        do { try await signIn(to: server, with: .thisComputer) } catch { phase = .signedOut(notice: "\(error)") }
        // `-show create` opens a sheet, where nothing can press a button.
        switch UserDefaults.standard.string(forKey: "show") {
        case "create": session?.router.sheet = .composer(.blank)
        case "activity": session?.router.sheet = .activity
        default: break
        }
        return
      }
    #endif
    let kept = (try? await SessionStore().all()) ?? []
    if let saved = kept.first(where: { $0.server.url.absoluteString == address }) ?? kept.first {
      open(StudioAccount(saved))
    } else {
      phase = .signedOut(notice: nil)
    }
  }

  func signIn(to server: StudioServer, with credentials: Credentials) async throws {
    let saved = try await StudioClient(server: server).signIn(credentials)
    do {
      try await SessionStore().save(saved)
    } catch let error as NSError {
      // A Mac build signed without a team has no Keychain of its own, so a debug one forgets on quitting.
      #if DEBUG && os(macOS)
        guard error.code == Int(errSecMissingEntitlement) else { throw error }
      #else
        throw error
      #endif
    }
    address = server.url.absoluteString
    UserDefaults.standard.set(address, forKey: "server")
    let asked = if case .thisComputer = credentials { false } else { true }
    UserDefaults.standard.set(!asked, forKey: "singleUser")
    open(StudioAccount(saved))
    // One left by an earlier install would otherwise be what the widget, shortcuts and Share use.
    for other in (try? await SessionStore().all()) ?? [] where other.description != saved.description {
      Task { try? await StudioAccount(other).signOut(from: SessionStore(), device: Notifications.device) }
    }
  }

  /// Signs out here at once; Studio ends the session when it can be reached.
  func signOut() {
    guard let session else { return }
    leave(session, saying: nil)
  }

  /// Forgets an account here at once, with everything of its the system shows for the app.
  private func leave(_ session: Session, saying notice: String?) {
    session.stop()
    phase = .signedOut(notice: notice)
    Notifications.leave()
    Task {
      await Spotlight.forgetAll()
      #if os(iOS)
        await LiveActivities.end()
      #endif
      try? await session.account.signOut(from: SessionStore(), device: Notifications.device)
      WidgetCenter.shared.reloadAllTimelines()
    }
  }

  /// Drops what this device keeps for whoever was signed in before, which names their items, chats and projects.
  private func settle(_ account: StudioAccount) {
    let defaults = UserDefaults.standard
    let name = account.session.description
    defer { defaults.set(name, forKey: "account") }
    guard let last = defaults.string(forKey: "account"), last != name else { return }
    Composer.forget()
    let kept = [
      "browse.civitai", "browse.reddit", "chat.list", "chat.models", "chat.unsent", "compare.setup", "guidance", "iterate.model", "iterate.writer",
    ]
    for key in defaults.dictionaryRepresentation().keys where kept.contains(key) || key.hasPrefix("dream.deck.") {
      defaults.removeObject(forKey: key)
    }
  }

  private func open(_ account: StudioAccount) {
    settle(account)
    let session = Session(account: account)
    session.ended = { [weak self, weak session] in
      guard let self, let session, self.session === session else { return }
      leave(session, saying: "You were signed out. Sign in again to continue.")
    }
    phase = .signedIn(session)
    session.start()
    session.live(paused: paused)
    WidgetCenter.shared.reloadAllTimelines()
  }
}
