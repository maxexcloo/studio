import AVFoundation
import StudioKit
import SwiftUI

/// A video, going round while its page shows, with its own slim controls above the item's actions.
struct PlayerPage: View {
  @Environment(Session.self) private var session
  let item: StoreMedia
  let showing: Bool
  /// Whether the controls show, with the rest of the viewer's.
  let controls: Bool
  /// The room the bars take at its foot.
  let foot: Double
  let keys: PageKeys
  let tap: () -> Void

  @State private var player: AVQueuePlayer?
  @State private var looper: AVPlayerLooper?
  @State private var size = CGSize.zero

  var body: some View {
    ZStack {
      if size != .zero { poster }
      if let player {
        PlayerLayer(player: player)
          .accessibilityElement()
          .accessibilityLabel(item.label)
          .accessibilityAction(.default, tap)
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .contentShape(.rect)
    .onTapGesture(perform: tap)
    .overlay(alignment: .bottom) {
      if let player, controls {
        PlayerControls(player: player, length: item.duration)
          .frame(maxWidth: 520)
          .padding(.horizontal, 12)
          .padding(.bottom, foot)
          .environment(\.colorScheme, .dark)
          .transition(.opacity)
      }
    }
    .background(.black)
    .onGeometryChange(for: CGSize.self) { $0.size } action: { size = $0 }
    .task(id: showing) { showing ? play() : stop() }
    .onDisappear(perform: stop)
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
    let length = item.duration
    keys.playing = .init(item: item.id) { [weak queue] in
      guard let queue else { return }
      queue.rate > 0 ? queue.pause() : queue.play()
    } skip: { [weak queue] in
      queue?.skip($0, of: length)
    }
  }

  private func stop() {
    player?.pause()
    looper?.disableLooping()
    looper = nil
    player = nil
  }
}

/// Play, where it is up to, and sound.
private struct PlayerControls: View {
  let player: AVQueuePlayer
  let length: Double

  @State private var time = 0.0
  @State private var playing = true
  @State private var scrubbing = false
  @AppStorage("viewer.muted") private var muted = false

  var body: some View {
    HStack(spacing: 4) {
      Button(playing ? "Pause" : "Play", systemImage: playing ? "pause.fill" : "play.fill") {
        playing.toggle()
        playing ? player.play() : player.pause()
      }
      .keyboardShortcut(.space, modifiers: [])
      .contentTransition(.symbolEffect(.replace))
      Slider(value: Binding { time } set: { seek(to: $0) }, in: 0...max(length, 0.1)) {
        Text("Position")
      } onEditingChanged: { began in
        scrubbing = began
        if began { player.pause() } else if playing { player.play() }
      }
      Text("\(Self.clock(time)) / \(Self.clock(length))")
        .font(.caption)
        .monospacedDigit()
        .padding(.horizontal, 6)
      Button(muted ? "Turn Sound On" : "Mute", systemImage: muted ? "speaker.slash.fill" : "speaker.wave.2.fill") { muted.toggle() }
        .contentTransition(.symbolEffect(.replace))
    }
    .labelStyle(.iconOnly)
    .buttonStyle(ControlButtonStyle())
    .padding(.horizontal, 6)
    .glassEffect(.regular, in: .capsule)
    .onChange(of: muted, initial: true) { player.isMuted = muted }
    .task {
      while !Task.isCancelled {
        if !scrubbing { time = min(max(player.currentTime().seconds, 0), length) }
        playing = scrubbing ? playing : player.rate > 0 || player.timeControlStatus == .waitingToPlayAtSpecifiedRate
        try? await Task.sleep(for: .milliseconds(100))
      }
    }
  }

  private func seek(to seconds: Double) {
    time = seconds
    player.seek(to: CMTime(seconds: seconds, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
  }

  private static func clock(_ seconds: Double) -> String {
    Duration.seconds(seconds.isFinite ? seconds : 0).formatted(.time(pattern: .minuteSecond))
  }
}

private struct ControlButtonStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .frame(width: 44, height: 44)
      .contentShape(.rect)
      .opacity(configuration.isPressed ? 0.5 : 1)
  }
}

#if os(iOS)
  private struct PlayerLayer: UIViewRepresentable {
    let player: AVPlayer

    func makeUIView(context: Context) -> LayerView { LayerView() }
    func updateUIView(_ view: LayerView, context: Context) { (view.layer as? AVPlayerLayer)?.player = player }

    final class LayerView: UIView {
      override static var layerClass: AnyClass { AVPlayerLayer.self }
    }
  }
#else
  private struct PlayerLayer: NSViewRepresentable {
    let player: AVPlayer

    func makeNSView(context: Context) -> NSView {
      let view = NSView()
      view.layer = AVPlayerLayer()
      view.wantsLayer = true
      return view
    }

    func updateNSView(_ view: NSView, context: Context) { (view.layer as? AVPlayerLayer)?.player = player }
  }
#endif
