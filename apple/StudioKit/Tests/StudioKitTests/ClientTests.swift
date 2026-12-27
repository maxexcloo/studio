import Foundation
import Testing

@testable import StudioKit

struct ClientTests {
  @Test func carriesStudiosOwnWords() async {
    let stub = Stub { _, _ in .reply(400, #"{"error":"Give it a name","field":"name"}"#) }
    await #expect(throws: StudioError.refused(status: 400, message: "Give it a name", field: "name")) {
      try await stub.client.send(API.getMe())
    }
    let request = stub.requests.withLock { $0[0] }
    #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer secret")
    #expect(request.value(forHTTPHeaderField: "User-Agent")?.hasPrefix("Studio/") == true)
  }

  @Test func keepsTheTokenToItsOwnServer() {
    let client = StudioClient(server: StudioServer("https://studio.example:8443")!, token: "secret")
    func token(_ address: String) -> String? {
      client.urlRequest(StudioRequest<Data>("GET", address: address)).value(forHTTPHeaderField: "Authorization")
    }
    #expect(token("/api/media/1/thumb") == "Bearer secret")
    #expect(token("https://STUDIO.example:8443/api/media/1/thumb") == "Bearer secret")
    for elsewhere in [
      "https://image.example/1.jpeg", "http://studio.example:8443/1", "https://studio.example/1", "//image.example/1",
      "https://studio.example.evil.example:8443/1",
    ] { #expect(token(elsewhere) == nil, "\(elsewhere)") }
  }

  @Test func ridesOutARestartOnlyWhereItIsSafe() async throws {
    let restarting = Stub { _, before in before == 0 ? .reply(502, "Bad Gateway", type: "text/html") : .reply(200, "null") }
    #expect(try await restarting.client.send(API.getChatPresets()).isEmpty)
    #expect(restarting.count == 2)

    let write = Stub { _, _ in .reply(502, "Bad Gateway", type: "text/html") }
    await #expect(throws: StudioError.self) { try await write.client.send(API.postAuthLogout()) }
    #expect(write.count == 1)

    let final = Stub { _, _ in .reply(502, #"{"error":"Civitai isn't answering"}"#) }
    await #expect(throws: StudioError.refused(status: 502, message: "Civitai isn't answering")) {
      try await final.client.send(API.getMe())
    }
    #expect(final.count == 1)
  }

  @Test func cancels() async {
    let stub = Stub { _, _ in .silence }
    let task = Task { try await stub.client.send(API.getMe()) }
    #expect(await eventually { stub.count == 1 })
    task.cancel()
    await #expect(throws: CancellationError.self) { try await task.value }
  }

  @Test(arguments: [
    (" Studio.example.com/images?a=1 ", "https://studio.example.com"), ("http://10.0.0.2:8080", "http://10.0.0.2:8080"),
    ("localhost:8080", "http://localhost:8080"), ("https://studio.example:443", "https://studio.example"),
  ])
  func readsTypedAddresses(typed: String, url: String) {
    #expect(StudioServer(typed)?.url.absoluteString == url)
  }

  @Test(arguments: ["", "ftp://studio.example", "https://"]) func refusesOtherAddresses(typed: String) {
    #expect(StudioServer(typed) == nil)
  }

  @Test func readsHowSingleSignOnEnded() throws {
    #expect(try SingleSignOn.code(from: URL(string: "com.excloo.studio://sign-in?code=abc")!) == "abc")
    #expect(throws: StudioError.refused(status: 401, message: "Account disabled or deleted. Ask an administrator.")) {
      try SingleSignOn.code(from: URL(string: "com.excloo.studio://sign-in?sign-in=refused")!)
    }
  }
}
