import Foundation
import Testing

@testable import StudioKit

struct EventStreamTests {
  static func query(_ stub: Stub, _ index: Int) -> String { stub.requests.withLock { $0[index].url!.query()! } }

  @Test func resumesAfterTheLastEventDealtWith() async throws {
    let stub = Stub { _, before in
      before == 0
        ? .open("retry: 3000\n\nid: a\nevent: heartbeat\ndata: {}\n\nid: b\nevent: media.deleted\ndata: {\"id\":1}\n\nid: c\nevent: media.deleted\ndata: {\"id\":2}\n\n")
        : .open("id: z\nevent: reset\ndata: {}\n\n")
    }
    let stream = EventStream(client: stub.client)
    let reader = Task {
      var seen: [EventStream.Update] = []
      for try await update in stream.updates() {
        seen.append(update)
        // Cancelled while handling the second event, as going to the background would.
        if seen.count == 3 { try? await Task.sleep(for: .seconds(60)) }
      }
      return seen
    }
    #expect(await eventually { stub.count == 1 })
    try await Task.sleep(for: .milliseconds(300))
    reader.cancel()
    #expect(try await reader.value == [.opened, .event(.mediaDeleted(StoreRemovedID(1))), .event(.mediaDeleted(StoreRemovedID(2)))])
    #expect(Self.query(stub, 0).hasPrefix("age="))

    var again = stream.updates().makeAsyncIterator()
    #expect(try await again.next() == .opened)
    #expect(try await again.next() == .event(.reset))
    #expect(Self.query(stub, 1) == "since=c")
  }

  @Test func reconnectsUntilSignedOut() async throws {
    let stub = Stub { _, before in
      before == 0 ? .reply(200, "id: a\nevent: reset\ndata: {}\n\n", type: "text/event-stream") : .reply(401, "{}")
    }
    var updates = EventStream(client: stub.client).updates().makeAsyncIterator()
    #expect(try await updates.next() == .opened)
    #expect(try await updates.next() == .event(.reset))
    guard case .lost = try await updates.next() else { throw CancellationError() }
    await #expect(throws: StudioError.self) { _ = try await updates.next() }
    #expect(Self.query(stub, 1) == "since=a")
  }
}

extension StoreRemovedID {
  init(_ id: Int) { self = try! Wire.decode(Self.self, from: Data(#"{"id":\#(id)}"#.utf8)) }
}
