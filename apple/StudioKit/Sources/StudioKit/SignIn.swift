import CryptoKit
import Foundation

/// How someone proves who they are.
public enum Credentials: Sendable {
  case password(username: String, password: String)
  /// A finished single sign-on, with the address it returned to the app.
  case singleSignOn(SingleSignOn, callback: URL)
  /// A single-user Studio on this computer, which asks for nothing.
  case thisComputer
}

/// One single sign-on, to open in the system's sign-in sheet.
public struct SingleSignOn: Sendable {
  /// The scheme of the address sign-in returns to.
  public static let scheme = "com.excloo.studio"

  let verifier: String

  public init() {
    let random = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }
    verifier = Self.base64URL(random)
  }

  public func url(for server: StudioServer) -> URL {
    let challenge = Self.base64URL(Data(SHA256.hash(data: Data(verifier.utf8))))
    return server.url.appending(path: "api/auth/login").appending(queryItems: [
      URLQueryItem(name: "code_challenge", value: challenge),
      URLQueryItem(name: "code_challenge_method", value: "S256"),
    ])
  }

  static func code(from callback: URL) throws -> String {
    let items = URLComponents(url: callback, resolvingAgainstBaseURL: false)?.queryItems ?? []
    if let code = items.first(where: { $0.name == "code" })?.value { return code }
    let message =
      switch items.first(where: { $0.name == "sign-in" })?.value {
      case "refused": "Account disabled or deleted. Ask an administrator."
      case "unavailable": "Single sign-on is unavailable right now."
      default: "Single sign-on didn't finish. Try again."
      }
    throw StudioError.refused(status: 401, message: message)
  }

  private static func base64URL(_ data: Data) -> String {
    data.base64EncodedString().replacing("+", with: "-").replacing("/", with: "_").replacing("=", with: "")
  }
}

extension StudioClient {
  /// Signs in and returns the session, which the caller keeps in a `SessionStore`.
  @concurrent public func signIn(_ credentials: Credentials) async throws -> StudioSession {
    var form = Form()
    switch credentials {
    case .password(let username, let password): (form.username, form.password) = (username, password)
    case .singleSignOn(let signOn, let callback):
      (form.code, form.codeVerifier) = (try SingleSignOn.code(from: callback), signOn.verifier)
    case .thisComputer: break
    }
    let token = try await send(StudioRequest<Token>("POST", "/api/auth/token", body: .json(form))).token
    let me = try await StudioClient(server: server, token: token, configuration: configuration).send(API.getMe())
    return StudioSession(server: server, account: me.id, token: token)
  }

  // Written by hand until the route (#5159) is in the contract.
  private struct Form: Encodable { var code, codeVerifier, username, password: String? }
  private struct Token: Decodable { let token: String }
}
