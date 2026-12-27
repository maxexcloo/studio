import Foundation
import StudioKit

/// What a model's card allows: the sizes, lengths and references it takes.
nonisolated enum ModelProfile {
  struct Tier: Hashable {
    let name: String
    let pixels: Double
  }

  static let imageAspects = ["1:1", "4:5", "3:4", "4:3", "2:3", "3:2", "9:16", "16:9"]
  static let videoAspects = ["16:9", "9:16", "3:2", "2:3", "4:3", "3:4", "1:1"]

  static func aspects(video: Bool, listed: [String]) -> [String] {
    (video ? videoAspects : imageAspects).filter { listed.isEmpty || listed.contains($0) }
  }

  /// Width over height of a shape such as 3:2.
  static func ratio(_ aspect: String) -> Double {
    let sides = aspect.split(separator: ":").compactMap { Double($0) }
    return sides.count == 2 && sides[1] > 0 ? sides[0] / sides[1] : 1
  }

  static func sides(_ size: String) -> (w: Int, h: Int)? {
    let sides = size.split(separator: "x").compactMap { Int($0) }
    return sides.count == 2 && sides[0] > 0 && sides[1] > 0 ? (sides[0], sides[1]) : nil
  }

  /// The listed shape nearest a width and height.
  static func aspect(_ w: Int, _ h: Int, among listed: [String] = imageAspects) -> String {
    let ratio = Double(w) / Double(h)
    return listed.min { abs(log(self.ratio($0) / ratio)) < abs(log(self.ratio($1) / ratio)) } ?? "1:1"
  }

  /// The pixels a model makes unasked: its own size's, else the usual tier's.
  static func usualPixels(_ caps: QueueCapabilities) -> Double {
    if let own = caps.defaultSize.flatMap(sides) { return Double(own.w * own.h) }
    return caps.kind == "video" ? 0.92e6 : 1.05e6
  }

  /// The resolutions a model offers within its card's limits: an image model's from its own size up,
  /// as smaller ones render poorly, and a video model's up to its own.
  static func tiers(_ caps: QueueCapabilities) -> [Tier] {
    let video = caps.kind == "video"
    let all =
      video
      ? [Tier(name: "480p", pixels: 0.41e6), Tier(name: "720p", pixels: 0.92e6), Tier(name: "1080p", pixels: 2.07e6)]
      : [0.5e6, 1.05e6, 2.1e6, 4.2e6].map { pixels in
        Tier(name: "\(((pixels.squareRoot() / 1024 * 2).rounded() / 2).formatted())K", pixels: pixels)
      }
    let fit = all.filter { tier in caps.maxPixels.map { $0 == 0 || tier.pixels <= Double($0) * 1.02 } ?? true }
    guard let own = caps.defaultSize.flatMap(sides) else { return fit }
    let pixels = Double(own.w * own.h)
    if !video { return fit.filter { $0.pixels >= pixels * 0.95 } }
    return fit.filter { $0.pixels < pixels * 0.95 } + [Tier(name: "\(min(own.w, own.h))p", pixels: pixels)]
  }

  private static func multiple(_ caps: QueueCapabilities) -> Double { (caps.sizeMultiple ?? 0) > 1 ? Double(caps.sizeMultiple!) : 16 }

  /// A size someone typed, each side on the model's multiple and within its maximum.
  static func customSize(_ w: Int, _ h: Int, _ caps: QueueCapabilities) -> String {
    let multiple = multiple(caps)
    // Far past any model's own, so a mistyped side can't overflow.
    var sides = [w, h].map { max(multiple, (Double(min($0, 100_000)) / multiple).rounded() * multiple) }
    if let most = caps.maxPixels, most > 0, sides[0] * sides[1] > Double(most) {
      let scale = (Double(most) / (sides[0] * sides[1])).squareRoot()
      sides = sides.map { max(multiple, ($0 * scale / multiple).rounded(.down) * multiple) }
    }
    return "\(Int(sides[0]))x\(Int(sides[1]))"
  }

  /// A size of a shape at about so many pixels, each side on the model's multiple and within its maximum.
  static func size(_ aspect: String, pixels: Double, _ caps: QueueCapabilities) -> String {
    let ratio = ratio(aspect)
    let multiple = multiple(caps)
    let most = caps.maxPixels.flatMap { $0 > 0 ? Double($0) : nil } ?? .infinity
    let area = min(pixels, most)
    func at(_ rule: FloatingPointRoundingRule) -> (Double, Double) {
      func side(_ length: Double) -> Double { max(multiple, (length / multiple).rounded(rule) * multiple) }
      return (side((area * ratio).squareRoot()), side((area / ratio).squareRoot()))
    }
    var made = at(.toNearestOrAwayFromZero)
    if made.0 * made.1 > most { made = at(.down) }
    return "\(Int(made.0))x\(Int(made.1))"
  }

  /// A shape at a tier, where the model's own size stands for its own shape at its usual one.
  static func size(_ aspect: String, tier: Tier?, _ caps: QueueCapabilities) -> String {
    let usual = usualPixels(caps)
    if let own = caps.defaultSize.flatMap(sides), Self.aspect(own.w, own.h) == aspect,
      tier.map({ abs($0.pixels - usual) <= usual * 0.06 || $0 == usualTier(caps) }) ?? true
    {
      return "\(own.w)x\(own.h)"
    }
    return size(aspect, pixels: tier?.pixels ?? usual, caps)
  }

  static func usualTier(_ caps: QueueCapabilities) -> Tier? {
    let tiers = tiers(caps)
    return tiers.first { $0.pixels >= usualPixels(caps) * 0.95 } ?? tiers.last
  }

  /// The video lengths a card allows in whole seconds, its own, and the longest made in one go: a
  /// longer one is made in parts, each continuing the last.
  static func lengths(_ caps: QueueCapabilities) -> (choices: [Int], usual: Int, whole: Int) {
    guard let length = caps.length, length.fps > 0 else { return ([], 0, 0) }
    let least = Int((Double(length.minFrames - 1) / length.fps).rounded(.up))
    let whole = Int(Double(length.maxFrames - 1) / length.fps)
    var choices = least <= whole ? Array(max(least, 1)...max(whole, 1)) : []
    if let long = length.maxLongFrames, long > length.maxFrames {
      let most = Int(Double(long - 1) / length.fps)
      let more = [15, 20, 30, 45, 60, 90, 120].filter { $0 > whole && $0 <= most }
      choices += more.isEmpty && most > whole ? [most] : more
    }
    let usual = (Double(length.minFrames) + Double(length.maxFrames - length.minFrames) / 3) / length.fps
    return (choices, Int(usual.rounded()), whole)
  }

  static let audioLengths = [5, 10, 15, 30, 60, 90, 120, 180, 240, 300]

  static func resolutionName(_ name: String) -> String { name.hasSuffix("k") ? name.dropLast() + "K" : name }

  /// dpmpp_2m_sde reads DPM++ 2M SDE, as samplers are known.
  static func samplerName(_ id: String) -> String {
    id.split(separator: "_").map { word in
      if word == "dpmpp" { return "DPM++" }
      if word.contains(where: \.isNumber) || ["sde", "lcm", "ddim", "ddpm"].contains(word) { return word.uppercased() }
      return word.prefix(1).uppercased() + word.dropFirst()
    }.joined(separator: " ")
  }
}

