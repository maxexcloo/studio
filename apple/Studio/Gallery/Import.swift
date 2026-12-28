import PhotosUI
import StudioKit
import SwiftUI
import UniformTypeIdentifiers

/// Where media comes in from.
enum ImportSource { case photos, files, link }

/// Import in a toolbar.
struct ImportMenu: View {
  var body: some View {
    Menu("Import", systemImage: "square.and.arrow.down.on.square") { ImportChoices() }.help("Import")
  }
}

struct ImportChoices: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router

  var body: some View {
    Button("Photos…", systemImage: "photo.on.rectangle") { router.importing = .photos }
    Button("Files or Folders…", systemImage: "folder") { router.importing = .files }
    Button("From Clipboard", systemImage: "document.on.clipboard") { session.importClipboard() }
    Button("From URL…", systemImage: "link") { router.importing = .link }
  }
}

extension View {
  /// Asks for what a source holds, and brings it in.
  func imports(_ asking: Binding<ImportSource?>) -> some View { modifier(Imports(asking: asking)) }
}

private struct Imports: ViewModifier {
  @Environment(Session.self) private var session
  @Binding var asking: ImportSource?
  @State private var photos: [PhotosPickerItem] = []
  @State private var link = ""

  private func asks(_ source: ImportSource) -> Binding<Bool> { Binding { asking == source } set: { if !$0, asking == source { asking = nil } } }

  func body(content: Content) -> some View {
    content
      .photosPicker(isPresented: asks(.photos), selection: $photos, matching: .any(of: [.images, .videos]))
      .onChange(of: photos) {
        guard !photos.isEmpty else { return }
        let chosen = photos
        photos = []
        Task {
          await session.perform {
            var files: [URL] = []
            for photo in chosen { if let file = try await photo.loadTransferable(type: BroughtFile.self) { files.append(file.url) } }
            await session.bring(files)
          }
        }
      }
      .fileImporter(isPresented: asks(.files), allowedContentTypes: [.image, .movie, .audio, .folder], allowsMultipleSelection: true) { result in
        if let files = try? result.get() { Task { await session.bring(files) } }
      }
      .alert("Import From URL", isPresented: asks(.link)) {
        TextField("https://", text: $link)
          #if os(iOS)
            .keyboardType(.URL)
            .textInputAutocapitalization(.never)
          #endif
          .autocorrectionDisabled()
        Button("Cancel", role: .cancel) { link = "" }
        Button("Import") {
          if let url = URL(string: link.trimmingCharacters(in: .whitespacesAndNewlines)) { Task { await session.bring(link: url) } }
          link = ""
        }
      }
  }
}

/// Something dropped on the gallery.
nonisolated enum Incoming: Transferable, Sendable {
  /// One of its own tiles, which goes nowhere.
  case own
  case file(URL)
  case link(URL)

  static var transferRepresentation: some TransferRepresentation {
    DataRepresentation(importedContentType: .studioItem) { _ in .own }
    FileRepresentation(importedContentType: .folder) { .file(try BroughtFile(copying: $0.file).url) }
    FileRepresentation(importedContentType: .image) { .file(try BroughtFile(copying: $0.file).url) }
    FileRepresentation(importedContentType: .movie) { .file(try BroughtFile(copying: $0.file).url) }
    FileRepresentation(importedContentType: .audio) { .file(try BroughtFile(copying: $0.file).url) }
    ProxyRepresentation { (url: URL) in url.isFileURL ? .file(url) : .link(url) }
  }
}

/// A file on its way into the gallery.
struct Upload: Identifiable, Equatable {
  let id = UUID()
  let file: URL
  var sending = false
  var problem: String?
  fileprivate var work: Task<[HttpapiUploadResult], Error>?

  var name: String { file.deletingPathExtension().lastPathComponent }
}

extension Session {
  func bring(_ incoming: [Incoming]) {
    let files = incoming.compactMap { if case .file(let url) = $0 { url } else { nil } }
    let links = incoming.compactMap { if case .link(let url) = $0 { url } else { nil } }
    Task {
      if !files.isEmpty { await bring(files) }
      for link in links { await bring(link: link) }
    }
  }

  /// Uploads files, and the media in folders, one at a time, so any number can come.
  func bring(_ places: [URL]) async {
    let open = places.filter { $0.startAccessingSecurityScopedResource() }
    defer { for place in open { place.stopAccessingSecurityScopedResource() } }
    let files = await Self.media(in: places).map { Upload(file: $0) }
    guard !files.isEmpty else {
      problem = "There are no images, videos or sounds to import."
      return
    }
    say(files.count == 1 ? "Importing…" : "Importing \(files.count) Files…", .working)
    uploads += files
    var (sent, failed): (Int, [Upload]) = (0, [])
    var last: StoreMedia?
    for file in files {
      // One taken out of Activity while it waited isn't sent.
      guard uploads.contains(where: { $0.id == file.id }) else { continue }
      do {
        last = try await upload(file)
        sent += 1
      } catch {
        // One stopped as it went has left the list.
        if let kept = uploads.first(where: { $0.id == file.id }) { failed.append(kept) }
      }
    }
    if failed.isEmpty, sent > 0 { say(sent == 1 ? "Imported" : "Imported \(sent) Files") }
    if let first = failed.first {
      problem = failed.count == 1 ? "\(first.name): \(first.problem ?? "")" : "\(failed.count) files couldn't be imported. They are in Activity to try again."
    }
    if let last { brought = last }
  }

