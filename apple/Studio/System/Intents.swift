import AppIntents
import Foundation
import StudioKit
import UniformTypeIdentifiers

/// Studio's actions for Siri, Shortcuts and Spotlight.
struct StudioShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: MakeImage(), phrases: ["Make an image in \(.applicationName)", "Make a picture in \(.applicationName)"],
      shortTitle: "Make an Image", systemImageName: "sparkles")
    AppShortcut(
      intent: OpenCreate(), phrases: ["Create in \(.applicationName)", "Open Create in \(.applicationName)"], shortTitle: "Create",
      systemImageName: "plus")
    AppShortcut(
      intent: SearchGallery(), phrases: ["Search \(.applicationName)", "Search my gallery in \(.applicationName)"],
      shortTitle: "Search Gallery", systemImageName: "magnifyingglass")
  }
}

/// The account signed in, whether or not the app has a window open.
private func account() async throws -> StudioAccount {
  guard let session = try await SessionStore().all().first else { throw Refusal("Open Studio and sign in first.") }
  return StudioAccount(session)
}

/// Runs a prompt on Studio's own image model, as Create would on its defaults.
struct MakeImage: AppIntent {
  static let title: LocalizedStringResource = "Make an Image"
  static let description = IntentDescription("Runs a prompt on your Studio's image model. The picture arrives in the gallery.")

  @Parameter(title: "Prompt", inputOptions: String.IntentInputOptions(multiline: true), requestValueDialog: "What should it show?")
  var prompt: String
  @Parameter(title: "Images", default: 1, inclusiveRange: (1, 8)) var count: Int

  static var parameterSummary: some ParameterSummary { Summary("Make \(\.$count) images of \(\.$prompt)") }

  func perform() async throws -> some IntentResult & ProvidesDialog {
    let client = try await account().client
    let models = try await client.send(API.getModels()).data
    let standard = try await client.send(API.getSettingsWork()).imageModel
    let makers = models.filter { $0.capabilities.kind == "image" && $0.unreviewed != true }
    guard let model = makers.first(where: { $0.id == standard }) ?? makers.first(where: { $0.state == "resident" }) ?? makers.first
    else { throw Refusal("This Studio has no image model.") }
    var request = StoreJobInputInput(prompt: prompt)
    request.count = count
    _ = try await client.send(
      API.postJobs(body: HttpapiJobFormInput(kind: "image", model: model.id, provider: .radiance, request: request)))
    return .result(dialog: count == 1 ? "Making your image." : "Making \(count) images.")
  }
}

/// Starts a chat with a message and opens it on the reply.
struct AskChat: AppIntent {
  static let title: LocalizedStringResource = "Ask Chat"
  static let description = IntentDescription("Starts a chat in Studio with your message and opens it on the reply.")
  static let supportedModes: IntentModes = .foreground

  @Parameter(title: "Message", inputOptions: String.IntentInputOptions(multiline: true), requestValueDialog: "What would you like to ask?")
  var message: String

  static var parameterSummary: some ParameterSummary { Summary("Ask Chat \(\.$message)") }

  @MainActor func perform() async throws -> some IntentResult {
    let client = try await account().client
    guard try await client.send(API.getMe()).enabledPlugins.contains("chat") else { throw Refusal("This Studio has no Chat.") }
    // The model last picked, else Studio's own, as a new chat has.
    let models = try await client.send(API.getChatModels())
    let ids = models.data.map(\.["id"].string)
    let picked = try await client.send(API.getPreferences()).chatModel
    guard let model = [picked, models.default].compactMap({ $0 }).first(where: ids.contains) ?? ids.first else {
      throw Refusal("This Studio has no chat model.")
    }
    let servers = (try? await client.send(API.getMcpServers()))?.filter(\.default).map(\.id) ?? []
    let line = message.split(separator: "\n").first.map(String.init) ?? ""
    let chat = try await client.send(API.postChatConversations(body: ChatNewConversationInput(model: model, title: CallWords.clip(line, 80))))
    if !servers.isEmpty { _ = try await client.send(API.putChatConversations(id: chat.id, body: ChatConversationEditInput(servers: servers))) }
    _ = try await client.send(API.postChatConversationsMessages(id: chat.id, body: ChatNewMessageInput(content: message, model: model, timeZone: TimeZone.current.identifier)))
    Inbox.shared.link = URL(string: "studio://chat/\(chat.id)")
    return .result()
  }
}

