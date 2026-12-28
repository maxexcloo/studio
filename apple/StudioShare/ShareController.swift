import AVFoundation
import ImageIO
import StudioKit
import SwiftUI
import UniformTypeIdentifiers

#if os(iOS)
  /// Studio in the share sheet: brings pictures, clips, sounds and links into the gallery.
  @objc(ShareController)
  final class ShareController: UIViewController {
    override func viewDidLoad() {
      super.viewDidLoad()
      let context = extensionContext
      let host = UIHostingController(rootView: ShareView(shared: Shared(context)) { done in finish(context, done) })
      addChild(host)
      host.view.frame = view.bounds
      host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      view.addSubview(host.view)
      host.didMove(toParent: self)
    }
  }
#else
  /// Studio in the share menu: brings pictures, clips, sounds and links into the gallery.
  @objc(ShareController)
  final class ShareController: NSViewController {
    override func loadView() {
      let context = extensionContext
      view = NSHostingView(rootView: ShareView(shared: Shared(context)) { done in finish(context, done) }.frame(width: 380, height: 340))
    }
  }
#endif

private func finish(_ context: NSExtensionContext?, _ done: Bool) {
  if done { context?.completeRequest(returningItems: nil) } else { context?.cancelRequest(withError: CocoaError(.userCancelled)) }
}

/// What the other app handed over.
struct Shared {
  let files: [(provider: NSItemProvider, type: UTType)]
  let links: [NSItemProvider]

  init(_ context: NSExtensionContext?) {
    let providers = (context?.inputItems as? [NSExtensionItem] ?? []).flatMap { $0.attachments ?? [] }
    var files: [(NSItemProvider, UTType)] = []
    var links: [NSItemProvider] = []
    for provider in providers {
      let types = provider.registeredTypeIdentifiers.compactMap { UTType($0) }
      if let type = types.first(where: { type in [UTType.image, .movie, .audio].contains { type.conforms(to: $0) } }) {
        files.append((provider, type))
      } else if provider.canLoadObject(ofClass: URL.self) {
        links.append(provider)
      }
    }
    (self.files, self.links) = (files, links)
  }

  var count: Int { files.count + links.count }
}

struct ShareView: View {
  let shared: Shared
  let finish: (Bool) -> Void

  @State private var client: StudioClient?
  @State private var collections: [StoreCollection] = []
  /// The one last added to.
  @AppStorage("collection") private var collection = ""
  @State private var thumbnails: [Int: CGImage] = [:]
  @State private var sent = 0
  /// What is in the gallery already, so trying again sends only the rest.
  @State private var added: [ObjectIdentifier: Int] = [:]
  @State private var sending: Task<Void, Never>?
  @State private var problem: String?

