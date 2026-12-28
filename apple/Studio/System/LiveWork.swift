#if os(iOS)
  import ActivityKit
  import OSLog
  import StudioKit
  import SwiftUI

  extension View {
    /// Shows the run being made on the Lock Screen and in the Dynamic Island.
    func showsLiveWork() -> some View { modifier(LiveWork()) }
  }

  /// Takes down what an account signed out of was making.
  enum LiveActivities {
    @concurrent nonisolated static func end() async {
      for activity in Activity<WorkAttributes>.activities { await activity.end(nil, dismissalPolicy: .immediate) }
    }
  }

  /// Follows the queue while the app can, then leaves the time the run should end for the system to count to.
  private struct LiveWork: ViewModifier {
    static let setting = "liveActivities"

    @Environment(Session.self) private var session
    @AppStorage(LiveWork.setting) private var on = true
    /// The one shown, by its ID.
    @State private var activity: String?
    @State private var ready = false

    func body(content: Content) -> some View {
      let work = on ? now : nil
      content
        .task(id: work) {
          if !ready {
            ready = true
            // One left from before the app closed is taken up again rather than doubled. An ended one lingers but can't change.
            activity = Activity<WorkAttributes>.activities.first { $0.activityState == .active || $0.activityState == .stale }?.id
            await Self.keepOnly(activity)
          }
          await show(work)
        }
    }

    /// The oldest run at work that a person began, as Dream's never end.
    private var now: WorkAttributes.ContentState? {
      let queue = session.queue
      guard let job = queue.running, job.job.origin != "dream" else { return nil }
      let left = job.left(at: .now, usually: queue.times[job.job.model])
      let ends = left.map { Date(timeIntervalSinceReferenceDate: (Date.now.timeIntervalSinceReferenceDate + $0).rounded()) }
      let began = ends.map { end in
        // The bar starts where the run already is.
        let share = min(max(Double(job.progress) / 100, 0), 0.99)
        return end - (left ?? 0) / (1 - share)
      }
      return WorkAttributes.ContentState(
        title: job.title, phase: job.phase?.capitalized ?? "Making", progress: job.progress, waiting: queue.waiting, began: began, ends: ends)
    }

    private func show(_ work: WorkAttributes.ContentState?) async {
      guard let work else {
        guard let ending = activity else { return }
        activity = nil
        await Self.finish(ending)
        return
      }
      // Another window may have begun it.
      if activity == nil { activity = Activity<WorkAttributes>.activities.first { $0.activityState == .active || $0.activityState == .stale }?.id }
      let content = ActivityContent(state: work, staleDate: (work.ends ?? .now) + 60)
      if let activity {
        await Self.update(activity, content)
      } else if ActivityAuthorizationInfo().areActivitiesEnabled, UIApplication.shared.applicationState == .active {
        do {
          activity = try Activity.request(attributes: WorkAttributes(), content: content).id
        } catch {
          Logger(subsystem: "com.excloo.studio", category: "live").error("Live Activity refused: \(error)")
        }
      }
    }

    // Activities belong to the system, so they are changed off the main actor.
    private nonisolated static func shown(_ id: String) -> Activity<WorkAttributes>? {
      Activity<WorkAttributes>.activities.first { $0.id == id }
    }

    @concurrent private nonisolated static func update(_ id: String, _ content: ActivityContent<WorkAttributes.ContentState>) async {
      await shown(id)?.update(content)
    }

    @concurrent private nonisolated static func keepOnly(_ id: String?) async {
      for extra in Activity<WorkAttributes>.activities where extra.id != id { await extra.end(nil, dismissalPolicy: .immediate) }
    }

    @concurrent private nonisolated static func finish(_ id: String) async {
      guard let ending = shown(id) else { return }
      var last = ending.content.state
      (last.finished, last.progress, last.waiting, last.phase) = (true, 100, 0, "Finished")
      await ending.end(ActivityContent(state: last, staleDate: nil), dismissalPolicy: .after(.now + 120))
    }
  }
#endif
