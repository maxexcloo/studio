import Foundation

/// A folder of files that drops those used longest ago once they pass a size.
actor FileStore {
  private nonisolated let directory: URL
  private let limit: Int
  private var size: Int?
  private var closed = false

  init(directory: URL, limit: Int) {
    self.directory = directory
    self.limit = limit
  }

  nonisolated func read(_ name: String) -> Data? {
    let file = directory.appending(path: name)
    guard let data = try? Data(contentsOf: file) else { return nil }
    try? FileManager.default.setAttributes([.modificationDate: Date.now], ofItemAtPath: file.path)
    return data
  }

  func write(_ data: Data, to name: String) {
    guard !closed else { return }
    let file = directory.appending(path: name)
    let manager = FileManager.default
    if size == nil {
      try? manager.createDirectory(at: directory, withIntermediateDirectories: true)
      size = files().reduce(0) { $0 + $1.size }
    }
    let replaced = (try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
    // A cache that can't be written, as on a full disk, only means reading from Studio again.
    guard (try? data.write(to: file, options: .atomic)) != nil else { return }
    size = (size ?? 0) + data.count - replaced
    if size! > limit { trim() }
  }

  func remove(_ name: String) {
    try? FileManager.default.removeItem(at: directory.appending(path: name))
    size = nil
  }

  /// Every file, the most recently used first.
  func all() -> [Data] {
    files().sorted { $0.used > $1.used }.compactMap { try? Data(contentsOf: $0.url) }
  }

  /// Deletes everything and keeps nothing written after.
  func close() {
    closed = true
    try? FileManager.default.removeItem(at: directory)
  }

  private func trim() {
    var total = 0
    for file in files().sorted(by: { $0.used > $1.used }) {
      total += file.size
      if total > limit * 4 / 5 {
        total -= file.size
        try? FileManager.default.removeItem(at: file.url)
      }
    }
    size = total
  }

  private func files() -> [(url: URL, size: Int, used: Date)] {
    let keys: Set<URLResourceKey> = [.contentModificationDateKey, .fileSizeKey]
    let urls = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: Array(keys))) ?? []
    return urls.compactMap { url in
      guard let values = try? url.resourceValues(forKeys: keys) else { return nil }
      return (url, values.fileSize ?? 0, values.contentModificationDate ?? .distantPast)
    }
  }
}
