import CoreTransferable
import Photos
import StudioKit
import SwiftUI
import UniformTypeIdentifiers

/// An item's file, fetched only once something takes it: a share, a drop or a download.
struct MediaFile: Transferable, Sendable {
  let id: Int
  let name: String
  let client: StudioClient
  /// Without the prompt and settings written into it, for what leaves Studio.
  var clean = true

  init(item: StoreMedia, client: StudioClient, clean: Bool = true) {
    id = item.shown.id
    let type = UTType(mimeType: item.mime) ?? .data
    let label = item.label.replacing(/[\/:\\]/, with: "-").prefix(80)
    name = "\(label).\(type.preferredFilenameExtension ?? "bin")"
    self.client = client
    self.clean = clean
  }

  static var transferRepresentation: some TransferRepresentation {
    FileRepresentation(exportedContentType: .item) { SentTransferredFile(try await $0.fetch()) }
      .suggestedFileName { $0.name }
  }

  /// The file in a folder of its own, under its name.
  nonisolated func fetch() async throws -> URL {
    let file = try await client.download(API.getMediaFile(id: String(id), size: clean ? "clean" : nil))
    let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let named = folder.appending(path: name)
    try FileManager.default.moveItem(at: file, to: named)
    return named
  }
}

/// Saves an item to Photos on iPhone and iPad, and to Downloads on the Mac.
struct DownloadButton: View {
  @Environment(Session.self) private var session
  let item: StoreMedia

  var body: some View {
    #if os(iOS)
      if item.kind != "audio" {
        Button("Save to Photos", systemImage: "square.and.arrow.down") {
          Task { await session.perform { try await saveToPhotos() } }
        }
      }
    #else
      Button("Download", systemImage: "square.and.arrow.down") {
        Task { await session.perform { try await saveToDisk() } }
      }
    #endif
  }

  #if os(iOS)
    private func saveToPhotos() async throws {
      let file = try await MediaFile(item: item, client: session.account.client, clean: false).fetch()
      defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
      let video = item.kind == "video"
      try await PHPhotoLibrary.shared().performChanges { @Sendable in
        let options = PHAssetResourceCreationOptions()
        options.originalFilename = file.lastPathComponent
        PHAssetCreationRequest.forAsset().addResource(with: video ? .video : .photo, fileURL: file, options: options)
      }
    }
  #else
    private func saveToDisk() async throws {
      let file = MediaFile(item: item, client: session.account.client, clean: false)
      let panel = NSSavePanel()
      panel.nameFieldStringValue = file.name
      guard panel.runModal() == .OK, let to = panel.url else { return }
      let from = try await file.fetch()
      if FileManager.default.fileExists(atPath: to.path) { try FileManager.default.removeItem(at: to) }
      try FileManager.default.moveItem(at: from, to: to)
    }
  #endif
}
