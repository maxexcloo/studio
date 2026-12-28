import StudioKit
import SwiftUI

/// Every public link the account has shared, to items, runs and chats, with what each opens.
struct SharesView: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router

  @State private var links: [SharesSharedLink]?
  @State private var failure: String?
  @State private var revoking: SharesSharedLink?

  var body: some View {
    List {
      if let links, !links.isEmpty {
        Section {
          ForEach(links, id: \.id) { row($0) }
        } footer: {
          Text("Anyone with a link can look, without signing in.")
        }
      }
    }
    .overlay {
      if let failure, links == nil {
        LoadFailure(message: failure, retry: load)
      } else if links == nil {
        ProgressView()
      } else if links?.isEmpty == true {
        ContentUnavailableView("No Share Links", systemImage: "link", description: Text("Share an item or a chat from its menu."))
      }
    }
    .navigationTitle("Share Links")
    .task { await load() }
    .refreshable { await load() }
    .onStudioEvent { event in
      switch event {
      case .sharesChatChanged, .sharesCreated, .sharesRevoked, .sharesRunChanged, .chatConversationChanged, .chatConversationDeleted, .reset:
        Task { await load() }
      default: break
      }
    }
    .confirmationDialog("Revoke Link", isPresented: $revoking.presence(), titleVisibility: .visible, presenting: revoking) { link in
      Button("Revoke Link", role: .destructive) { revoke(link) }
    } message: { link in
      Text("The page for \(link.title) goes at once. What it shows stays in Studio.")
    }
  }

  private func row(_ link: SharesSharedLink) -> some View {
    HStack(spacing: 12) {
      Button { Task { await open(link) } } label: {
        HStack(spacing: 12) {
          cover(link)
          VStack(alignment: .leading, spacing: 2) {
            Text(link.title).font(.body.weight(.medium)).lineLimit(2)
            Text("\(kind(link)) · Shared \(when(link.createdAt))").font(.subheadline).foregroundStyle(.secondary)
            if let ends = link.endsAt { Text("Ends \(when(ends))").font(.subheadline).foregroundStyle(.secondary) }
          }
          .frame(maxWidth: .infinity, alignment: .leading)
        }
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .disabled(link.kind == "chat" ? !session.has(plugin: "chat") : link.media.isEmpty)
      .accessibilityHint("Opens what the link shows.")
      Menu("More", systemImage: "ellipsis") { actions(link) }
        .labelStyle(.iconOnly).menuStyle(.button).menuIndicator(.hidden).buttonStyle(.borderless)
        .frame(minWidth: 44, minHeight: 44)
    }
    .contextMenu { actions(link) }
    .swipeActions { Button("Revoke Link…", systemImage: "minus.circle") { revoking = link }.tint(.red) }
  }

  @ViewBuilder private func cover(_ link: SharesSharedLink) -> some View {
    let size = CGSize(width: 44, height: 44)
    if link.mediaKind != "audio", let id = link.media.first {
      MediaImage(id: id, size: size).clipShape(.rect(cornerRadius: 8))
    } else {
      Image(systemName: link.kind == "chat" ? "bubble.left.and.bubble.right" : link.mediaKind == "audio" ? "waveform" : "photo.on.rectangle")
        .foregroundStyle(.secondary).frame(width: size.width, height: size.height)
        .background(.quaternary, in: .rect(cornerRadius: 8))
    }
  }

  private func kind(_ link: SharesSharedLink) -> String {
    link.kind == "item" ? (link.mediaKind ?? "Item").capitalized : link.kind.capitalized
  }

  private func when(_ at: Int) -> String { Date(studio: at).formatted(date: .abbreviated, time: .shortened) }

  @ViewBuilder private func actions(_ link: SharesSharedLink) -> some View {
    if let url = link.url.flatMap(URL.init) {
      ShareLink("Share", item: url)
      Button("Copy Link", systemImage: "doc.on.doc") { Pasteboard.copy(url.absoluteString) }
    }
    if let chat = link.chatId {
      AsyncButton { await update(chat) } label: { Label("Update Link", systemImage: "arrow.clockwise") }
        .accessibilityHint("Adds what came since.")
    }
    Button("Revoke Link…", systemImage: "minus.circle", role: .destructive) { revoking = link }
  }

  private func open(_ link: SharesSharedLink) async {
    if let chat = link.chatId { return router.open(.chat(chat)) }
    guard let first = link.media.first else { return }
    guard link.kind == "run" else { return router.open(.item(ItemRoute(id: first))) }
    await session.perform {
      let item = try await session.send(API.getMedia(id: first))
      var query = GalleryQuery()
      query.kind = GalleryQuery.Kind(rawValue: item.kind) ?? .image
      guard let run = item.setId else { return router.open(.item(ItemRoute(id: first, ids: link.media))) }
      query.view = .run(id: run, name: link.title)
      router.open(.gallery(query))
    }
  }

  private func load() async {
    do {
      links = try await session.send(API.getSharesLinks())
      failure = nil
    } catch is CancellationError {
    } catch {
      failure = error.localizedDescription
    }
  }

  private func update(_ chat: String) async {
    await session.perform { _ = try await session.send(API.postSharesChats(chat: chat)) }
    await load()
  }

  private func revoke(_ link: SharesSharedLink) {
    let before = links
    withAnimation { links?.removeAll { $0.id == link.id } }
    Task {
      if await !session.perform({ _ = try await session.send(API.deleteSharesLinks(link: link.id)) }) { links = before }
    }
  }
}

