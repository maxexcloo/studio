import Observation
import StudioKit
import SwiftUI

/// Something Studio holds, read when a screen first follows it and again when Studio says it changed.
@Observable
final class Remote<Value: Equatable> {
  private(set) var value: Value?
  private(set) var failure: String?

  @ObservationIgnored private let read: () async throws -> Value
  @ObservationIgnored private var reading: Task<Void, Never>?
  @ObservationIgnored private var followers = 0
  @ObservationIgnored private var stale = true
  /// Whether a read is waiting or under way.
  @ObservationIgnored private var due = false
  /// Runs after each new value.
  @ObservationIgnored var arrived: () -> Void = {}

  /// How long after a change it reads again, so a run of them asks once.
  @ObservationIgnored private let pause: Duration

  init(after pause: Duration = .milliseconds(300), _ read: @escaping () async throws -> Value) {
    self.pause = pause
    self.read = read
  }

  /// Keeps the value current while the task that calls it lives.
  func follow() async {
    followers += 1
    defer {
      followers -= 1
      if followers == 0 { reading?.cancel() }
    }
    if stale { start() }
    try? await Task.sleep(for: .seconds(Int32.max))
  }

  func reload() async {
    start()
    await reading?.value
  }

  /// Reads again a moment after a change.
  func changed() {
    stale = true
    if followers > 0 { start(after: pause) }
  }

  /// Shows a value before Studio confirms it; a read already under way would undo it.
  func set(_ value: Value) {
    reading?.cancel()
    due = false
    self.value = value
  }

  /// Takes on part of the value from a live event, still making any read that was due for the rest of it.
  func edit(_ change: (inout Value) -> Void) {
    guard var next = value else { return }
    change(&next)
    let due = due
    set(next)
    if due { changed() }
  }

  private func start(after delay: Duration = .zero) {
    reading?.cancel()
    due = true
    reading = Task {
      if delay > .zero, (try? await Task.sleep(for: delay)) == nil { return }
      stale = false
      do {
        let value = try await read()
        guard !Task.isCancelled else { return stale = true }
        // The same answer again redraws nothing.
        if value != self.value { self.value = value }
        failure = nil
        due = false
        arrived()
      } catch {
        stale = true
        if !Task.isCancelled {
          failure = error.localizedDescription
          due = false
        }
      }
    }
  }
}

extension View {
  func follows<Value: Equatable>(_ remote: Remote<Value>) -> some View { task { await remote.follow() } }
}

/// A screen of something Studio holds: a wait, what went wrong, or its content.
struct RemoteView<Value: Equatable, Content: View>: View {
  let remote: Remote<Value>
  @ViewBuilder let content: (Value) -> Content

  var body: some View {
    Group {
      if let value = remote.value {
        content(value)
      } else if let failure = remote.failure {
        LoadFailure(message: failure) { await remote.reload() }
      } else {
        ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
      }
    }
    .follows(remote)
  }
}
