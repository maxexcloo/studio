import Foundation
import Synchronization

@testable import StudioKit

/// A Studio that answers with canned data, each on its own host.
final class Stub: Sendable {
  enum Answer: Sendable {
    case reply(Int, String, type: String = "application/json")
    case data(Data)
    /// An answer that stays open after this.
    case open(String)
    /// No answer at all.
    case silence
  }

  let server = StudioServer("https://\(UUID().uuidString.lowercased()).example")!
  let requests = Mutex<[URLRequest]>([])
  let stopped = Mutex(0)
  private let answer: @Sendable (URLRequest, Int) -> Answer
  private static let stubs = Mutex<[String: Stub]>([:])

  /// `answer` is given each request and how many came before it.
  init(_ answer: @escaping @Sendable (URLRequest, Int) -> Answer) {
    self.answer = answer
    Self.stubs.withLock { $0[server.name] = self }
  }

  var client: StudioClient {
    StudioClient(server: server, token: "secret") {
      let configuration = URLSessionConfiguration.ephemeral
      configuration.protocolClasses = [Loader.self]
      return configuration
    }
  }

  var count: Int { requests.withLock(\.count) }

  private final class Loader: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
      let stub = Stub.stubs.withLock { $0[request.url!.host()!]! }
      let before = stub.requests.withLock { $0.append(request); return $0.count - 1 }
      func respond(_ status: Int, _ type: String, _ data: Data) {
        let response = HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": type])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
      }
      switch stub.answer(request, before) {
      case .reply(let status, let body, let type):
        respond(status, type, Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
      case .data(let data):
        respond(200, "application/octet-stream", data)
        client?.urlProtocolDidFinishLoading(self)
      case .open(let body): respond(200, "text/event-stream", Data(body.utf8))
      case .silence: break
      }
    }

    override func stopLoading() {
      Stub.stubs.withLock { $0[request.url!.host()!]! }.stopped.withLock { $0 += 1 }
    }
  }
}

/// Waits for something another task does, for up to five seconds.
func eventually(_ condition: () async -> Bool) async -> Bool {
  for _ in 0..<500 {
    if await condition() { return true }
    try? await Task.sleep(for: .milliseconds(10))
  }
  return false
}
