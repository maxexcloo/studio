import PhotosUI
import StudioKit
import SwiftUI
import UniformTypeIdentifiers

/// What fills a reference's place: an item from the gallery, or one brought in from Photos or Files.
struct ReferencePicker: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  let composer: Composer
  let slot: ReferenceSlot

  @State private var search = ""
  @State private var searched = ""
  @State private var liked = false
  @State private var photos: [PhotosPickerItem] = []
  @State private var importing = false
  @State private var shooting = false

  private var query: GalleryQuery {
    var query = GalleryQuery(kind: GalleryQuery.Kind(rawValue: slot.role.kind) ?? .image)
    query.view = liked ? .liked : .all
    query.search = searched
    return query
  }

  private var type: UTType { slot.role.kind == "video" ? .movie : slot.role.kind == "audio" ? .audio : .image }

  var body: some View {
    let list = session.list(query)
    ScrollView {
      HStack(spacing: 10) {
        if slot.role.kind != "audio" {
          PhotosPicker(selection: $photos, maxSelectionCount: 1, matching: slot.role.kind == "video" ? .videos : .images) {
            Label("Photos", systemImage: "photo.on.rectangle").frame(maxWidth: .infinity)
          }
        }
        #if os(iOS)
          if slot.role.kind != "audio", Camera.here {
            Button { shooting = true } label: { Label("Camera", systemImage: "camera").frame(maxWidth: .infinity) }
          }
        #endif
        Button { importing = true } label: { Label("Files", systemImage: "folder").frame(maxWidth: .infinity) }
        PasteButton(supportedContentTypes: [type]) { providers in paste(providers) }
          .labelStyle(.iconOnly)
          .buttonBorderShape(.roundedRectangle)
      }
      .labelStyle(StackedLabel())
      .buttonStyle(.bordered)
      .buttonBorderShape(.roundedRectangle(radius: 14))
      .controlSize(.large)
      .padding([.horizontal, .top], 16)
      LazyVGrid(columns: [GridItem(.adaptive(minimum: 104), spacing: 3)], spacing: 3) {
        ForEach(list.items) { item in
          Button { choose(item) } label: {
            GeometryReader { space in
              if item.kind == "audio" {
                MediaTile(item: item, size: space.size)
              } else {
                MediaImage(id: item.shown.id, hash: item.thumbhash, size: space.size)
              }
            }
            .aspectRatio(1, contentMode: .fit)
          }
          .buttonStyle(.plain)
          .accessibilityLabel(item.label)
          .onAppear { list.reached(item.id) }
        }
      }
      .padding(.top, 8)
    }
    .overlay {
      if list.items.isEmpty {
        switch list.state {
        case .loading: ProgressView()
        case .failed(let message): LoadFailure(message: message) { await list.reload() }
        case .ready: ContentUnavailableView("Nothing Found", systemImage: query.kind.symbol)
        }
      }
    }
    .searchable(text: $search, prompt: "Search \(query.kind.title)")
    .navigationTitle(slot.title)
    .toolbar {
      ToolbarItem(placement: .primaryAction) {
        Toggle("Liked", systemImage: liked ? "hand.thumbsup.fill" : "hand.thumbsup", isOn: $liked)
      }
    }
    .task(id: query) { await list.load() }
    .task(id: search) {
      guard search != searched, (try? await Task.sleep(for: .milliseconds(250))) != nil else { return }
      searched = search
    }
    .onChange(of: photos) {
      guard let photo = photos.first else { return }
      composer.bring(to: slot) { try await photo.loadTransferable(type: BroughtFile.self) }
      dismiss()
    }
    #if os(iOS)
      .fullScreenCover(isPresented: $shooting) {
        Camera(type: type) { shot in
          composer.bring(to: slot) { try shot.get() }
          dismiss()
        }
        .ignoresSafeArea()
      }
    #endif
    .fileImporter(isPresented: $importing, allowedContentTypes: [type]) { result in
      guard let url = try? result.get() else { return }
      composer.bring(to: slot) {
        let open = url.startAccessingSecurityScopedResource()
        defer { if open { url.stopAccessingSecurityScopedResource() } }
        return try BroughtFile(copying: url)
      }
      dismiss()
    }
  }

  private func choose(_ item: StoreMedia) {
    composer.draft.fill(slot, with: item.shown.id)
    dismiss()
  }

  private func paste(_ providers: [NSItemProvider]) {
    guard let provider = providers.first else { return }
    let found = Task { try await BroughtFile(from: provider, as: type) }
    composer.bring(to: slot) { try await found.value }
    dismiss()
  }
}