  func stop(_ file: Upload) {
    let work = uploads.first { $0.id == file.id }?.work
    uploads.removeAll { $0.id == file.id }
    work?.cancel()
  }

  /// Sends one again that failed.
  func retry(_ file: Upload) {
    Task {
      // A second press before the first has begun sends nothing more.
      guard uploads.first(where: { $0.id == file.id })?.sending == false else { return }
      let open = file.file.startAccessingSecurityScopedResource()
      defer { if open { file.file.stopAccessingSecurityScopedResource() } }
      if let media = try? await upload(file) { brought = media }
    }
  }

  /// Sends a file, which stays in Activity until it is in the gallery.
  private func upload(_ file: Upload) async throws -> StoreMedia? {
    func set(_ change: (inout Upload) -> Void) {
      if let index = uploads.firstIndex(where: { $0.id == file.id }) { change(&uploads[index]) }
    }
    let work = Task { try await send(API.postMediaImport(files: [UploadFile(file.file)])) }
    set { ($0.sending, $0.problem, $0.work) = (true, nil, work) }
    do {
      let result = try await work.value.first
      guard let media = result?.media else { throw Refusal(result?.error ?? "It couldn't be imported.") }
      uploads.removeAll { $0.id == file.id }
      return media
    } catch {
      set { ($0.sending, $0.problem) = (false, error.localizedDescription) }
      throw error
    }
  }

  func bring(link: URL) async {
    let host = link.host()?.lowercased() ?? ""
    // A page rather than a file opens where its media imports from.
    if has(plugin: "reddit"), host == "redd.it" || host == "reddit.com" || host.hasSuffix(".reddit.com") {
      return router.open(.reddit(path: link.path()))
    }
    if has(plugin: "civitai"), let page = CivitaiLink(link.absoluteString) { return open(page) }
    say("Importing…", .working)
    await perform {
      brought = try await send(API.postMediaImportUrl(body: HttpapiImportFormInput(url: link.absoluteString)))
      say("Imported")
    }
  }

  func importClipboard() {
    #if os(iOS)
      let board = UIPasteboard.general
      for provider in board.itemProviders {
        // Asking the clipboard for a picture itself is what brings up Allow Paste.
        if let type = provider.registeredContentTypes(conformingTo: .image).first(where: { $0.preferredFilenameExtension != nil }),
          let data = board.data(forPasteboardType: type.identifier)
        {
          Task { await perform { await bring([try BroughtFile(data, name: "Pasted.\(type.preferredFilenameExtension ?? "png")").url]) } }
          return
        }
        for kind in [UTType.image, .movie] where !provider.registeredContentTypes(conformingTo: kind).isEmpty {
          Task {
            await perform {
              guard let file = try? await BroughtFile(from: provider, as: kind) else {
                throw Refusal("The clipboard couldn't be read. Studio may need Paste from Other Apps allowed in the Settings app.")
              }
              await bring([file.url])
            }
          }
          return
        }
      }
      let link = board.url ?? board.string.flatMap(Self.link)
    #else
      let board = NSPasteboard.general
      if let files = board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL], !files.isEmpty {
        Task { await bring(files) }
        return
      }
      if let image = NSImage(pasteboard: board), let tiff = image.tiffRepresentation,
        let data = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:])
      {
        Task { await perform { await bring([try BroughtFile(data, name: "Pasted.png").url]) } }
        return
      }
      let link = board.string(forType: .string).flatMap(Self.link)
    #endif
    if let link { Task { await bring(link: link) } } else { say("The Clipboard Has No Image or Link") }
  }

  private static func link(_ text: String) -> URL? {
    URL(string: text.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { ["http", "https"].contains($0.scheme) ? $0 : nil }
  }

  @concurrent private nonisolated static func media(in places: [URL]) async -> [URL] {
    func holds(_ file: URL) -> Bool {
      guard let type = (try? file.resourceValues(forKeys: [.contentTypeKey]))?.contentType else { return false }
      return type.conforms(to: .image) || type.conforms(to: .movie) || type.conforms(to: .audio)
    }
    return places.flatMap { place -> [URL] in
      guard place.hasDirectoryPath || (try? place.resourceValues(forKeys: [.isDirectoryKey]))?.isDirectory == true else { return [place] }
      let inside = FileManager.default.enumerator(at: place, includingPropertiesForKeys: [.contentTypeKey], options: .skipsHiddenFiles)
      return (inside?.allObjects as? [URL] ?? []).filter(holds)
    }
  }
}