  var body: some View {
    NavigationStack {
      Form {
        Section {
          if !shared.files.isEmpty { strip }
          Label(about, systemImage: shared.files.isEmpty ? "link" : "photo.on.rectangle.angled")
          if !collections.isEmpty {
            Picker("Collection", selection: $collection) {
              Text("None").tag("")
              ForEach(collections, id: \.id) { Text($0.name).tag($0.id) }
            }
          }
        } footer: {
          if let problem { Text(problem).foregroundStyle(.red) }
        }
        if sending != nil {
          Section { ProgressView(value: Double(sent), total: Double(max(shared.count, 1))) { Text("Adding…") } }
        }
      }
      .formStyle(.grouped)
      .navigationTitle("Add to Studio")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel", role: .cancel) {
            sending?.cancel()
            finish(false)
          }
        }
        ToolbarItem(placement: .confirmationAction) {
          Button("Add") { sending = Task { await add() } }.disabled(client == nil || shared.count == 0 || sending != nil)
        }
      }
    }
    .task {
      guard let session = try? await SessionStore().all().first else {
        problem = "Open Studio and sign in first."
        return
      }
      let client = StudioAccount(session).client
      self.client = client
      if shared.count == 0 { problem = "Studio can't use this. Share a picture, video, sound or link." }
      collections = ((try? await client.send(API.getGalleryCollections())) ?? [])
        .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
      // One deleted since, unless Studio couldn't say.
      if !collections.isEmpty, !collections.contains(where: { $0.id == collection }) { collection = "" }
    }
    .task {
      for index in shared.files.indices.prefix(Self.most) where !Task.isCancelled { thumbnails[index] = await thumbnail(shared.files[index]) }
    }
  }

  /// How many of what is shared show.
  private static let most = 12

  private var strip: some View {
    ScrollView(.horizontal) {
      HStack(spacing: 8) {
        ForEach(shared.files.indices.prefix(Self.most), id: \.self) { index in
          let type = shared.files[index].type
          Rectangle().fill(.quaternary)
            .overlay {
              if let image = thumbnails[index] {
                Image(decorative: image, scale: 1).resizable().aspectRatio(contentMode: .fill)
              } else {
                Image(systemName: type.conforms(to: .audio) ? "waveform" : type.conforms(to: .movie) ? "film" : "photo").foregroundStyle(.secondary)
              }
            }
            .frame(width: 72, height: 72)
            .clipShape(.rect(cornerRadius: 8))
        }
      }
    }
    .scrollIndicators(.hidden)
    .accessibilityHidden(true)
  }

  private func thumbnail(_ file: (provider: NSItemProvider, type: UTType)) async -> CGImage? {
    guard !file.type.conforms(to: .audio), let copy = try? await copy(file.provider, file.type) else { return nil }
    defer { try? FileManager.default.removeItem(at: copy.deletingLastPathComponent()) }
    if file.type.conforms(to: .image) {
      let options: [CFString: Any] = [
        kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: 216,
      ]
      return CGImageSourceCreateWithURL(copy as CFURL, nil).flatMap { CGImageSourceCreateThumbnailAtIndex($0, 0, options as CFDictionary) }
    }
    let frames = AVAssetImageGenerator(asset: AVURLAsset(url: copy))
    (frames.appliesPreferredTrackTransform, frames.maximumSize) = (true, CGSize(width: 216, height: 216))
    return try? await frames.image(at: .zero).image
  }

  private var about: String {
    let files = shared.files.count == 1 ? "1 file" : "\(shared.files.count) files"
    let links = shared.links.count == 1 ? "1 link" : "\(shared.links.count) links"
    if shared.links.isEmpty { return files }
    return shared.files.isEmpty ? links : "\(files) and \(links)"
  }

  private func add() async {
    guard let client else { return }
    problem = nil
    sent = 0
    var failures: [String] = []
    for (provider, type) in shared.files {
      if added[ObjectIdentifier(provider)] != nil {
        sent += 1
        continue
      }
      do {
        let file = try await copy(provider, type)
        defer { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }
        let answer = try await client.send(API.postMediaImport(files: [UploadFile(file)])).first
        if let id = answer?.media?.id { added[ObjectIdentifier(provider)] = id } else { failures.append(answer?.error ?? "It couldn't be added.") }
      } catch { failures.append(error.localizedDescription) }
      if Task.isCancelled { return }
      sent += 1
    }
    for provider in shared.links {
      if added[ObjectIdentifier(provider)] != nil {
        sent += 1
        continue
      }
      do {
        let link: URL = try await withCheckedThrowingContinuation { done in
          _ = provider.loadObject(ofClass: URL.self) { url, error in
            done.resume(with: url.map(Result.success) ?? .failure(error ?? CocoaError(.fileReadUnknown)))
          }
        }
        added[ObjectIdentifier(provider)] = try await client.send(API.postMediaImportUrl(body: HttpapiImportFormInput(url: link.absoluteString))).id
      } catch { failures.append(error.localizedDescription) }
      if Task.isCancelled { return }
      sent += 1
    }
    let made = (shared.files.map(\.provider) + shared.links).compactMap { added[ObjectIdentifier($0)] }
    if !collection.isEmpty, !made.isEmpty {
      do {
        _ = try await client.send(API.postGalleryCollectionsMedia(collection: collection, body: HttpapiCollectionMediaFormInput(ids: made)))
      } catch { failures.append(error.localizedDescription) }
    }
    sending = nil
    if let first = failures.first {
      problem = failures.count == 1 ? first : "\(failures.count) couldn't be added. \(first)"
    } else {
      finish(true)
    }
  }

  /// A shared file, copied to where it can be sent from, as the other app's goes when it is handed over.
  private func copy(_ provider: NSItemProvider, _ type: UTType) async throws -> URL {
    try await withCheckedThrowingContinuation { done in
      _ = provider.loadFileRepresentation(for: type) { file, _, error in
        done.resume(with: Result {
          guard let file else { throw error ?? CocoaError(.fileReadUnknown) }
          let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
          try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
          let copy = folder.appending(path: file.lastPathComponent)
          try FileManager.default.copyItem(at: file, to: copy)
          return copy
        })
      }
    }
  }
}
