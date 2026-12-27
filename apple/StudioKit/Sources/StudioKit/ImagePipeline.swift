import CoreGraphics
import Foundation
import ImageIO
import Synchronization

/// A picture at the size it shows at.
public struct ImageRequest: Hashable, Sendable {
  public enum Variant: Sendable {
    case thumb
    /// The copy Studio sizes for a screen.
    case display
    case file
    /// A video's first frame.
    case poster
  }

  let address: String
  let pixels: CGSize
  let fill: Bool

  /// `pixels` is the space it shows in, which it covers, or fits inside unless `fill`.
  public init(_ source: StudioRequest<Data>, pixels: CGSize, fill: Bool = true) {
    self.init(address: source.address, pixels: pixels, fill: fill)
  }

  /// A picture by its address, on Studio or elsewhere.
  public init(address: String, pixels: CGSize, fill: Bool = true) {
    self.address = address
    // Close sizes share a copy, so resizing a window doesn't decode everything at every step.
    func step(_ length: CGFloat) -> CGFloat { max(1, (length / 64).rounded(.up)) * 64 }
    self.pixels = CGSize(width: step(pixels.width), height: step(pixels.height))
    self.fill = fill
  }

  public init(media id: Int, _ variant: Variant, pixels: CGSize, fill: Bool = true) {
    let id = String(id)
    let source =
      switch variant {
      case .thumb: API.getMediaThumb(id: id)
      case .display: API.getMediaFile(id: id, size: "display")
      case .file: API.getMediaFile(id: id)
      case .poster: API.getMediaFrame(id: id, at: "0")
      }
    self.init(source, pixels: pixels, fill: fill)
  }
}

/// Loads pictures sized for the screen, off the main actor, keeping them in memory and on disk.
public final class ImagePipeline: Sendable {
  private let client: StudioClient
  private let files: FileStore
  private let memory: MemoryCache
  private let downloads = InFlight<String, Data>()
  private let images = InFlight<ImageRequest, CGImage>()
  private let decoding = Gate(max(2, ProcessInfo.processInfo.activeProcessorCount / 2))

  #if os(macOS)
    private static let colours = Mutex(CGDisplayCopyColorSpace(CGMainDisplayID()))

    /// The colours of the screen pictures show on, the main one's until a grid says otherwise. The Mac converts any picture that isn't in them on the main
    /// thread as it first shows, so they are drawn in them as they are decoded.
    public static var screen: CGColorSpace {
      get { colours.withLock { $0 } }
      set { colours.withLock { $0 = newValue } }
    }
  #endif

  init(client: StudioClient, directory: URL, memoryLimit: Int = 192 << 20, diskLimit: Int = 512 << 20) {
    self.client = client
    files = FileStore(directory: directory.appending(path: "images", directoryHint: .isDirectory), limit: diskLimit)
    memory = MemoryCache(limit: memoryLimit)
  }

  /// A picture already in memory, at once.
  public func cached(_ request: ImageRequest) -> CGImage? { memory[request] }

  /// The copy last decoded at any size, to stand in until the right one is ready.
  public func standIn(_ request: ImageRequest) -> CGImage? { memory.latest(request.address) }

  /// A picture, asked for once however many wait for it. It stops loading when every one of them is cancelled.
  public func image(_ request: ImageRequest) async throws -> CGImage {
    if let image = memory[request] { return image }
    return try await images.value(for: request) { [client, files, memory, downloads, decoding] in
      let name = fileName(request.address)
      let data: Data
      if let kept = files.read(name) {
        data = kept
      } else {
        data = try await downloads.value(for: request.address) {
          let data = try await client.send(StudioRequest<Data>("GET", address: request.address))
          await files.write(data, to: name)
          return data
        }
      }
      let image = try await decoding.run { downsample(data, to: request.pixels, fill: request.fill) }
      guard let image else {
        await files.remove(name)
        throw StudioError.unreadable("\(request.address) isn't a picture")
      }
      memory[request] = image
      return image
    }
  }

  /// Loads pictures about to show, four at a time. Cancel its task once they no longer are.
  public func prefetch(_ requests: [ImageRequest]) async {
    await withTaskGroup(of: Void.self) { group in
      for (index, request) in requests.filter({ memory[$0] == nil }).enumerated() {
        if index >= 4 { await group.next() }
        guard group.addTaskUnlessCancelled(priority: .utility, operation: { _ = try? await self.image(request) }) else { return }
      }
    }
  }

  func close() async {
    memory.removeAll()
    await files.close()
  }
}

