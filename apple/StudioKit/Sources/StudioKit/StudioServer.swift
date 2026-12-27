import CryptoKit
import Foundation

/// A Studio's address, as someone types it.
public struct StudioServer: Codable, Hashable, Sendable {
  /// The scheme, host and port alone.
  public let url: URL

  /// An address without a scheme is HTTPS, except on this device.
  public init?(_ address: String) {
    let address = address.trimmingCharacters(in: .whitespacesAndNewlines)
    let typed = URLComponents(string: address.contains("://") ? address : "https://" + address)
    guard let typed, let host = typed.host?.lowercased(), !host.isEmpty, var scheme = typed.scheme?.lowercased(),
      ["http", "https"].contains(scheme)
    else { return nil }
    if !address.contains("://"), ["localhost", "127.0.0.1", "[::1]"].contains(host) { scheme = "http" }
    var origin = URLComponents()
    origin.scheme = scheme
    origin.host = host
    origin.port = typed.port == (scheme == "https" ? 443 : 80) ? nil : typed.port
    guard let url = origin.url else { return nil }
    self.url = url
  }

  /// Whether an address is this Studio's: its scheme, host and port, as another port is another service.
  public func owns(_ url: URL) -> Bool {
    ["http", "https"].contains(url.scheme?.lowercased()) && StudioServer(url.absoluteString) == self
  }

  /// The address to show: the host, with any port.
  public var name: String {
    let host = url.host() ?? url.absoluteString
    return url.port.map { "\(host):\($0)" } ?? host
  }
}

/// An account signed in to a Studio.
public struct StudioSession: Codable, Hashable, Sendable, CustomStringConvertible {
  public let server: StudioServer
  public let account: Int
  let token: String

  public init(server: StudioServer, account: Int, token: String) {
    self.server = server
    self.account = account
    self.token = token
  }

  /// Leaves the token out, so logging a session doesn't give it away.
  public var description: String { "\(server.url.absoluteString) \(account)" }

  /// Where this account's cached files go, apart from every other server's and account's.
  var directory: URL {
    URL.cachesDirectory.appending(path: "Studio/\(fileName(description))", directoryHint: .isDirectory)
  }
}

/// A file name for any text.
func fileName(_ text: String) -> String {
  SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined()
}
