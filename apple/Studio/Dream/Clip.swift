import AVFoundation
import StudioKit
import SwiftUI

/// Whether clips play with sound, remembered on this device.
@Observable
final class ClipSound {
  static let shared = ClipSound()

  var muted = UserDefaults.standard.bool(forKey: "clips.muted") {
    didSet {
      UserDefaults.standard.set(muted, forKey: "clips.muted")
      #if os(iOS)
        // Asked for, sound plays whatever the ring switch says; otherwise it follows it, over other audio.
        try? AVAudioSession.sharedInstance().setCategory(muted ? .ambient : .playback)
      #endif
    }
  }
}

/// One looping clip, loaded before it shows so it plays the moment its card comes up.
@Observable
final class Clip {
  @ObservationIgnored let player = AVQueuePlayer()
  @ObservationIgnored private let looper: AVPlayerLooper
  @ObservationIgnored private var watching: Any?
  private(set) var playing = false
  private(set) var progress = 0.0
  /// Paused by hand, which lasts until its card goes.
  private(set) var held = false

  init?(_ item: StoreMedia, client: StudioClient) {
    let request = client.urlRequest(API.getMediaFile(id: String(item.shown.id), size: "display"))
    guard let url = request.url else { return nil }
    let asset = AVURLAsset(url: url, options: client.cookie.map { [AVURLAssetHTTPCookiesKey: [$0]] })
    let template = AVPlayerItem(asset: asset)
    template.preferredForwardBufferDuration = 4
    looper = AVPlayerLooper(player: player, templateItem: template)
    player.isMuted = ClipSound.shared.muted
    player.preventsDisplaySleepDuringVideoPlayback = false
  }

  func play(from start: Bool = false) {
    if start { held = false }
    guard !held, !playing else { return }
    player.isMuted = ClipSound.shared.muted
    player.play()
    playing = true
    guard watching == nil else { return }
    watching = player.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 10), queue: .main) { [weak self] time in
      MainActor.assumeIsolated {
        guard let self, let length = self.player.currentItem?.duration.seconds, length.isFinite, length > 0 else { return }
        self.progress = min(1, max(0, time.seconds / length))
      }
    }
  }

  func pause(byHand: Bool = false) {
    if byHand { held = true }
    guard playing else { return }
    player.pause()
    playing = false
    if let watching { player.removeTimeObserver(watching) }
    watching = nil
  }

  func toggle() {
    if playing { return pause(byHand: true) }
    held = false
    play()
  }

  func seek(to share: Double) {
    guard let length = player.currentItem?.duration, length.isNumeric else { return }
    progress = min(1, max(0, share))
    player.seek(
      to: CMTime(seconds: length.seconds * progress, preferredTimescale: 600), toleranceBefore: CMTime(value: 1, timescale: 20),
      toleranceAfter: CMTime(value: 1, timescale: 20))
  }

  func close() {
    pause()
    looper.disableLooping()
    player.removeAllItems()
  }
}

/// A player's picture alone, clear until its first frame so what is under it shows.
struct ClipLayer {
  let player: AVPlayer
  let fill: Bool

  fileprivate func fit(_ layer: AVPlayerLayer) {
    if layer.player !== player { layer.player = player }
    let gravity: AVLayerVideoGravity = fill ? .resizeAspectFill : .resizeAspect
    if layer.videoGravity != gravity { layer.videoGravity = gravity }
  }
}

#if os(iOS)
  extension ClipLayer: UIViewRepresentable {
    final class Layered: UIView {
      override static var layerClass: AnyClass { AVPlayerLayer.self }
    }

    func makeUIView(context: Context) -> Layered {
      let view = Layered()
      view.isUserInteractionEnabled = false
      return view
    }

    func updateUIView(_ view: Layered, context: Context) { fit(view.layer as! AVPlayerLayer) }
  }
#else
  extension ClipLayer: NSViewRepresentable {
    final class Layered: NSView {
      override func makeBackingLayer() -> CALayer { AVPlayerLayer() }
      override func hitTest(_ point: NSPoint) -> NSView? { nil }
    }

    func makeNSView(context: Context) -> Layered {
      let view = Layered()
      view.wantsLayer = true
      return view
    }

    func updateNSView(_ view: Layered, context: Context) { fit(view.layer as! AVPlayerLayer) }
  }
#endif

/// Mute and Play, over a bar to seek by along the clip's foot.
struct ClipControls: View {
  let clip: Clip
  let motion: StackMotion

  var body: some View {
    VStack(alignment: .trailing, spacing: 10) {
      GlassEffectContainer(spacing: 8) {
        HStack(spacing: 8) {
          Button(ClipSound.shared.muted ? "Unmute" : "Mute", systemImage: ClipSound.shared.muted ? "speaker.slash.fill" : "speaker.wave.2.fill") {
            ClipSound.shared.muted.toggle()
            clip.player.isMuted = ClipSound.shared.muted
          }
          Button(clip.playing ? "Pause" : "Play", systemImage: clip.playing ? "pause.fill" : "play.fill") { clip.toggle() }
        }
      }
      .buttonStyle(CornerButton())
      SeekBar(clip: clip, motion: motion)
    }
    .padding(12)
  }
}

private struct SeekBar: View {
  let clip: Clip
  let motion: StackMotion

  var body: some View {
    // Hidden while a card moves, it rests, and it slides rather than resizes, as laying out the window ten times a second shows.
    let progress = motion.moving ? 0 : clip.progress
    GeometryReader { box in
      Capsule().fill(.white.opacity(0.3))
        .overlay { Capsule().fill(.white).offset(x: box.size.width * (progress - 1)) }
        .frame(height: 4)
        .clipShape(.capsule)
        .frame(maxHeight: .infinity)
        .contentShape(.rect)
        .highPriorityGesture(DragGesture(minimumDistance: 0).onChanged { clip.seek(to: $0.location.x / box.size.width) })
    }
    .frame(height: 20)
    .shadow(color: .black.opacity(0.4), radius: 2)
    .accessibilityElement()
    .accessibilityLabel("Position")
    .accessibilityValue(progress.formatted(.percent.precision(.fractionLength(0))))
    .accessibilityAdjustableAction { clip.seek(to: clip.progress + ($0 == .increment ? 0.1 : -0.1)) }
  }
}

/// A small glass button over a card's picture.
struct CornerButton: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .labelStyle(.iconOnly)
      .font(.body.weight(.semibold))
      .foregroundStyle(.white)
      .frame(width: 44, height: 44)
      .contentShape(.circle)
      .glassEffect(.regular.interactive().tint(.black.opacity(0.25)), in: .circle)
      .environment(\.colorScheme, .dark)
  }
}
