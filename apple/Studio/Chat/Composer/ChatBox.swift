import CoreTransferable
import Foundation
import Observation
import PhotosUI
import StudioKit
import SwiftUI
import UniformTypeIdentifiers

/// Something to send with a message: a picture, a file, or text to paste in.
@Observable
final class ChatAttachment: Identifiable {
  enum Content: Equatable {
    /// A picture of Studio's, once it is there.
    case picture(Int?)
    case file(Int?, pdf: Bool)
    case text(String)
  }

  let id = UUID()
  let name: String
  /// The gallery item it came from, whose frame it may be.
  let source: Int?
  fileprivate(set) var content: Content
  /// Shown until the picture is Studio's.
  fileprivate(set) var preview: CGImage?
  /// Why the last send refused it.
  fileprivate(set) var refusal: String?

  init(name: String, content: Content, source: Int? = nil) {
    self.name = name
    self.source = source
    self.content = content
  }

  var arriving: Bool { content == .picture(nil) || content == .file(nil, pdf: true) || content == .file(nil, pdf: false) }
  var picture: Int? { if case .picture(let id) = content { id } else { nil } }
}

/// The message box: what is typed and attached, and a new chat's setup until it is made. Apart from
/// the thread, so typing never touches the messages.
@Observable
final class ChatBox {
  var text = "" { didSet { if text != oldValue, !offering { typed() } } }
  private(set) var attachments: [ChatAttachment] = []
  private(set) var sending = false
  /// Why the last message didn't go, and whether it was to steer.
  private(set) var failure: (message: String, steered: Bool)?
  /// A new chat's setup, as far as it was changed.
  var thinking = ""
  var variety = ""
  var servers: [String]?
  var instructions: String?
  var characters: [Int] = []
  /// What a new chat asks while nothing is typed.
  private(set) var hint = ""

  /// Counts the times something asked for the keyboard.
  private(set) var focusAsked = 0

  @ObservationIgnored weak var thread: ChatThread?
  @ObservationIgnored private unowned let store: ChatStore
  @ObservationIgnored private var offering = false
  @ObservationIgnored private var touched = false
  @ObservationIgnored private var saving: Task<Void, Never>?
  /// The words an answer of the assistant's put here, which another takes the place of.
  @ObservationIgnored private var picked = ""
  @ObservationIgnored private var sendsAtOnce = false

  private var session: Session { store.session }

  init(store: ChatStore) { self.store = store }

  func begin(_ start: ChatStart) {
    characters = start.characters
    hint = start.hint
    attachments = start.pictures.prefix(4).map { ChatAttachment(name: "Image", content: .picture($0)) }
    if let file = start.file { attachments.append(ChatAttachment(name: file.name, content: .text(file.text))) }
    if start.text.isEmpty {
      offer(session.catalogue.preferences?.chatDraft)
    } else {
      fill(start.text)
      touched = true
    }
    sendsAtOnce = start.sends
  }

  /// Sends a chat opened to go at once, when there is a model to answer it.
  func sendIfAsked() {
    guard sendsAtOnce, thread?.model != nil else { return }
    sendsAtOnce = false
    Task { await send() }
  }

  /// Text left unsent on any device, unless something was typed here since.
  func offer(_ unsent: String?) {
    guard !touched else { return }
    let text = store.unsent[thread?.id ?? "new"] ?? unsent ?? ""
    if text != self.text { fill(text) }
  }

  private func fill(_ text: String) {
    offering = true
    self.text = text
    offering = false
  }

  private func typed() {
    touched = true
    guard let id = thread?.id else { return }
    store.unsent.keep(text, for: id)
    saving?.cancel()
    saving = Task {
      guard (try? await Task.sleep(for: .milliseconds(500))) != nil else { return }
      store.unsent.save(id)
    }
  }

