import Foundation
import Observation
import StudioKit

/// Which Studio the app is connected to, and as whom.
@Observable
final class AppModel {
  enum Phase {
    case starting
    case signedOut(notice: String?)
    case signedIn(Session)
  }

  private(set) var phase = Phase.starting
  /// The address last signed in to, which sign-in offers again.
  @ObservationIgnored private(set) var address = UserDefaults.standard.string(forKey: "server") ?? ""

  var session: Session? {
    if case .signedIn(let session) = phase { session } else { nil }
  }

  func start() async {
    guard case .starting = phase else { return }
    if let saved = try? await SessionStore().all().first {
      open(StudioAccount(saved))
    } else {
      phase = .signedOut(notice: nil)
    }
  }

  func signIn(to server: StudioServer, with credentials: Credentials) async throws {
    let saved = try await StudioClient(server: server).signIn(credentials)
    try await SessionStore().save(saved)
    address = server.url.absoluteString
    UserDefaults.standard.set(address, forKey: "server")
    open(StudioAccount(saved))
  }

  /// Signs out here at once; Studio ends the session when it can be reached.
  func signOut() {
    guard let session else { return }
    session.stop()
    phase = .signedOut(notice: nil)
    Task { try? await session.account.signOut(from: SessionStore()) }
  }

  private func open(_ account: StudioAccount) {
    let session = Session(account: account)
    session.ended = { [weak self, weak session] in
      guard let self, let session, self.session === session else { return }
      session.stop()
      phase = .signedOut(notice: "You were signed out. Sign in again to continue.")
      Task { try? await account.signOut(from: SessionStore()) }
    }
    phase = .signedIn(session)
    session.start()
  }
}
