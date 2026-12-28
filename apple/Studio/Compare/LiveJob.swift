import CoreGraphics
import Foundation
import ImageIO
import Observation
import StudioKit

/// A job under way, watched on its own so its progress redraws only the tile showing it.
@Observable
final class LiveJob {
  fileprivate(set) var status: String
  fileprivate(set) var progress: Int
  fileprivate(set) var error: String?
  /// Radiance's pictures of each result so far.
  fileprivate(set) var previews: [Int: CGImage] = [:]

  fileprivate init(status: String, progress: Int, error: String?) {
    self.status = status
    self.progress = progress
    self.error = error
  }

  var working: Bool { ["queued", "running", "cancelling"].contains(status) }
}

/// The jobs a screen shows.
final class LiveJobs {
  private unowned let session: Session
  private var jobs: [Int: LiveJob] = [:]
  private var fetching: Set<String> = []

  init(session: Session) { self.session = session }

  /// A job as last heard of, starting from what the screen read.
  func job(_ id: Int, status: String, progress: Int, error: String? = nil) -> LiveJob {
    if let job = jobs[id] { return job }
    let job = LiveJob(status: status, progress: progress, error: error)
    jobs[id] = job
    return job
  }

  /// Takes what a fresh read says, for changes whose events were missed.
  func settle(_ id: Int, status: String, progress: Int, error: String?) {
    guard let job = jobs[id], job.status != status else { return }
    (job.status, job.progress, job.error) = (status, progress, error)
  }

  func receive(_ event: StudioEvent) {
    switch event {
    case .jobQueued(let job), .jobProgress(let job), .jobCancelling(let job), .jobDone(let job), .jobFailed(let job),
      .jobCancelled(let job), .jobFallback(let job):
      guard let live = jobs[job.id] else { return }
      if live.status != job.status { live.status = job.status }
      if live.progress != job.progress { live.progress = job.progress }
      live.error = job.error
      if !live.working { live.previews = [:] }
    case .jobStep(let step):
      if let live = jobs[step.id], live.progress != step.progress { live.progress = step.progress }
    case .jobPartial(let partial):
      preview(partial)
    default: break
    }
  }

  private func preview(_ partial: QueuePartial) {
    guard let match = partial.url.firstMatch(of: /\/jobs\/(\d+)\/previews\//), let id = Int(match.1), let live = jobs[id] else { return }
    let key = "\(id) \(partial.index)"
    // The next one follows soon, so one that comes while another loads is skipped.
    guard fetching.insert(key).inserted else { return }
    Task {
      defer { fetching.remove(key) }
      let request = API.getJobsPreviews(id: String(id), index: String(partial.index))
      guard let data = try? await session.account.client.send(request), let image = await decode(data), live.working else { return }
      live.previews[partial.index] = image
    }
  }

  @concurrent private nonisolated func decode(_ data: Data) async -> CGImage? {
    guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
    // Tiny, so it shows soft without a blur drawn again every frame.
    let options: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceShouldCacheImmediately: true,
      kCGImageSourceThumbnailMaxPixelSize: 40,
    ]
    return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
  }
}