/// A symbol over its name, so a row of four holds its words on one line.
private struct StackedLabel: LabelStyle {
  func makeBody(configuration: Configuration) -> some View {
    VStack(spacing: 4) {
      configuration.icon
      configuration.title.font(.caption).lineLimit(1).minimumScaleFactor(0.6)
    }
  }
}

/// A file from outside Studio, copied to where it can be uploaded from.
nonisolated struct BroughtFile: Transferable, Sendable {
  let url: URL

  init(copying source: URL) throws {
    let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    url = folder.appending(path: source.lastPathComponent)
    try FileManager.default.copyItem(at: source, to: url)
  }

  init(_ data: Data, name: String) throws {
    let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    url = folder.appending(path: name)
    try data.write(to: url)
  }

  init(from provider: NSItemProvider, as kind: UTType) async throws {
    // The clipboard answers only for the exact types it holds, and UIKit's own image type isn't a file.
    let type = provider.registeredContentTypes(conformingTo: kind).first { $0.preferredFilenameExtension != nil } ?? kind
    self = try await withCheckedThrowingContinuation { done in
      _ = provider.loadFileRepresentation(for: type) { file, _, error in
        done.resume(with: Result { if let file { try BroughtFile(copying: file) } else { throw error ?? CocoaError(.fileReadUnknown) } })
      }
    }
  }

  static var transferRepresentation: some TransferRepresentation {
    FileRepresentation(importedContentType: .movie) { try BroughtFile(copying: $0.file) }
    FileRepresentation(importedContentType: .image) { try BroughtFile(copying: $0.file) }
  }
}

/// Something dropped or pasted: one of Studio's own items, or a file.
nonisolated enum Brought: Transferable, Sendable {
  case item(Int)
  case file(BroughtFile, UTType)

  static var transferRepresentation: some TransferRepresentation {
    DataRepresentation(importedContentType: .studioItem) { data in
      guard let id = Int(String(decoding: data, as: UTF8.self)) else { throw CocoaError(.coderInvalidValue) }
      return .item(id)
    }
    FileRepresentation(importedContentType: .image) { .file(try BroughtFile(copying: $0.file), .image) }
    FileRepresentation(importedContentType: .movie) { .file(try BroughtFile(copying: $0.file), .movie) }
    FileRepresentation(importedContentType: .audio) { .file(try BroughtFile(copying: $0.file), .audio) }
  }
}

nonisolated extension UTType {
  /// An item's ID, for a drag that stays in Studio.
  static let studioItem = UTType(exportedAs: "com.excloo.studio.item", conformingTo: .data)
}

extension Composer {
  /// Puts what was brought in the first free place that takes it.
  func take(_ brought: [Brought]) -> Bool {
    var used = false
    for one in brought {
      let kind: String? =
        if case .file(_, let type) = one { type == .image ? "image" : type == .movie ? "video" : "audio" } else { nil }
      let free = slots.first { slot in
        draft.reference(slot) == nil && (kind == nil ? slot.role.kind != "audio" : slot.role.kind == kind)
      }
      if let free, take(one, into: free) { used = true }
    }
    return used
  }

  func take(_ brought: Brought, into slot: ReferenceSlot) -> Bool {
    switch brought {
    case .item(let id): draft.fill(slot, with: id)
    case .file(let file, let type):
      guard slot.role.kind == (type == .image ? "image" : type == .movie ? "video" : "audio") else { return false }
      bring(to: slot) { file }
    }
    return true
  }

  /// Uploads a file from outside Studio and puts it in a reference's place.
  func bring(to slot: ReferenceSlot, _ read: @escaping () async throws -> BroughtFile?) {
    uploads += 1
    Task {
      defer { uploads -= 1 }
      await session.perform { [self] in
        guard let file = try await read() else { return }
        defer { try? FileManager.default.removeItem(at: file.url.deletingLastPathComponent()) }
        let result = try await session.send(API.postReferenceAssetsUpload(files: [UploadFile(file.url)])).first
        if let made = result?.media { draft.fill(slot, with: made.id) } else { session.problem = result?.error }
      }
    }
  }
}
