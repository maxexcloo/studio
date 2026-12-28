import Foundation
import Observation
import StudioKit

/// Which Studio the app is connected to, and as whom.
@Observable
final class AppModel {
  enum Phase {
    case starting
    case signedOut(notice: String?)
    case signedIn(StudioPage)
  }

  private(set) var phase = Phase.starting
  @ObservationIgnored private var starting = false
  /// The address last signed in to, which sign-in offers again.
  @ObservationIgnored private(set) var address = UserDefaults.standard.string(forKey: "server") ?? ""
  /// A link opened before anyone had signed in.
  @ObservationIgnored private var waiting: URL?

  var page: StudioPage? { if case .signedIn(let page) = phase { page } else { nil } }
  var look: Look { page?.look ?? .kept }

  func start() async {
    guard case .starting = phase, !starting else { return }
    starting = true
    let kept = (try? await SessionStore().all()) ?? []
    #if DEBUG
      // `-forget YES` starts signed out, for trying sign-in.
      if UserDefaults.standard.bool(forKey: "forget") {
        for saved in kept { try? await SessionStore().remove(saved) }
        UserDefaults.standard.removeObject(forKey: "server")
        (address, phase) = ("", .signedOut(notice: nil))
        return
      }
      // `-connect <address>` opens a single-user Studio, for trying the app without typing.
      if let server = UserDefaults.standard.string(forKey: "connect").flatMap(StudioServer.init),
        server.url.absoluteString != address || !kept.contains(where: { $0.server == server })
      {
        do { try await signIn(to: server, with: .thisComputer) } catch { phase = .signedOut(notice: error.localizedDescription) }
        return
      }
    #endif
    if let saved = kept.first(where: { $0.server.url.absoluteString == address }) ?? kept.first {
      open(saved)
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
    open(saved)
  }

  /// Opens a link to a part of Studio: the server's own address, or `studio-web://` and its path.
  func open(_ url: URL) {
    guard let page else { return waiting = url }
    page.follow(url)
  }

  private func open(_ session: StudioSession) {
    let page = StudioPage(session: session)
    page.ended = { [weak self, weak page] in
      guard let self, let page, self.page === page else { return }
      phase = .signedOut(notice: nil)
      Task {
        await page.forget()
        try? await SessionStore().remove(session)
        _ = try? await page.client.send(API.postAuthLogout())
      }
    }
    phase = .signedIn(page)
    page.start()
    if let waiting { page.follow(waiting) }
    waiting = nil
  }
}