/// A place for a reference a model takes.
nonisolated enum ReferenceRole: String, Codable, Hashable {
  case start, end, reference, video, audio, song

  /// The kind of item that fills it. A sound is a video's soundtrack.
  var kind: String {
    switch self {
    case .start, .end, .reference: "image"
    case .video, .audio: "video"
    case .song: "audio"
    }
  }

  /// Every kind that can: a video gives a picture's place its last frame, and a song its soundtrack.
  var takes: [String] {
    switch self {
    case .start, .end, .reference: ["image", "video"]
    case .video, .audio: ["video"]
    case .song: ["audio", "video"]
    }
  }
}

nonisolated struct ReferenceSlot: Hashable, Identifiable {
  let role: ReferenceRole
  let index: Int
  let title: String

  var id: Self { self }
}

nonisolated extension QueueCapabilities {
  /// A video model that takes frames and reference media, but not together, offers one or the other.
  var choosesReferences: Bool {
    kind == "video" && keyframesWithRefs != true && startFrame == true
      && ((videoReferences ?? 0) + (videoClips ?? 0) + (videoSounds ?? 0)) > 0
  }

  /// The references a model takes, in order. `media` fills a video's reference media rather than its frames.
  func slots(media: Bool) -> [ReferenceSlot] {
    func numbered(_ role: ReferenceRole, _ count: Int?, _ title: String) -> [ReferenceSlot] {
      (0..<max(count ?? 0, 0)).map { ReferenceSlot(role: role, index: $0, title: (count ?? 0) > 1 ? "\(title) \($0 + 1)" : title) }
    }
    guard kind == "video" else {
      return (0..<max(references ?? 0, 0)).map {
        ReferenceSlot(role: .reference, index: $0, title: $0 == 0 && edit == true ? "Image to Edit" : "Reference \($0 + 1)")
      }
    }
    let hasFrames = startFrame == true || endFrame == true
    let both = keyframesWithRefs == true
    let onlyMedia = !hasFrames || (choosesReferences && media)
    var slots: [ReferenceSlot] = []
    if both || !onlyMedia {
      if startFrame == true { slots.append(ReferenceSlot(role: .start, index: 0, title: "Start Frame")) }
      if endFrame == true { slots.append(ReferenceSlot(role: .end, index: 0, title: "End Frame")) }
    }
    if both || onlyMedia {
      slots += numbered(.reference, videoReferences, "Reference") + numbered(.video, videoClips, "Clip")
        + numbered(.audio, videoSounds, "Sound")
    }
    if song == true { slots.append(ReferenceSlot(role: .song, index: 0, title: "Song")) }
    return slots
  }
}