/// Brings files into the gallery, as Import does.
struct ImportMedia: AppIntent {
  static let title: LocalizedStringResource = "Import to Gallery"
  static let description = IntentDescription("Adds images, videos or sounds to your Studio gallery.")

  @Parameter(title: "Files", supportedContentTypes: [.image, .movie, .audio]) var files: [IntentFile]

  static var parameterSummary: some ParameterSummary { Summary("Import \(\.$files) to the gallery") }

  func perform() async throws -> some IntentResult & ReturnsValue<[ItemEntity]> & ProvidesDialog {
    let client = try await account().client
    let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    var made: [Int] = []
    for (index, file) in files.enumerated() {
      let place = folder.appending(path: "\(index)-\(URL(filePath: file.filename).lastPathComponent)")
      try file.data.write(to: place)
      let result = try await client.send(API.postMediaImport(files: [UploadFile(place, name: file.filename)])).first
      guard let media = result?.media else { throw Refusal(result?.error ?? "\(file.filename) couldn't be imported.") }
      made.append(media.id)
    }
    let items = try await ItemQuery().entities(for: made)
    return .result(value: items, dialog: made.count == 1 ? "Imported to your gallery." : "Imported \(made.count) items to your gallery.")
  }
}

/// Opens the gallery on a search.
@AppIntent(schema: .system.searchInApp)
struct SearchGallery: ShowInAppSearchResultsIntent {
  static let searchScopes: [StringSearchScope] = [.general]

  var criteria: StringSearchCriteria

  @MainActor func perform() async throws -> some IntentResult {
    var link = URLComponents(string: "studio://images")!
    link.queryItems = [URLQueryItem(name: "q", value: criteria.term)]
    Inbox.shared.link = link.url
    return .result()
  }
}

/// Opens one item.
struct OpenItem: OpenIntent {
  static let title: LocalizedStringResource = "Open Item"

  @Parameter(title: "Item") var target: ItemEntity

  @MainActor func perform() async throws -> some IntentResult {
    Inbox.shared.link = URL(string: "studio://\(target.place)/\(target.id)")
    return .result()
  }
}

/// A gallery item, as Shortcuts names and finds it.
struct ItemEntity: AppEntity {
  static let typeDisplayRepresentation: TypeDisplayRepresentation = "Item"
  static let defaultQuery = ItemQuery()

  let id: Int
  let title: String
  let place: String
  let thumb: Data?

  var displayRepresentation: DisplayRepresentation {
    DisplayRepresentation(title: "\(title)", image: thumb.map { DisplayRepresentation.Image(data: $0) })
  }
}

struct ItemQuery: EntityStringQuery {
  func entities(for ids: [Int]) async throws -> [ItemEntity] {
    try await entities(API.getMedia(id: ids.map(String.init), limit: String(max(ids.count, 1))))
  }

  func entities(matching words: String) async throws -> [ItemEntity] { try await entities(API.getMedia(limit: "20", q: words)) }

  func suggestedEntities() async throws -> [ItemEntity] { try await entities(API.getMedia(limit: "12", sort: "newest")) }

  private func entities(_ request: StudioRequest<HttpapiMediaPage>) async throws -> [ItemEntity] {
    let client = try await account().client
    var found: [ItemEntity] = []
    for item in try await client.send(request).items {
      let thumb = item.kind == "audio" ? nil : try? await client.send(API.getMediaThumb(id: String(item.id)))
      found.append(
        ItemEntity(id: item.id, title: item.label, place: item.kind == "video" ? "videos" : item.kind == "audio" ? "audio" : "images", thumb: thumb))
    }
    return found
  }
}
