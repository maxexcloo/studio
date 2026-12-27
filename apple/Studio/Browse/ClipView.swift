import AVFoundation
import StudioKit
import SwiftUI

/// A clip that goes round silently, played only while it is on screen.
struct ClipView {
  let asset: AVURLAsset

  init(asset: AVURLAsset) { self.asset = asset }

  /// Loads and plays a clip, freeing its player once it goes.
  final class Player {
    let layer = AVPlayerLayer()
    private var looper: AVPlayerLooper?

    init(_ asset: AVURLAsset) {
      let queue = AVQueuePlayer()
      queue.isMuted = true
      queue.preventsDisplaySleepDuringVideoPlayback = false
      looper = AVPlayerLooper(player: queue, templateItem: AVPlayerItem(asset: asset))
      layer.player = queue
      layer.videoGravity = .resizeAspectFill
      queue.play()
    }

    func stop() {
      layer.player?.pause()
      looper?.disableLooping()
      looper = nil
      layer.player = nil
    }
  }
}

#if os(iOS)
  extension ClipView: UIViewRepresentable {
    func makeUIView(context: Context) -> ClipHost { ClipHost(Player(asset)) }
    func updateUIView(_ view: ClipHost, context: Context) {}
    static func dismantleUIView(_ view: ClipHost, coordinator: ()) { view.player.stop() }
  }

  final class ClipHost: UIView {
    let player: ClipView.Player

    init(_ player: ClipView.Player) {
      self.player = player
      super.init(frame: .zero)
      layer.addSublayer(player.layer)
      isUserInteractionEnabled = false
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    override func layoutSubviews() {
      super.layoutSubviews()
      player.layer.frame = bounds
    }
  }
#else
  extension ClipView: NSViewRepresentable {
    func makeNSView(context: Context) -> ClipHost { ClipHost(Player(asset)) }
    func updateNSView(_ view: ClipHost, context: Context) {}
    static func dismantleNSView(_ view: ClipHost, coordinator: ()) { view.player.stop() }
  }

  final class ClipHost: NSView {
    let player: ClipView.Player

    init(_ player: ClipView.Player) {
      self.player = player
      super.init(frame: .zero)
      wantsLayer = true
      layer?.addSublayer(player.layer)
    }

    required init?(coder: NSCoder) { fatalError("made in code") }

    override func layout() {
      super.layout()
      player.layer.frame = bounds
    }

    override func hitTest(_ point: NSPoint) -> NSView? { nil }
  }
#endif

extension Session {
  /// A clip by its address, signed in only where it is Studio's own.
  func clip(_ address: String) -> AVURLAsset? {
    let client = account.client
    guard let url = URL(string: address, relativeTo: client.server.url)?.absoluteURL else { return nil }
    let cookies = client.server.owns(url) ? client.cookie.map { [AVURLAssetHTTPCookiesKey: [$0]] } : nil
    return AVURLAsset(url: url, options: cookies)
  }
}
