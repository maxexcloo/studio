import PhotosUI
import StudioKit
import SwiftUI
import UniformTypeIdentifiers

/// What fills a reference's place, and the free ones after it: items from the gallery, or ones brought in
/// from Photos or Files.
struct ReferencePicker: View {
  @Environment(Session.self) private var session
  @Environment(\.dismiss) private var dismiss
  let composer: Composer
  @State private var slot: ReferenceSlot
  @State private var query: GalleryQuery

  /// What is ticked, in the order it fills the places.
  @State private var picked: [StoreMedia] = []
  @State private var photos: [PhotosPickerItem] = []
  @State private var importing = false
  @State private var shooting = false

  init(composer: Composer, slot: ReferenceSlot) {
    self.composer = composer
    _slot = State(initialValue: slot)
    _query = State(initialValue: GalleryQuery(kind: GalleryQuery.Kind(rawValue: slot.role.kind) ?? .image))
  }

  private var types: [UTType] { slot.role.takes.map(UTType.init(kind:)) }

  /// The places a choice fills: this one, then the free ones of its role, unless it changes what is held.
  private var places: [ReferenceSlot] {
    if composer.draft.reference(slot) != nil { return [slot] }
    return [slot] + composer.slots.filter { $0 != slot && $0.role == slot.role && composer.draft.reference($0) == nil }
  }

  var body: some View {
    let places = places
    GalleryChoices(
      kinds: slot.role.takes.compactMap(GalleryQuery.Kind.init(rawValue:)), query: $query, chosen: picked.map(\.id),
      full: picked.count >= places.count, choose: { choose($0, places) }
    ) {
      VStack(alignment: .leading, spacing: 8) {
        if let held = composer.draft.reference(slot) { holding(held) }
        sources(places.count)
        if slot.role.kind == "image", query.kind == .video {
          Text("A video gives its last frame.").font(.footnote).foregroundStyle(.secondary).padding(.horizontal, 16)
        }
      }
      .padding(.bottom, 8)
    }
    .navigationTitle(slot.title)
    .toolbar {
      if places.count > 1 {
        ToolbarItem(placement: .confirmationAction) {
          Button(picked.isEmpty ? "Add" : "Add \(picked.count)") { add(places) }.disabled(picked.isEmpty)
        }
      }
    }
    .onChange(of: photos) {
      guard !photos.isEmpty else { return }
      for (photo, place) in zip(photos, places) {
        composer.bring(to: place) { try await photo.loadTransferable(type: BroughtFile.self) }
      }
      dismiss()
    }
    #if os(iOS)
      .fullScreenCover(isPresented: $shooting) {
        Camera(type: types[0]) { shot in
          composer.bring(to: slot) { try shot.get() }
          dismiss()
        }
        .ignoresSafeArea()
      }
    #endif
    .fileImporter(isPresented: $importing, allowedContentTypes: types, allowsMultipleSelection: places.count > 1) { result in
      guard let urls = try? result.get(), !urls.isEmpty else { return }
      for (url, place) in zip(urls, places) {
        composer.bring(to: place) {
          let open = url.startAccessingSecurityScopedResource()
          defer { if open { url.stopAccessingSecurityScopedResource() } }
          return try BroughtFile(copying: url)
        }
      }
      dismiss()
    }
  }

  // MARK: What is held

  /// The one in this place, larger, with where else it could go.
  private func holding(_ held: Draft.Reference) -> some View {
    let around = movable
    let at = around.firstIndex(of: slot) ?? 0
    return HStack(spacing: 14) {
      if slot.role.kind == "audio" {
        Image(systemName: "waveform").font(.largeTitle).frame(width: 120, height: 120).background(.quaternary, in: .card)
      } else {
        MediaImage(id: held.item, size: CGSize(width: 120, height: 120), fill: false).clipShape(.card)
      }
      VStack(alignment: .leading, spacing: 10) {
        if around.count > 1 {
          ControlGroup {
            Button("Move Earlier", systemImage: "arrow.left") { move(to: around[at - 1]) }.disabled(at == 0)
            Button("Move Later", systemImage: "arrow.right") { move(to: around[at + 1]) }.disabled(at + 1 >= around.count)
          }
          .fixedSize()
        }
        Button("Remove", systemImage: "trash", role: .destructive) {
          composer.draft.empty(slot)
          dismiss()
        }
        .buttonStyle(.bordered)
        Text("Choose another to replace it.").font(.footnote).foregroundStyle(.secondary)
      }
      Spacer(minLength: 0)
    }
    .padding([.horizontal, .top], 16)
  }

  /// The places it could stand in: those of its role that are filled, or a video's first and last frame.
  private var movable: [ReferenceSlot] {
    let frames: [ReferenceRole] = [.start, .end]
    if frames.contains(slot.role) { return composer.slots.filter { frames.contains($0.role) } }
    return composer.slots.filter { $0.role == slot.role && composer.draft.reference($0) != nil }
  }

  private func move(to other: ReferenceSlot) {
    composer.draft.swap(slot, other)
    slot = other
  }

  // MARK: Where from