/// Decodes a picture no larger than it shows, and never larger than it is.
func downsample(_ data: Data, to pixels: CGSize, fill: Bool) -> CGImage? {
  guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
    let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
    var width = properties[kCGImagePropertyPixelWidth] as? CGFloat,
    var height = properties[kCGImagePropertyPixelHeight] as? CGFloat, width > 0, height > 0
  else { return nil }
  // Orientations from 5 lie on their side.
  if let orientation = properties[kCGImagePropertyOrientation] as? Int, orientation >= 5 { swap(&width, &height) }
  let scales = (pixels.width / width, pixels.height / height)
  let scale = min(1, fill ? max(scales.0, scales.1) : min(scales.0, scales.1))
  let options: [CFString: Any] = [
    kCGImageSourceCreateThumbnailFromImageAlways: true,
    kCGImageSourceCreateThumbnailWithTransform: true,
    kCGImageSourceShouldCacheImmediately: true,
    kCGImageSourceThumbnailMaxPixelSize: (max(width, height) * scale).rounded(.up),
  ]
  let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
  #if os(macOS)
    if let image { return drawn(image, in: ImagePipeline.screen) ?? image }
  #endif
  return image
}

#if os(macOS)
  private func drawn(_ image: CGImage, in colours: CGColorSpace) -> CGImage? {
    let solid = [.none, .noneSkipFirst, .noneSkipLast].contains(image.alphaInfo)
    let layout = (solid ? CGImageAlphaInfo.noneSkipFirst : .premultipliedFirst).rawValue | CGBitmapInfo.byteOrder32Little.rawValue
    let context = CGContext(
      data: nil, width: image.width, height: image.height, bitsPerComponent: 8, bytesPerRow: 0, space: colours, bitmapInfo: layout)
    context?.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
    return context?.makeImage()
  }
#endif

/// Decoded pictures. NSCache is safe from any thread and gives memory back when the system runs short.
private final class MemoryCache: @unchecked Sendable {
  private final class Key: NSObject {
    let request: ImageRequest
    init(_ request: ImageRequest) { self.request = request }
    override var hash: Int { request.hashValue }
    override func isEqual(_ other: Any?) -> Bool { (other as? Key)?.request == request }
  }

  private let cache = NSCache<Key, CGImage>()
  /// Which size of each picture was decoded last. The picture itself counts once, above.
  private let sizes = NSCache<NSString, Key>()

  init(limit: Int) { cache.totalCostLimit = limit }

  subscript(request: ImageRequest) -> CGImage? {
    get { cache.object(forKey: Key(request)) }
    set {
      guard let newValue else { return }
      let key = Key(request)
      cache.setObject(newValue, forKey: key, cost: newValue.bytesPerRow * newValue.height)
      sizes.setObject(key, forKey: request.address as NSString)
    }
  }

  func latest(_ address: String) -> CGImage? { sizes.object(forKey: address as NSString).flatMap(cache.object) }

  func removeAll() {
    cache.removeAllObjects()
    sizes.removeAllObjects()
  }
}

/// Lets a few decodes run at once, leaving threads for everything else and room in memory for large originals.
private actor Gate {
  private var free: Int
  private var waiting: [CheckedContinuation<Void, Never>] = []

  init(_ count: Int) { free = count }

  nonisolated func run<Value: Sendable>(_ work: @Sendable () -> Value) async throws -> Value {
    await enter()
    defer { Task { await leave() } }
    try Task.checkCancellation()
    return work()
  }

  private func enter() async {
    if free > 0 { free -= 1 } else { await withCheckedContinuation { waiting.append($0) } }
  }

  private func leave() {
    if waiting.isEmpty { free += 1 } else { waiting.removeFirst().resume() }
  }
}

/// Work shared by everyone waiting for the same thing, cancelled once none of them are.
private actor InFlight<Key: Hashable & Sendable, Value: Sendable> {
  private struct Work {
    let id = UUID()
    let task: Task<Value, any Error>
    var waiting = 1
  }

  private var work: [Key: Work] = [:]

  func value(for key: Key, _ make: @escaping @Sendable () async throws -> Value) async throws -> Value {
    try Task.checkCancellation()
    let current: Work
    if let joined = work[key] {
      work[key]!.waiting += 1
      current = joined
    } else {
      current = Work(task: Task.detached(priority: Task.currentPriority, operation: make))
      work[key] = current
    }
    defer { if work[key]?.id == current.id { work[key] = nil } }
    let value = try await withTaskCancellationHandler {
      try await current.task.value
    } onCancel: {
      Task { await self.leave(key, current.id) }
    }
    try Task.checkCancellation()
    return value
  }

  private func leave(_ key: Key, _ id: UUID) {
    guard work[key]?.id == id else { return }
    work[key]!.waiting -= 1
    if work[key]!.waiting == 0 { work.removeValue(forKey: key)?.task.cancel() }
  }
}
