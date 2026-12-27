import AVKit
import StudioKit
import SwiftUI

/// A video, played by the system's player while its page shows.
struct PlayerPage: View {
  @Environment(Session.self) private var session
  let item: StoreMedia
  let showing: Bool
  let tap: () -> Void

  @State private var player: AVPlayer?
  @State private var looper: AVPlayerLooper?
  @State private var size = CGSize.zero

  var body: some View {
    ZStack {
      if size != .zero { poster }
      if let player { VideoPlayer(player: player) }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .onGeometryChange(for: CGSize.self) { $0.size } action: { size = $0 }
    .task(id: showing) { showing ? play() : stop() }
    .onDisappear(perform: stop)
    .accessibilityLabel(item.label)
  }

  private var poster: some View {
    let width = min(size.width, size.height * item.ratio)
    return MediaImage(
      id: item.id, variant: .poster, hash: item.thumbhash,
      size: CGSize(width: width, height: width / item.ratio))
  }

  private func play() {
    guard player == nil, let clip = session.player(for: item) else { return }
    let queue = AVQueuePlayer()
    // Short clips go round, as they do on the web.
    looper = AVPlayerLooper(player: queue, templateItem: clip)
    player = queue
    queue.play()
  }

  private func stop() {
    player?.pause()
    looper?.disableLooping()
    looper = nil
    player = nil
  }
}