/// An item's public links, each revocable.
struct ItemLinksView: View {
  @Environment(Session.self) private var session
  let id: Int

  @State private var links: [SharesListed]?
  /// Addresses Studio told once, as a link was made.
  @State private var made: [String: URL] = [:]
  @State private var revoking: SharesListed?
  @State private var failure: String?

  var body: some View {
    List {
      Section {
        ForEach(links ?? [], id: \.id) { link in
          VStack(alignment: .leading, spacing: 8) {
            Text("Made \(Date(studio: link.createdAt).formatted(date: .abbreviated, time: .shortened))")
            RowActions {
              if let url = made[link.id] ?? link.url.flatMap(URL.init) {
                ShareLink("Share", item: url)
                Button("Copy Link", systemImage: "doc.on.doc") { Pasteboard.copy(url.absoluteString) }
              }
              Button("Revoke Link…", systemImage: "minus.circle", role: .destructive) { revoking = link }
            }
          }
          .padding(.vertical, 4)
          .swipeActions { Button("Revoke Link…", systemImage: "minus.circle") { revoking = link }.tint(.red) }
        }
        AsyncButton { await make() } label: { Label("New Link", systemImage: "plus") }
      } footer: {
        Text("Anyone with a link can see this item without signing in.")
      }
    }
    .overlay {
      if let failure, links == nil { LoadFailure(message: failure, retry: load) } else if links == nil { ProgressView() }
    }
    .navigationTitle("Share Links")
    .confirmationDialog("Revoke Link", isPresented: $revoking.presence(), titleVisibility: .visible, presenting: revoking) { link in
      Button("Revoke Link", role: .destructive) { revoke(link) }
    } message: { _ in
      Text("Its page goes at once. The item itself stays.")
    }
    .task { await load() }
    .onStudioEvent { event in
      switch event {
      case .sharesCreated(let change) where change.mediaId == id: Task { await load() }
      case .sharesRevoked(let change) where change.mediaId == id: withAnimation { links?.removeAll { $0.id == change.id } }
      case .reset: Task { await load() }
      default: break
      }
    }
  }

  private func load() async {
    do {
      links = try await session.send(API.getSharesMedia(id: id)).sorted { $0.createdAt > $1.createdAt }
      failure = nil
    } catch is CancellationError {
    } catch {
      failure = error.localizedDescription
    }
  }

  private func make() async {
    await session.perform {
      let link = try await session.send(API.postSharesMedia(id: id))
      made[link.id] = URL(string: link.url)
      links = try await session.send(API.getSharesMedia(id: id)).sorted { $0.createdAt > $1.createdAt }
    }
  }

  private func revoke(_ link: SharesListed) {
    let before = links
    withAnimation { links?.removeAll { $0.id == link.id } }
    Task {
      if await !session.perform({ _ = try await session.send(API.deleteSharesMedia(id: id, share: link.id)) }) { links = before }
    }
  }
}