  private func sources(_ places: Int) -> some View {
    HStack(spacing: 10) {
      if slot.role != .song {
        PhotosPicker(
          selection: $photos, maxSelectionCount: places, selectionBehavior: .ordered,
          matching: slot.role.kind == "video" ? .videos : .any(of: [.images, .videos])
        ) {
          Label("Photos", systemImage: "photo.on.rectangle").frame(maxWidth: .infinity)
        }
      }
      #if os(iOS)
        if slot.role != .song, Camera.here {
          Button { shooting = true } label: { Label("Camera", systemImage: "camera").frame(maxWidth: .infinity) }
        }
      #endif
      Button { importing = true } label: { Label("Files", systemImage: "folder").frame(maxWidth: .infinity) }
      PasteButton(supportedContentTypes: types) { providers in paste(providers) }
        .labelStyle(.iconOnly)
        .buttonBorderShape(.roundedRectangle)
    }
    .labelStyle(StackedLabel())
    .buttonStyle(.bordered)
    .buttonBorderShape(.roundedRectangle(radius: 14))
    .controlSize(.large)
    .padding([.horizontal, .top], 16)
  }

  // MARK: Choosing

  private func choose(_ item: StoreMedia, _ places: [ReferenceSlot]) {
    if let at = picked.firstIndex(where: { $0.id == item.id }) {
      picked.remove(at: at)
    } else {
      picked.append(item)
      if places.count == 1 { add(places) }
    }
  }

  private func add(_ places: [ReferenceSlot]) {
    composer.put(Array(zip(picked, places)))
    dismiss()
  }

  private func paste(_ providers: [NSItemProvider]) {
    for (provider, place) in zip(providers, places) {
      let kinds = types
      let found = Task {
        try await BroughtFile(from: provider, as: kinds.first { provider.hasItemConformingToTypeIdentifier($0.identifier) } ?? kinds[0])
      }
      composer.bring(to: place) { try await found.value }
    }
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

nonisolated extension UTType {
  /// The files that make a kind of item.
  init(kind: String) { self = kind == "video" ? .movie : kind == "audio" ? .audio : .image }

  /// The kind of item a brought file makes.
  fileprivate var kind: String { conforms(to: .image) ? "image" : conforms(to: .audio) ? "audio" : "video" }
}

extension Composer {
  /// Puts what was brought in the first free places that take it.
  func take(_ brought: [Brought]) -> Bool {
    // One of its own references let go beside the places stays where it was.
    if brought.count == 1, moved(brought[0]) != nil { return false }
    let fits = brought.filter { one in
      guard case .file(_, let type) = one else { return !slots.isEmpty }
      return slots.contains { $0.role.takes.contains(type.kind) }
    }
    guard !fits.isEmpty else { return false }
    // One after another, so each finds the place the last left free.
    upload { [self] in
      for one in fits {
        guard let item = try await item(one) else { continue }
        if let place = freePlace(for: item.kind) { try await put(item, in: place) } else { session.say("No Free Place for That") }
      }
    }
    return true
  }

  func take(_ brought: Brought, into slot: ReferenceSlot) -> Bool {
    if let from = moved(brought) {
      guard from.role.kind == slot.role.kind else { return false }
      draft.swap(from, slot)
      return true
    }
    if case .file(_, let type) = brought, !slot.role.takes.contains(type.kind) { return false }
    upload { [self] in
      guard let item = try await item(brought) else { return }
      if slot.role.takes.contains(item.kind) { try await put(item, in: slot) } else { session.say("\(slot.title) Takes Another Kind") }
    }
    return true
  }

  /// The place a dropped item was dragged from, where it is one of the draft's own references.
  private func moved(_ brought: Brought) -> ReferenceSlot? {
    defer { dragged = nil }
    guard case .item(let id) = brought, let dragged, draft.reference(dragged)?.item == id else { return nil }
    return dragged
  }

  /// A reference as it is dragged, to another place or another of Studio's screens.
  func drag(_ slot: ReferenceSlot) -> NSItemProvider {
    let provider = NSItemProvider()
    guard let id = draft.reference(slot)?.item else { return provider }
    dragged = slot
    provider.registerDataRepresentation(for: .studioItem, visibility: .ownProcess) { done in
      done(Data(String(id).utf8), nil)
      return nil
    }
    return provider
  }

  /// Uploads a file from outside Studio and puts it in a reference's place.
  func bring(to slot: ReferenceSlot, _ read: @escaping () async throws -> BroughtFile?) {
    upload { [self] in
      guard let file = try await read(), let item = try await upload(file) else { return }
      try await put(item, in: slot)
    }
  }

  func put(_ items: [(StoreMedia, ReferenceSlot)]) {
    // Pictures go in at once; only a video's frame has to be made first.
    let made = items.filter { $0.1.role.kind == "image" && $0.0.kind == "video" }
    for (item, slot) in items where !made.contains(where: { $0.1 == slot }) { draft.fill(slot, with: item.shown.id) }
    guard !made.isEmpty else { return }
    upload { [self] in for (item, slot) in made { try await put(item, in: slot) } }
  }

  /// Holds Generate back until what is on its way arrives.
  private func upload(_ work: @escaping () async throws -> Void) {
    uploads += 1
    Task {
      defer { uploads -= 1 }
      await session.perform(work)
    }
  }

  private func item(_ brought: Brought) async throws -> StoreMedia? {
    switch brought {
    case .item(let id): try await session.send(API.getMedia(id: id))
    case .file(let file, _): try await upload(file)
    }
  }

  private func upload(_ file: BroughtFile) async throws -> StoreMedia? {
    defer { try? FileManager.default.removeItem(at: file.url.deletingLastPathComponent()) }
    let result = try await session.send(API.postReferenceAssetsUpload(files: [UploadFile(file.url)])).first
    if result?.media == nil { session.problem = result?.error }
    return result?.media
  }
}
