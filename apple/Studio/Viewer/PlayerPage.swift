import AVKit
import StudioKit
import SwiftUI

/// A video or sound, played by the system's player while its page shows.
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
      id: item.id, variant: item.kind == "video" ? .poster : .thumb, hash: item.thumbhash,
      size: CGSize(width: width, height: width / item.ratio))
  }

  private func play() {
    guard player == nil else { return }
    let client = session.account.client
    guard let url = client.urlRequest(API.getMediaFile(id: String(item.id), size: "display")).url else { return }
    let asset = AVURLAsset(url: url, options: client.cookie.map { [AVURLAssetHTTPCookiesKey: [$0]] })
    let queue = AVQueuePlayer()
    // Short clips go round, as they do on the web.
    if item.kind == "video" { looper = AVPlayerLooper(player: queue, templateItem: AVPlayerItem(asset: asset)) }
    if item.kind == "audio" {
      queue.insert(AVPlayerItem(asset: asset), after: nil)
      #if os(iOS)
        try? AVAudioSession.sharedInstance().setCategory(.playback)
      #endif
    }
    player = queue
    if item.kind == "video" { queue.play() }
  }

  private func stop() {
    player?.pause()
    looper?.disableLooping()
    looper = nil
    player = nil
  }
}
