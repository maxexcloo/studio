import StudioKit
import SwiftUI

/// A result still to come: Radiance's picture of it so far, soft, and how far along it is.
struct WaitingTile: View {
  @Environment(Session.self) private var session
  let slot: Slot
  let job: StoreJob?
  let size: CGSize

  var body: some View {
    let live = job.map { session.iterate.live.job($0.id, status: $0.status, progress: $0.progress, error: $0.error) }
    ZStack {
      Rectangle().fill(.quaternary)
      if let preview = live?.previews[slot.index] {
        Image(decorative: preview, scale: 1).resizable().interpolation(.high).scaledToFill()
      }
      if let live, live.status == "running" {
        ProgressView(value: Double(live.progress), total: 100).frame(maxWidth: size.width * 0.6)
      }
    }
    .frame(width: size.width, height: size.height)
    .clipped()
    .accessibilityElement()
    .accessibilityLabel("Generating")
    .accessibilityValue(live.map { "\($0.progress)%" } ?? "")
  }
}
