import SwiftUI

/// Opens Activity, showing the running work's progress and picture, a dot while work waits and a count of failures.
struct ActivityButton: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router

  var body: some View {
    let queue = session.queue
    Button { router.sheet = .activity } label: {
      ActivityMark(running: queue.running, waiting: queue.waiting > 0)
        .overlay(alignment: .topTrailing) {
          if queue.failures > 0 {
            Text(queue.failures, format: .number.notation(.compactName))
              .font(.caption2.bold())
              .foregroundStyle(.white)
              .padding(.horizontal, 4)
              .frame(minWidth: 16, minHeight: 16)
              .background(.red, in: .capsule)
              .offset(x: 6, y: -6)
          }
        }
        .overlay(alignment: .bottomTrailing) {
          if session.offline {
            Image(systemName: "icloud.slash.fill").font(.system(size: 11)).foregroundStyle(.orange).offset(x: 6, y: 5)
          }
        }
        .contentShape(.rect)
    }
    .accessibilityLabel("Activity")
    .accessibilityValue(value)
    .help("Activity")
  }

  private var value: String {
    let queue = session.queue
    let parts = [
      session.offline ? "Offline" : nil, queue.paused ? "Paused" : nil, queue.running == nil ? nil : "Generating", queue.waiting > 0 ? "\(queue.waiting) Waiting" : nil,
      queue.failures > 0 ? "\(queue.failures) Failed" : nil,
    ]
    return parts.compactMap { $0 }.joined(separator: ", ")
  }
}

/// Reads the running job's progress by itself, so a step redraws only the ring.
private struct ActivityMark: View {
  let running: QueuedJob?
  let waiting: Bool

  var body: some View {
    ZStack {
      if let running {
        if !running.pictures.isEmpty {
          JobPicture(entry: running).clipShape(.circle).padding(4)
        } else {
          Image(systemName: "sparkles").font(.system(size: 11, weight: .semibold))
        }
        Circle().stroke(.quaternary, lineWidth: 2.5)
        Circle()
          .trim(from: 0, to: max(0.03, Double(running.progress) / 100))
          .stroke(.tint, style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
          .rotationEffect(.degrees(-90))
          .animation(.smooth, value: running.progress)
      } else {
        Image(systemName: "list.bullet.rectangle").font(.system(size: 17))
          .overlay(alignment: .topTrailing) {
            if waiting { Circle().fill(.tint).frame(width: 8, height: 8).offset(x: 3, y: -3) }
          }
      }
    }
    .frame(width: 26, height: 26)
  }
}
