import CoreTransferable
import Photos
import StudioKit
import SwiftUI
import UniformTypeIdentifiers

/// An item's file, fetched only once something takes it: a share, a drop or a download.
nonisolated struct MediaFile: Transferable, Sendable {
  let id: Int
  let name: String
  let type: UTType
  let client: StudioClient
  /// Without the prompt and settings written into it, for what leaves Studio.
  var clean = true

  init(item: StoreMedia, client: StudioClient, clean: Bool = true) {
    id = item.shown.id
    type = UTType(mimeType: item.mime) ?? .data
    let label = item.label.replacing(/[\/:\\]/, with: "-").prefix(80)
    name = "\(label).\(type.preferredFilenameExtension ?? "bin")"
    self.client = client
    self.clean = clean
  }

  /// A video as a GIF, which Studio makes as it is asked for.
  init(gif item: StoreMedia, client: StudioClient) {
    self.init(item: item, client: client)
    self = Self(id: id, name: name.replacing(/\.\w+$/, with: "") + ".gif", type: .gif, client: client)
  }

  private init(id: Int, name: String, type: UTType, client: StudioClient) {
    (self.id, self.name, self.type, self.client) = (id, name, type, client)
  }

  static var transferRepresentation: some TransferRepresentation {
    FileRepresentation(exportedContentType: .item) { SentTransferredFile(try await $0.fetch()) }
      .suggestedFileName { $0.name }
  }

  /// The file in a folder of its own, under its name.
  func fetch() async throws -> URL {
    let file = try await client.download(
      type == .gif ? API.getMediaGif(id: String(id)) : API.getMediaFile(id: String(id), size: clean ? "clean" : nil))
    let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let named = folder.appending(path: name)
    try FileManager.default.moveItem(at: file, to: named)
    return named
  }
}

/// Saves items to Photos on iPhone and iPad, and to a folder on the Mac.
extension Session {
  #if os(iOS)
    static let saveTitle = "Save to Photos"
  #else
    static let saveTitle = "Download"
  #endif

  /// Photos takes no sound.
  func canSave(_ item: StoreMedia) -> Bool {
    #if os(iOS)
      item.kind != "audio"
    #else
      true
    #endif
  }

  func save(_ items: [StoreMedia]) {
    save(files: items.filter(canSave).map { MediaFile(item: $0, client: account.client, clean: false) })
  }

  func saveGif(of item: StoreMedia) {
    mention("Making GIF…")
    save(files: [MediaFile(gif: item, client: account.client)])
  }

  /// Downloads archives of several items, to share from iPhone and iPad and to a place chosen first on the Mac.
  func download(archives: [StudioRequest<Data>]) async {
    let names = archives.indices.map { $0 == 0 ? "Studio Export.zip" : "Studio Export \($0 + 1).zip" }
    #if os(macOS)
      guard let to = destination(for: names) else { return }
    #endif
    mention("Making ZIP…")
    let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    let made = await perform {
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      for (archive, name) in zip(archives, names) {
        try FileManager.default.moveItem(at: try await account.client.download(archive), to: folder.appending(path: name))
      }
      #if os(macOS)
        for name in names {
          let place = names.count == 1 ? to : to.appending(path: name)
          if FileManager.default.fileExists(atPath: place.path) { try FileManager.default.removeItem(at: place) }
          try FileManager.default.moveItem(at: folder.appending(path: name), to: place)
        }
        try? FileManager.default.removeItem(at: folder)
        mention("Downloaded")
      #else
        openShareSheet(for: names.map { folder.appending(path: $0) }) { try? FileManager.default.removeItem(at: folder) }
      #endif
    }
    if !made { try? FileManager.default.removeItem(at: folder) }
  }

  private func save(files: [MediaFile]) {
    guard !files.isEmpty else { return }
    Task {
      await perform {
        #if os(iOS)
          for file in files {
            let video = file.type.conforms(to: .movie)
            let url = try await file.fetch()
            defer { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
            try await PHPhotoLibrary.shared().performChanges { @Sendable in
              let options = PHAssetResourceCreationOptions()
              options.originalFilename = url.lastPathComponent
              PHAssetCreationRequest.forAsset().addResource(with: video ? .video : .photo, fileURL: url, options: options)
            }
          }
          mention(files.count == 1 ? "Saved to Photos" : "Saved \(files.count) to Photos")
        #else
          guard let to = destination(for: files.map(\.name)) else { return }
          for file in files {
            let from = try await file.fetch()
            let place = files.count == 1 ? to : to.appending(path: file.name)
            if FileManager.default.fileExists(atPath: place.path) { try FileManager.default.removeItem(at: place) }
            try FileManager.default.moveItem(at: from, to: place)
          }
        #endif
      }
    }
  }

  #if os(macOS)
    /// Where one file is saved, or the folder several go in.
    private func destination(for names: [String]) -> URL? {
      if names.count == 1 {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = names[0]
        return panel.runModal() == .OK ? panel.url : nil
      }
      let panel = NSOpenPanel()
      panel.canChooseFiles = false
      panel.canChooseDirectories = true
      panel.canCreateDirectories = true
      panel.prompt = "Download"
      return panel.runModal() == .OK ? panel.url : nil
    }
  #endif
}

nonisolated extension MediaFile {
  /// The file for a drag or a share UIKit or AppKit starts, fetched once it is taken.
  var provider: NSItemProvider {
    let provider = NSItemProvider()
    provider.suggestedName = name
    // Studio's own screens take the item itself rather than a copy of its file.
    provider.registerDataRepresentation(for: .studioItem, visibility: .ownProcess) { [id] done in
      done(Data(String(id).utf8), nil)
      return nil
    }
    provider.registerFileRepresentation(for: type, visibility: .all) { @Sendable done in
      nonisolated(unsafe) let done = done
      let work = Task {
        do { done(try await fetch(), false, nil) } catch { done(nil, false, error) }
      }
      let progress = Progress(totalUnitCount: 1)
      progress.cancellationHandler = { work.cancel() }
      return progress
    }
    return provider
  }
}
