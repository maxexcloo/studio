import AVFoundation
import StudioKit
import SwiftUI

extension Session {
  /// A clip's copy for the screen, signed in.
  func clip(_ id: Int) -> AVPlayerItem? {
    let client = account.client
    guard let url = client.urlRequest(API.getMediaFile(id: String(id), size: "display")).url else { return nil }
    return AVPlayerItem(asset: AVURLAsset(url: url, options: client.cookie.map { [AVURLAssetHTTPCookiesKey: [$0]] }))
  }
}

/// Two clips started together and looped as one, so the same moment shows on both sides.
final class ClipPair {
  let left: AVPlayer
  let right: AVPlayer
  private var following: Task<Void, Never>?

  init?(left: Int, right: Int, session: Session) {
    guard let one = session.clip(left), let two = session.clip(right) else { return nil }
    self.left = AVPlayer(playerItem: one)
    self.right = AVPlayer(playerItem: two)
    for player in [self.left, self.right] {
      player.actionAtItemEnd = .pause
      player.automaticallyWaitsToMinimizeStalling = false
    }
    self.right.isMuted = true
  }

  func play() {
    guard following == nil else { return }
    following = Task { [left, right] in
      let clips = [left, right]
      for clip in clips {
        while clip.currentItem?.status == .unknown {
          guard (try? await Task.sleep(for: .milliseconds(50))) != nil else { return }
        }
      }
      while !Task.isCancelled {
        for clip in clips { await clip.seek(to: .zero, toleranceBefore: .zero, toleranceAfter: .zero) }
        let start = CMTimeAdd(CMClockGetTime(CMClockGetHostTimeClock()), CMTime(value: 1, timescale: 10))
        for clip in clips { clip.setRate(1, time: .zero, atHostTime: start) }
        let longest = clips.compactMap { $0.currentItem?.duration.seconds }.filter(\.isFinite).max() ?? 0
        guard longest > 0, (try? await Task.sleep(for: .seconds(longest + 0.1))) != nil else { return }
      }
    }
  }

  func stop() {
    following?.cancel()
    following = nil
    left.pause()
    right.pause()
  }
}

/// A clip that goes round while it shows, without controls.
struct LoopingClip: View {
  @Environment(Session.self) private var session
  let id: Int
  let muted: Bool

  @State private var player: AVQueuePlayer?
  @State private var looper: AVPlayerLooper?

  var body: some View {
    ClipSurface(player: player)
      .onAppear {
        guard player == nil, let item = session.clip(id) else { return }
        let queue = AVQueuePlayer()
        queue.isMuted = muted
        looper = AVPlayerLooper(player: queue, templateItem: item)
        queue.play()
        player = queue
      }
      .onDisappear {
        player?.pause()
        looper?.disableLooping()
        (player, looper) = (nil, nil)
      }
      .onChange(of: muted) { player?.isMuted = muted }
      .accessibilityHidden(true)
  }
}

private struct ClipSurface {
  let player: AVPlayer?
}

#if os(iOS)
  extension ClipSurface: UIViewRepresentable {
    final class Surface: UIView {
      override static var layerClass: AnyClass { AVPlayerLayer.self }
    }

    func makeUIView(context: Context) -> Surface {
      let view = Surface()
      view.isUserInteractionEnabled = false
      return view
    }

    func updateUIView(_ view: Surface, context: Context) { (view.layer as! AVPlayerLayer).player = player }
  }
#else
  extension ClipSurface: NSViewRepresentable {
    func makeNSView(context: Context) -> NSView {
      let view = NSView()
      view.layer = AVPlayerLayer()
      view.wantsLayer = true
      return view
    }

    func updateNSView(_ view: NSView, context: Context) { (view.layer as! AVPlayerLayer).player = player }
  }
#endif