  /// Puts an answer in the box to change or send; another takes its place, or follows what was typed.
  func pick(_ answer: String) {
    let blank = text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    text = blank || text == picked ? answer : text.trimmingCharacters(in: .whitespacesAndNewlines) + " " + answer
    picked = text
    focusAsked += 1
  }

  // MARK: Attaching

  /// What the model can read of what is attached; the rest stays, hidden and unsent, for one that can.
  var readable: [ChatAttachment] {
    let model = thread?.model
    return attachments.filter { attachment in
      switch attachment.content {
      case .picture: model?.images == true
      case .file(_, pdf: true): model?.documents == true
      default: true
      }
    }
  }

  var ready: Bool {
    let words = !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    return !sending && thread?.model != nil && thread?.kept != true && !attachments.contains(where: \.arriving) && (words || !readable.isEmpty)
  }

  func remove(_ attachment: ChatAttachment) { attachments.removeAll { $0.id == attachment.id } }
  func remove(item id: Int) { attachments.removeAll { $0.source == id } }

  /// Attaches a gallery item: a picture itself, or a clip's last frame.
  func attach(_ item: StoreMedia) {
    guard item.kind == "video" else {
      attachments.append(ChatAttachment(name: item.title.isEmpty ? "Image" : item.title, content: .picture(item.id), source: item.id))
      return
    }
    let attachment = ChatAttachment(name: item.title.isEmpty ? "Video" : item.title, content: .picture(nil), source: item.id)
    attachments.append(attachment)
    Task {
      let done = await session.perform {
        attachment.content = .picture(try await session.send(API.postReferenceAssetsFromGallery(body: HttpapiReferenceFormInput(mediaId: item.id))).id)
      }
      if !done { remove(attachment) }
    }
  }

  func attach(photos: [PhotosPickerItem]) {
    for photo in photos {
      Task {
        await session.perform {
          guard let file = try await photo.loadTransferable(type: PickedFile.self) else { return }
          await attach(file.url)
        }
      }
    }
  }

