import AVFoundation
import StudioKit
import SwiftUI

/// A sound as its waveform, which plays and is dragged across to move through it.
struct AudioPage: View {
  @Environment(Session.self) private var session
  let item: StoreMedia
  let showing: Bool
  /// The room the bars take, which its words keep clear of.
  var top = 0.0
  var foot = 0.0
  var keys: PageKeys?
  let tap: () -> Void

  @State private var player: AVPlayer?
  @State private var playing = false
  @State private var head = Playhead()
  @State private var wave: MediaWaveform?

  /// What it says or sings, how, and in whose voice.
  private var words: [ItemFacts.Fact] {
    let music = session.catalogue.model(item.model)?.caps.audioKind == "music"
    return [
      (music ? "Lyrics" : "Text", item.prompt), (music ? "Style" : "Instructions", item.settings.instructions ?? ""),
      ("Voice", item.settings.voice ?? ""),
    ].filter { !$0.1.isEmpty }
  }

  private var length: Double { max(item.duration, 0.1) }

  var body: some View {
    VStack(spacing: 24) {
      if wave?.cover == true {
        MediaImage(id: item.id, hash: item.thumbhash, size: CGSize(width: 176, height: 176)).clipShape(.rect(cornerRadius: 16))
          .accessibilityLabel("Artwork")
      }
      if !words.isEmpty {
        ScrollView {
          VStack(spacing: 16) {
            ForEach(words, id: \.name) { part in
              VStack(spacing: 4) {
                Text(part.name).font(.caption.weight(.medium)).foregroundStyle(.secondary).accessibilityAddTraits(.isHeader)
                Text(part.value).textSelection(.enabled)
              }
            }
          }
          .multilineTextAlignment(.center)
          .frame(maxWidth: .infinity)
        }
        .scrollBounceBehavior(.basedOnSize)
      }
      Scrubber(head: head, length: length, peaks: wave?.peaks ?? []) { move(to: $0) }
      Button(playing ? "Pause" : "Play", systemImage: playing ? "pause.fill" : "play.fill") { playing ? pause() : play() }
        .keyboardShortcut(showing ? KeyboardShortcut(.space, modifiers: []) : nil)
        .labelStyle(.iconOnly)
        .font(.title)
        .frame(width: 44, height: 44)
        .buttonStyle(.glass)
        .controlSize(.large)
        .contentTransition(.symbolEffect(.replace))
    }
    .padding(.horizontal, 24)
    .padding(.top, top)
    .padding(.bottom, foot)
    .frame(maxWidth: 640)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
    .contentShape(.rect)
    .onTapGesture(perform: tap)
    .onChange(of: showing, initial: true) {
      guard showing else { return pause() }
      keys?.playing = .init(item: item.id) { playing ? pause() : play() } skip: { move(to: head.time + $0) }
    }
    .onDisappear(perform: pause)
    .task(id: item.id) { wave = try? await session.send(API.getMediaWaveform(id: String(item.id))) }
    .task(id: playing) {
      while playing, !Task.isCancelled {
        if let now = player?.currentTime().seconds, now.isFinite, !head.dragging { head.time = now }
        if head.time >= length - 0.05 {
          pause()
          head.time = 0
          await player?.seek(to: .zero)
        }
        try? await Task.sleep(for: .milliseconds(33))
      }
    }
  }

  private func move(to seconds: Double) {
    head.time = min(max(seconds, 0), length)
    player?.seek(to: CMTime(seconds: head.time, preferredTimescale: 600), toleranceBefore: .zero, toleranceAfter: .zero)
  }

  private func play() {
    if player == nil { player = session.player(for: item).map(AVPlayer.init(playerItem:)) }
    #if os(iOS)
      try? AVAudioSession.sharedInstance().setCategory(.playback)
    #endif
    if head.time > 0 { player?.seek(to: CMTime(seconds: head.time, preferredTimescale: 600)) }
    player?.play()
    playing = true
  }

  private func pause() {
    player?.pause()
    playing = false
  }

}

/// Where a sound is up to, watched only by what shows it, as it moves many times a second.
@Observable
private final class Playhead {
  var time = 0.0
  var dragging = false
}

/// The waveform, dragged across to move through the sound, and its times.
private struct Scrubber: View {
  let head: Playhead
  let length: Double
  let peaks: [Int]
  let move: (Double) -> Void

  var body: some View {
    GeometryReader { space in
      ZStack(alignment: .leading) {
        Bars(peaks: peaks).fill(.tertiary)
        Bars(peaks: peaks).fill(.tint)
          .mask(alignment: .leading) { Rectangle().frame(width: space.size.width * min(head.time / length, 1)) }
      }
      .contentShape(.rect)
      .gesture(
        DragGesture(minimumDistance: 0)
          .onChanged {
            head.dragging = true
            head.time = min(max($0.location.x / space.size.width, 0), 1) * length
          }
          .onEnded { _ in
            head.dragging = false
            move(head.time)
          }
      )
    }
    .frame(minHeight: 40, maxHeight: 120)
    .accessibilityElement()
    .accessibilityLabel("Position")
    .accessibilityValue(clock(head.time) + " of " + clock(length))
    .accessibilityAdjustableAction { move(head.time + ($0 == .increment ? 5 : -5)) }
    HStack {
      Text(clock(head.time))
      Spacer()
      Text(clock(length))
    }
    .font(.footnote.monospacedDigit())
    .foregroundStyle(.secondary)
  }

  private func clock(_ seconds: Double) -> String { Duration.seconds(seconds).formatted(.time(pattern: .minuteSecond)) }
}

/// A sound's loudness as bars, each the loudest of the peaks it covers.
private nonisolated struct Bars: Shape {
  let peaks: [Int]

  func path(in space: CGRect) -> Path {
    guard !peaks.isEmpty else { return Path() }
    let (bar, step) = (3.0, 5.0)
    let count = max(1, Int((space.width + step - bar) / step))
    return Path { path in
      for at in 0..<count {
        let from = at * peaks.count / count
        let loudest = peaks[from..<max((at + 1) * peaks.count / count, from + 1)].max() ?? 0
        let height = max(space.height * Double(loudest) / 100, bar)
        path.addRoundedRect(
          in: CGRect(x: Double(at) * step, y: space.midY - height / 2, width: bar, height: height), cornerSize: CGSize(width: bar / 2, height: bar / 2))
      }
    }
  }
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
