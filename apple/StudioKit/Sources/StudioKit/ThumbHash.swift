import CoreGraphics
import Foundation

/// The blurred stand-in Studio sends with an item, a port of https://github.com/evanw/thumbhash (MIT).
public enum ThumbHash {
  /// NSCache is safe from any thread.
  nonisolated(unsafe) private static let made: NSCache<NSString, CGImage> = {
    let made = NSCache<NSString, CGImage>()
    made.countLimit = 1000
    return made
  }()

  /// A picture of up to 32 by 32 pixels from an item's `thumbhash`, kept, as a view asks each time it draws.
  public static func image(_ base64: String) -> CGImage? {
    if let kept = made.object(forKey: base64 as NSString) { return kept }
    guard let image = decode(base64) else { return nil }
    made.setObject(image, forKey: base64 as NSString)
    return image
  }

  private static func decode(_ base64: String) -> CGImage? {
    guard let hash = Data(base64Encoded: base64).map(Array.init), hash.count >= 5 else { return nil }
    let head = Int(hash[0]) | Int(hash[1]) << 8 | Int(hash[2]) << 16
    let tail = Int(hash[3]) | Int(hash[4]) << 8
    let hasAlpha = head >> 23 != 0, landscape = tail >> 15 != 0
    guard !hasAlpha || hash.count >= 6 else { return nil }
    let long = hasAlpha ? 5 : 7, short = tail & 7
    guard short > 0 else { return nil }
    let lx = max(3, landscape ? long : short), ly = max(3, landscape ? short : long)
    let ratio = landscape ? Float(long) / Float(short) : Float(short) / Float(long)

    var nibble = (hasAlpha ? 6 : 5) * 2
    func channel(_ nx: Int, _ ny: Int, _ dc: Float, _ scale: Float) -> Channel? {
      var terms: [(x: Int, y: Int, value: Float)] = []
      for y in 0..<ny {
        var x = y > 0 ? 0 : 1
        while x * ny < nx * (ny - y) {
          guard nibble / 2 < hash.count else { return nil }
          let value = hash[nibble / 2] >> (nibble % 2 * 4) & 15
          terms.append((x, y, (Float(value) / 7.5 - 1) * scale * 2))
          nibble += 1
          x += 1
        }
      }
      return Channel(dc: dc, terms: terms)
    }
    guard let l = channel(lx, ly, Float(head & 63) / 63, Float(head >> 18 & 31) / 31),
      let p = channel(3, 3, Float(head >> 6 & 63) / 31.5 - 1, Float(tail >> 3 & 63) / 63 * 1.25),
      let q = channel(3, 3, Float(head >> 12 & 63) / 31.5 - 1, Float(tail >> 9 & 63) / 63 * 1.25),
      let a = hasAlpha ? channel(5, 5, Float(hash[5] & 15) / 15, Float(hash[5] >> 4) / 15) : Channel(dc: 1, terms: [])
    else { return nil }

    let width = Int((ratio > 1 ? 32 : 32 * ratio).rounded()), height = Int((ratio > 1 ? 32 / ratio : 32).rounded())
    func waves(_ length: Int) -> [[Float]] {
      (0..<length).map { at in (0..<7).map { cos(.pi / Float(length) * (Float(at) + 0.5) * Float($0)) } }
    }
    let across = waves(width), down = waves(height)
    var pixels: [UInt8] = []
    pixels.reserveCapacity(width * height * 4)
    for y in 0..<height {
      for x in 0..<width {
        func value(_ channel: Channel) -> Float {
          channel.terms.reduce(channel.dc) { $0 + $1.value * across[x][$1.x] * down[y][$1.y] }
        }
        let light = value(l), p = value(p), q = value(q)
        let blue = light - 2 / 3 * p, red = (3 * light - blue + q) / 2, green = red - q
        for part in [red, green, blue, value(a)] { pixels.append(UInt8(max(0, min(1, part)) * 255)) }
      }
    }
    guard let provider = CGDataProvider(data: Data(pixels) as CFData), let space = CGColorSpace(name: CGColorSpace.sRGB)
    else { return nil }
    return CGImage(
      width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: width * 4, space: space,
      bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.last.rawValue), provider: provider, decode: nil,
      shouldInterpolate: true, intent: .defaultIntent)
  }

  private struct Channel {
    let dc: Float
    let terms: [(x: Int, y: Int, value: Float)]
  }
}
