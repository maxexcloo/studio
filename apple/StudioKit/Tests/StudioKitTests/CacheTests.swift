import CoreGraphics
import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers

@testable import StudioKit

struct CacheTests {
  static func folder() -> URL { URL.temporaryDirectory.appending(path: UUID().uuidString, directoryHint: .isDirectory) }

  static func item(_ id: Int) throws -> StoreMedia {
    try Wire.decode(
      StoreMedia.self,
      from: Data(
        #"{"id":\#(id),"caption":"","createdAt":\#(id),"duration":0,"height":1,"width":1,"kind":"image","loraNames":null,"mime":"image/png","model":"m","modelName":"M","notes":"","origin":"","prompt":"p","review":"","settings":{},"title":"","verdict":"","viewed":true}"#
          .utf8))
  }

  static func picture(_ width: Int, _ height: Int) -> Data {
    let context = CGContext(
      data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
      bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
    let data = NSMutableData()
    let destination = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil)!
    CGImageDestinationAddImage(destination, context.makeImage()!, nil)
    CGImageDestinationFinalize(destination)
    return data as Data
  }

  @Test func keepsServersAndAccountsApart() {
    let one = StudioServer("one.example")!, two = StudioServer("two.example")!
    let folders = Set(
      [(one, 1), (one, 2), (two, 1)].map { StudioSession(server: $0, account: $1, token: "t").directory })
    #expect(folders.count == 3)
    #expect(!"\(StudioSession(server: one, account: 1, token: "secret"))".contains("secret"))
  }

  @Test func forgetsWhatStudioDeletedAndEverythingOnceClosed() async throws {
    let cache = DeviceCache(directory: Self.folder())
    await cache.save([try Self.item(1), try Self.item(2)])
    await cache.apply(.mediaDeleted(StoreRemovedID(1)))
    #expect(await cache.items().map(\.id) == [2])
    await cache.close()
    await cache.save([try Self.item(3)])
    #expect(await cache.items().isEmpty)
  }

  @Test func dropsTheLeastRecentlyUsedFiles() async throws {
    let store = FileStore(directory: Self.folder(), limit: 100)
    for name in ["a", "b", "c"] {
      await store.write(Data(count: 30), to: name)
      try await Task.sleep(for: .milliseconds(10))
    }
    _ = store.read("a")
    try await Task.sleep(for: .milliseconds(10))
    await store.write(Data(count: 30), to: "d")
    #expect(store.read("a") != nil && store.read("d") != nil)
    #expect(store.read("b") == nil)
    await store.close()
  }

  @Test func sharesOneDownloadAndStopsItWithTheLastReader() async throws {
    let picture = Self.picture(800, 400)
    let stub = Stub { request, _ in request.url!.path().contains("/1/") ? .data(picture) : .silence }
    let images = ImagePipeline(client: stub.client, directory: Self.folder())
    let request = ImageRequest(media: 1, .thumb, pixels: CGSize(width: 128, height: 128))
    async let one = images.image(request)
    async let two = images.image(request)
    let both = try await (one, two)
    // It covers the space: 128 high, so 256 wide.
    #expect(both.0.width == 256 && both.0.height == 128 && both.1.width == 256)
    #expect(stub.count == 1)
    #expect(images.cached(request) != nil)

    let slow = ImageRequest(media: 2, .thumb, pixels: CGSize(width: 128, height: 128))
    let first = Task { try await images.image(slow) }
    let prefetch = Task { await images.prefetch([slow]) }
    #expect(await eventually { stub.count == 2 })
    try await Task.sleep(for: .milliseconds(100))
    let stopped = stub.stopped.withLock(\.self)
    prefetch.cancel()
    try await Task.sleep(for: .milliseconds(100))
    #expect(stub.stopped.withLock(\.self) == stopped)
    first.cancel()
    #expect(await eventually { stub.stopped.withLock(\.self) == stopped + 1 })
    await images.close()
  }

  // Corners and centre as https://github.com/evanw/thumbhash decodes them, without and with transparency.
  @Test(arguments: [
    ("1QcSHQRnh493V4dIh4eXh1h4kJUI", 23, [[64, 77, 113, 255], [84, 109, 139, 255], [140, 109, 88, 255], [0, 12, 42, 255], [0, 4, 39, 255]]),
    ("4qiFIxBJcKKoZ4dwogrXWnh4cIiIqHg=", 19, [[74, 145, 127, 97], [172, 135, 117, 26], [133, 148, 121, 157], [18, 255, 125, 244], [205, 234, 97, 208]]),
  ])
  func decodesThumbHashes(hash: String, width: Int, colours: [[Int]]) throws {
    let image = try #require(ThumbHash.image(hash))
    #expect(image.width == width && image.height == 32)
    let pixels = try #require(image.dataProvider?.data as Data?)
    for (place, colour) in zip([(0, 0), (width - 1, 0), (width / 2, 16), (0, 31), (width - 1, 31)], colours) {
      let start = (place.1 * width + place.0) * 4
      for (found, expected) in zip(pixels[start..<start + 4], colour) { #expect(abs(Int(found) - expected) <= 1) }
    }
  }

  @Test func ignoresABrokenThumbHash() { #expect(ThumbHash.image("AAAA") == nil) }
}