  /// Attaches the pictures and files copied.
  func paste() {
    var found: [() throws -> URL] = []
    #if os(iOS)
      let board = UIPasteboard.general
      for (at, provider) in board.itemProviders.enumerated() {
        // Asking the clipboard for the data itself is what brings up Allow Paste.
        // Only a file has a name; words without one belong in the message.
        let kinds = [UTType.image, .pdf] + (provider.suggestedName == nil ? [] : [.text, .json, .xml, .yaml])
        guard let type = kinds.lazy.compactMap({ kind in
          provider.registeredContentTypes(conformingTo: kind).first { $0.preferredFilenameExtension != nil }
        }).first, let data = board.data(forPasteboardType: type.identifier, inItemSet: IndexSet(integer: at))?.first
        else { continue }
        let name = "\(provider.suggestedName ?? "Pasted").\(type.preferredFilenameExtension ?? "png")"
        found.append { try BroughtFile(data, name: name.replacing("/", with: "-")).url }
      }
    #else
      let board = NSPasteboard.general
      if let files = board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL], !files.isEmpty {
        found = files.map { file in { file } }
      } else if let tiff = NSImage(pasteboard: board)?.tiffRepresentation,
        let data = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:])
      {
        found = [{ try BroughtFile(data, name: "Pasted.png").url }]
      }
    #endif
    if found.isEmpty { session.mention("The Clipboard Has No Image or File") }
    for file in found { Task { await session.perform { await attach(try file()) } } }
  }

  func attach(_ dropped: [ChatDrop]) {
    for one in dropped {
      switch one {
      case .file(let file): attach(files: [file])
      case .item(let id):
        Task { await session.perform { attach(try await session.send(API.getMedia(id: id))) } }
      }
    }
  }

  /// Attaches files; one picked from outside the app is read under its own permission.
  func attach(files: [URL]) {
    for file in files { Task { await attach(file) } }
  }

  func attach(_ file: URL) async {
    let name = file.lastPathComponent
    let allowed = file.startAccessingSecurityScopedResource()
    defer { if allowed { file.stopAccessingSecurityScopedResource() } }
    let values = try? file.resourceValues(forKeys: [.contentTypeKey, .fileSizeKey])
    let type = values?.contentType ?? UTType(filenameExtension: file.pathExtension) ?? .data
    let model = thread?.model
    if type.conforms(to: .image) {
      guard model?.images == true else { return refuse("This text model can't read images, so \(name) wasn't attached.") }
      let attachment = ChatAttachment(name: name, content: .picture(nil))
      attachments.append(attachment)
      attachment.preview = await Self.preview(file)
      let done = await session.perform {
        let answer = try await session.send(API.postMediaImport(files: [UploadFile(file)])).first
        guard let media = answer?.media else {
          throw StudioError.refused(status: 0, message: answer?.error.map { "\(name): \($0)" } ?? "\(name) couldn't be uploaded.")
        }
        attachment.content = .picture(media.id)
      }
      if !done { remove(attachment) }
    } else {
      let pdf = type.conforms(to: .pdf)
      if pdf, model?.documents != true { return refuse("This text model can't read PDFs, so \(name) wasn't attached.") }
      if values?.fileSize ?? 0 > 32 << 20 { return refuse("\(name) is over 32 MB, so it wasn't attached.") }
      let attachment = ChatAttachment(name: name, content: .file(nil, pdf: pdf))
      attachments.append(attachment)
      let done = await session.perform {
        attachment.content = .file(try await session.send(API.postChatFiles(name: name, file: file)).id, pdf: pdf)
      }
      if !done { remove(attachment) }
    }
  }

  private func refuse(_ reason: String) { session.problem = reason }

  @concurrent private static func preview(_ file: URL) async -> CGImage? {
    let options = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceThumbnailMaxPixelSize: 160,
      kCGImageSourceCreateThumbnailWithTransform: true] as CFDictionary
    return CGImageSourceCreateWithURL(file as CFURL, nil).flatMap { CGImageSourceCreateThumbnailAtIndex($0, 0, options) }
  }

  // MARK: Sending

  /// Sends the message, starting the chat for its first. A failed send puts everything back.
  func send(steering: Bool = false) async {
    guard ready, let thread, let model = thread.model else { return }
    let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
    let items = readable
    let pasted = items.compactMap { item in if case .text(let text) = item.content { "\n\n```\(item.name)\n\(text)\n```" } else { nil } }
    let was = thread.id
    sending = true
    failure = nil
    picked = ""
    saving?.cancel()
    fill("")
    attachments.removeAll { item in items.contains { $0.id == item.id } }
    store.unsent.keep("", for: was)
    if was == "new" { store.unsent.save(was) }
    store.remember(model: model.id)
    do {
      if thread.isNew { try await start(thread, model: model, words: words) }
      try await thread.send(
        ChatNewMessageInput(
          content: words + pasted.joined(),
          files: items.compactMap { if case .file(let id, _) = $0.content { id } else { nil } },
          images: items.compactMap(\.picture), model: model.id, steer: steering ? true : nil, timeZone: TimeZone.current.identifier))
      if text.isEmpty { store.unsent.save(thread.id) }
    } catch {
      if case StudioError.refused(_, let message, let field?) = error {
        for item in items where (field == "images") == (item.picture != nil) && ["images", "files"].contains(field) { item.refusal = message }
      }
      // What was typed since stays, after what didn't go.
      text = text.isEmpty ? words : "\(words)\n\(text)"
      attachments = items + attachments
      failure = (error.localizedDescription, steering)
    }
    sending = false
  }

  /// Makes the chat and sets it up as it was before it was one.
  private func start(_ thread: ChatThread, model: ChatModel, words: String) async throws {
    let line = words.split(separator: "\n").first.map { $0.trimmingCharacters(in: .whitespaces) } ?? ""
    var made = try await session.send(API.postChatConversations(body: ChatNewConversationInput(model: model.id, title: CallWords.clip(line, 80))))
    let servers = chosenServers
    if !thinking.isEmpty || !variety.isEmpty || !servers.isEmpty || !characters.isEmpty || instructions != nil {
      made = try await session.send(
        API.putChatConversations(
          id: made.id,
          body: ChatConversationEditInput(
            characters: characters.isEmpty ? nil : characters, instructions: instructions, servers: servers.isEmpty ? nil : servers,
            thinking: thinking.isEmpty ? nil : thinking, variety: variety.isEmpty ? nil : variety)))
    }
    thread.adopt(made)
  }

  /// A new chat's servers: those picked, else those ticked for new chats.
  private var chosenServers: [String] { servers ?? store.servers.filter(\.default).map(\.id) }

  // MARK: Setup

  /// How the chat is set up, or how a new one will be.
  var setup: ChatSetup {
    get {
      let model = thread?.model?.id ?? ""
      if let chat = thread?.about {
        return ChatSetup(
          model: model, thinking: chat.thinking ?? "", instructions: chat.instructions ?? "", variety: chat.variety ?? "", servers: chat.servers)
      }
      return ChatSetup(
        model: model, thinking: thinking, instructions: instructions ?? session.catalogue.preferences?.chatInstructions ?? "",
        variety: variety, servers: chosenServers)
    }
    set {
      let old = setup
      if newValue.model != old.model { store.remember(model: newValue.model) }
      guard let chat = thread?.conversation else {
        (thinking, variety) = (newValue.thinking, newValue.variety)
        if newValue.instructions != old.instructions { instructions = newValue.instructions }
        if newValue.servers != old.servers { servers = newValue.servers }
        return
      }
      let change = ChatConversationEditInput(
        instructions: newValue.instructions == old.instructions ? nil : newValue.instructions,
        model: newValue.model == chat.model ? nil : newValue.model, servers: newValue.servers == old.servers ? nil : newValue.servers,
        thinking: newValue.thinking == old.thinking ? nil : newValue.thinking, variety: newValue.variety == old.variety ? nil : newValue.variety)
      store.change(chat, change) {
        ($0.model, $0.thinking, $0.instructions) = (newValue.model, newValue.thinking, newValue.instructions)
        ($0.variety, $0.servers) = (newValue.variety, newValue.servers)
      }
    }
  }

  /// The characters the chat keeps in everything it makes.
  var kept: [Int] {
    get { thread?.about?.characters ?? characters }
    set {
      guard let chat = thread?.conversation else { return characters = newValue }
      store.change(chat, ChatConversationEditInput(characters: newValue)) { $0.characters = newValue }
    }
  }
}

/// A photo as a file of its own, as Photos hands it over.
private nonisolated struct PickedFile: Transferable {
  let url: URL

  static var transferRepresentation: some TransferRepresentation {
    FileRepresentation(importedContentType: .image) { Self(url: try BroughtFile(copying: $0.file).url) }
  }
}

/// What pasting on a chat attaches. Words are the message's own.
nonisolated struct ChatPaste: Transferable {
  let file: URL

  static var transferRepresentation: some TransferRepresentation {
    FileRepresentation(importedContentType: .image) { Self(file: try BroughtFile(copying: $0.file).url) }
    FileRepresentation(importedContentType: .pdf) { Self(file: try BroughtFile(copying: $0.file).url) }
  }
}

/// What can be dropped on a chat: one of Studio's own items, or any file.
nonisolated enum ChatDrop: Transferable {
  case item(Int)
  case file(URL)

  static var transferRepresentation: some TransferRepresentation {
    DataRepresentation(importedContentType: .studioItem) { data in
      guard let id = Int(String(decoding: data, as: UTF8.self)) else { throw CocoaError(.coderInvalidValue) }
      return .item(id)
    }
    FileRepresentation(importedContentType: .item) { .file(try BroughtFile(copying: $0.file).url) }
  }
}
