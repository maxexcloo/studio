import Foundation
import SwiftUI
import Synchronization

/// Studio's changes as they happen, kept open across dropped connections and picked up where they left off.
///
/// Cancelling the task that reads `updates()` closes the connection; reading again replays what was missed,
/// or brings `StudioEvent.reset` once Studio no longer has it, when everything shown must be read again.
public final class EventStream: Sendable {
  public enum Update: Equatable, Sendable {
    case opened
    case event(StudioEvent)
    /// The connection dropped and is tried again at this time.
    case lost(retryAt: Date)
  }

  private let client: StudioClient
  private let session: URLSession
  private let began = Date.now
  private let last = Mutex<String?>(nil)
  /// The latest events given out, as each window reads the stream and one telling is enough for all.
  private let given = Mutex<[String]>([])

  /// Make it before the first read of what it keeps up to date, as Studio counts changes from here.
  public init(client: StudioClient) {
    self.client = client
    session = client.waitingSession()
  }

  /// Whether an event is given out for the first time.
  private func gives(_ id: String) -> Bool {
    given.withLock { given in
      guard !given.contains(id) else { return false }
      given.append(id)
      if given.count > 1000 { given.removeFirst(500) }
      return true
    }
  }

  deinit { session.finishTasksAndInvalidate() }

  /// Ends only by throwing, once the session has ended, or by its task being cancelled.
  public func updates() -> Updates { Updates(stream: self) }

  public struct Updates: AsyncSequence {
    let stream: EventStream
    public func makeAsyncIterator() -> Iterator { Iterator(stream: stream) }
  }

  public struct Iterator: AsyncIteratorProtocol {
    let stream: EventStream
    private var connection: ServerSentEvents<URLSession.AsyncBytes.AsyncIterator>?
    private var attempt = 0
    private var retryAt = Date.distantPast
    private var handled: String?

    init(stream: EventStream) { self.stream = stream }

    public mutating func next() async throws -> Update? {
      // Asking for the next event means the last was dealt with, so a cancelled reader misses none.
      if let handled { stream.last.withLock { $0 = handled } }
      handled = nil
      do {
        while true {
          try Task.checkCancellation()
          guard connection != nil else {
            try await Task.sleep(for: .seconds(max(0, retryAt.timeIntervalSinceNow)))
            connection = try await stream.connect()
            return .opened
          }
          guard let message = try await connection?.next() else { throw URLError(.networkConnectionLost) }
          attempt = 0
          if message.event == "heartbeat" {
            if let id = message.id { stream.last.withLock { $0 = id } }
            continue
          }
          // A reset has the ID of the last event before it, which may have been given out.
          if message.event != "reset", let id = message.id, !stream.gives(id) { continue }
          handled = message.id
          // An event in a shape this app can't read is as good as one it doesn't know.
          return .event((try? StudioEvent(name: message.event, data: message.data)) ?? .unknown(message.event))
        }
      } catch {
        connection = nil
        if Task.isCancelled { return nil }
        if let error = error as? StudioError, error.isSignedOut { throw error }
        let delay = min(30, pow(2, Double(attempt))) * .random(in: 0.5...1)
        attempt = min(attempt + 1, 5)
        retryAt = .now + delay
        return .lost(retryAt: retryAt)
      }
    }
  }

  private func connect() async throws -> ServerSentEvents<URLSession.AsyncBytes.AsyncIterator> {
    let place = last.withLock(\.self)
      .map { URLQueryItem(name: "since", value: $0) }
      ?? URLQueryItem(name: "age", value: String(Int(Date.now.timeIntervalSince(began) * 1000)))
    var request = client.urlRequest(StudioRequest<Nothing>("GET", "/api/events", query: [[place]]))
    // Studio sends a heartbeat every 15 seconds; three missed mean the connection is dead.
    request.timeoutInterval = 45
    let (bytes, response) = try await session.bytes(for: request)
    guard let status = (response as? HTTPURLResponse)?.statusCode, status == 200 else {
      bytes.task.cancel()
      throw StudioClient.error(status: (response as? HTTPURLResponse)?.statusCode ?? 0, data: Data())
    }
    return ServerSentEvents(bytes: bytes.makeAsyncIterator())
  }
}

/// Reads a `text/event-stream`. (`AsyncBytes.lines` drops the blank lines that end each event.)
struct ServerSentEvents<Bytes: AsyncIteratorProtocol> where Bytes.Element == UInt8 {
  struct Message: Equatable {
    var id: String?
    var event = "message"
    var data = Data()
  }

  var bytes: Bytes

  mutating func next() async throws -> Message? {
    var message = Message()
    var line = Data()
    while let byte = try await bytes.next() {
      guard byte == UInt8(ascii: "\n") else {
        if byte != UInt8(ascii: "\r") { line.append(byte) }
        continue
      }
      if line.isEmpty {
        if !message.data.isEmpty { return message }
        message = Message()
        continue
      }
      let colon = line.firstIndex(of: UInt8(ascii: ":")) ?? line.endIndex
      var value = line[colon...].dropFirst()
      if value.first == UInt8(ascii: " ") { value = value.dropFirst() }
      switch String(decoding: line[..<colon], as: UTF8.self) {
      case "id": message.id = String(decoding: value, as: UTF8.self)
      case "event": message.event = String(decoding: value, as: UTF8.self)
      case "data":
        if !message.data.isEmpty { message.data.append(UInt8(ascii: "\n")) }
        message.data.append(value)
      default: break
      }
      line.removeAll(keepingCapacity: true)
    }
    return nil
  }
}

extension View {
  /// Follows an account's changes while this view shows, pausing in the background, where Studio sends
  /// notifications instead.
  public func onStudioEvents(
    _ stream: EventStream, signedOut: @escaping @MainActor () -> Void,
    perform: @escaping @MainActor (EventStream.Update) async -> Void
  ) -> some View {
    modifier(Follow(stream: stream, signedOut: signedOut, perform: perform))
  }
}

private struct Follow: ViewModifier {
  @Environment(\.scenePhase) private var phase
  let stream: EventStream
  let signedOut: @MainActor () -> Void
  let perform: @MainActor (EventStream.Update) async -> Void

  private struct Reading: Equatable {
    let stream: ObjectIdentifier
    let paused: Bool
  }

  func body(content: Content) -> some View {
    content.task(id: Reading(stream: ObjectIdentifier(stream), paused: phase == .background)) {
      guard phase != .background else { return }
      do {
        for try await update in stream.updates() { await perform(update) }
      } catch {
        signedOut()
      }
    }
  }
}
