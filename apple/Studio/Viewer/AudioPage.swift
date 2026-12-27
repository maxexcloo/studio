import AVFoundation
import StudioKit
import SwiftUI

/// A sound as its waveform, which plays and is dragged across to move through it.
struct AudioPage: View {
  @Environment(Session.self) private var session
  let item: StoreMedia
  let showing: Bool
  let tap: () -> Void

  @State private var player: AVPlayer?
  @State private var playing = false
  @State private var time = 0.0
  @State private var dragging = false

  private var length: Double { max(item.duration, 0.1) }

  var body: some View {
    VStack(spacing: 24) {
      GeometryReader { space in
        let played = space.size.width * min(time / length, 1)
        ZStack(alignment: .leading) {
          Waveform(item: item, size: space.size).foregroundStyle(.tertiary)
          Waveform(item: item, size: space.size).foregroundStyle(.tint)
            .mask(alignment: .leading) { Rectangle().frame(width: played) }
        }
        .contentShape(.rect)
        .gesture(
          DragGesture(minimumDistance: 0)
            .onChanged {
              dragging = true
              time = min(max($0.location.x / space.size.width, 0), 1) * length
            }
            .onEnded { _ in
              dragging = false
              player?.seek(to: CMTime(seconds: time, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
            }
        )
      }
      .frame(height: 120)
      .accessibilityElement()
      .accessibilityLabel("Position")
      .accessibilityValue(clock(time) + " of " + clock(length))
      .accessibilityAdjustableAction { direction in
        time = min(max(time + (direction == .increment ? 5 : -5), 0), length)
        player?.seek(to: CMTime(seconds: time, preferredTimescale: 600))
      }
      HStack {
        Text(clock(time))
        Spacer()
        Text(clock(length))
      }
      .font(.footnote.monospacedDigit())
      .foregroundStyle(.secondary)
      Button(playing ? "Pause" : "Play", systemImage: playing ? "pause.fill" : "play.fill") { playing ? pause() : play() }
        .labelStyle(.iconOnly)
        .font(.title)
        .frame(width: 44, height: 44)
        .buttonStyle(.glass)
        .controlSize(.large)
        .contentTransition(.symbolEffect(.replace))
    }
    .padding(.horizontal, 24)
    .frame(maxWidth: 640)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .contentShape(.rect)
    .onTapGesture(perform: tap)
    .onChange(of: showing) { if !showing { pause() } }
    .onDisappear(perform: pause)
    .task(id: playing) {
      while playing, !Task.isCancelled {
        if let now = player?.currentTime().seconds, now.isFinite, !dragging { time = now }
        if time >= length - 0.05 {
          pause()
          time = 0
          await player?.seek(to: .zero)
        }
        try? await Task.sleep(for: .milliseconds(33))
      }
    }
  }

  private func play() {
    if player == nil { player = session.player(for: item).map(AVPlayer.init(playerItem:)) }
    #if os(iOS)
      try? AVAudioSession.sharedInstance().setCategory(.playback)
    #endif
    player?.play()
    playing = true
  }

  private func pause() {
    player?.pause()
    playing = false
  }

  private func clock(_ seconds: Double) -> String { Duration.seconds(seconds).formatted(.time(pattern: .minuteSecond)) }
}

/// A sound's waveform in the colour around it.
struct Waveform: View {
  @Environment(Session.self) private var session
  @Environment(\.displayScale) private var scale
  let item: StoreMedia
  let size: CGSize

  @State private var image: CGImage?

  var body: some View {
    let request = ImageRequest(
      media: item.id, .thumb, pixels: CGSize(width: size.width * scale, height: size.height * scale), fill: false)
    Group {
      if let image = image ?? session.account.images.cached(request) {
        Image(decorative: image, scale: scale).resizable().renderingMode(.template)
      } else {
        Color.clear
      }
    }
    .frame(width: size.width, height: size.height)
    .task(id: request) { image = try? await session.account.images.image(request) }
  }
}

extension Session {
  /// A video or sound as the system's player takes it, signed in by the account's cookie.
  func player(for item: StoreMedia) -> AVPlayerItem? {
    let request = account.client.urlRequest(API.getMediaFile(id: String(item.id), size: item.kind == "video" ? "display" : nil))
    guard let url = request.url else { return nil }
    return AVPlayerItem(
      asset: AVURLAsset(url: url, options: account.client.cookie.map { [AVURLAssetHTTPCookiesKey: [$0]] }))
  }
}
