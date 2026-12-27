import StudioKit
import SwiftUI

/// The chats anyone with their link can read. An item's own links are on its page.
struct SharesView: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router

  @State private var links: [SharesChatLink]?
  @State private var failure: String?
  @State private var revoking: SharesChatLink?
  @State private var updating: String?

  var body: some View {
    List {
      if let links, !links.isEmpty {
        Section {
          ForEach(links.sorted { $0.createdAt > $1.createdAt }, id: \.chatId) { row($0) }
        } header: {
          Text("Shared Chats")
        } footer: {
          Text("Anyone with a link can read its chat as it was when shared or last updated, without signing in.")
        }
      }
    }
    .overlay {
      if let failure, links == nil {
        LoadFailure(message: failure, retry: load)
      } else if links == nil {
        ProgressView()
      } else if links?.isEmpty == true {
        ContentUnavailableView(
          "No Shared Chats", systemImage: "link",
          description: Text("Share a chat from its menu. An item's own links are listed from the item."))
      }
    }
    .navigationTitle("Share Links")
    .task { await load() }
    .refreshable { await load() }
    .onStudioEvent { event in
      switch event {
      case .sharesChatChanged, .chatConversationChanged, .chatConversationDeleted, .reset: Task { await load() }
      default: break
      }
    }
    .confirmationDialog("Revoke Link", isPresented: $revoking.presence(), titleVisibility: .visible, presenting: revoking) { link in
      Button("Revoke Link", role: .destructive) { revoke(link) }
    } message: { link in
      Text("The page for \(title(link)) goes at once. The chat itself stays.")
    }
  }

  private func title(_ link: SharesChatLink) -> String { link.title.isEmpty ? "New Chat" : link.title }

  private func row(_ link: SharesChatLink) -> some View {
    HStack(spacing: 12) {
      VStack(alignment: .leading, spacing: 3) {
        Text(title(link)).font(.body.weight(.medium)).lineLimit(2)
        Text("Shared \(Date(studio: link.createdAt).formatted(date: .abbreviated, time: .shortened))")
          .font(.subheadline).foregroundStyle(.secondary)
      }
      Spacer(minLength: 0)
      if updating == link.chatId { ProgressView().controlSize(.small) }
      if let url = link.url.flatMap(URL.init) {
        ShareLink(item: url) { Image(systemName: "square.and.arrow.up") }
          .buttonStyle(.borderless)
          .accessibilityLabel("Share \(title(link))")
      }
      Menu("\(title(link)) Actions", systemImage: "ellipsis") { actions(link) }
        .labelStyle(.iconOnly)
        .menuIndicator(.hidden)
        .buttonStyle(.borderless)
        .fixedSize()
    }
    .contextMenu { actions(link) }
    .swipeActions { Button("Revoke", systemImage: "link.badge.minus", role: .destructive) { revoke(link) } }
  }

  @ViewBuilder private func actions(_ link: SharesChatLink) -> some View {
    Section {
      if let url = link.url { Button("Copy Public Link", systemImage: "doc.on.doc") { Pasteboard.copy(url) } }
      if session.has(plugin: "chat") {
        Button("Open Chat", systemImage: "bubble.left.and.bubble.right") { router.open(.chat(link.chatId)) }
      }
      Button("Update Link", systemImage: "arrow.clockwise") { Task { await update(link) } }
        .accessibilityHint("Adds what came since.")
    }
    Section { Button("Revoke Link…", systemImage: "link.badge.minus", role: .destructive) { revoking = link } }
  }

  private func load() async {
    do {
      links = try await session.send(API.getSharesChats())
      failure = nil
    } catch is CancellationError {
    } catch {
      failure = error.localizedDescription
    }
  }

  private func update(_ link: SharesChatLink) async {
    updating = link.chatId
    defer { updating = nil }
    await session.perform {
      let next = try await session.send(API.postSharesChats(chat: link.chatId))
      if let at = links?.firstIndex(where: { $0.chatId == link.chatId }) { links?[at] = next }
    }
  }

  private func revoke(_ link: SharesChatLink) {
    let before = links
    withAnimation { links?.removeAll { $0.chatId == link.chatId } }
    Task {
      if await !session.perform({ _ = try await session.send(API.deleteSharesChats(chat: link.chatId)) }) { links = before }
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
  @State private var failure: String?

  var body: some View {
    List {
      Section {
        ForEach((links ?? []).sorted { $0.createdAt > $1.createdAt }, id: \.id) { link in
          HStack {
            Text("Made \(Date(studio: link.createdAt).formatted(date: .abbreviated, time: .shortened))")
            Spacer()
            if let url = made[link.id] ?? link.url.flatMap(URL.init) {
              Button("Copy Link", systemImage: "doc.on.doc") { Pasteboard.copy(url.absoluteString) }
              ShareLink(item: url)
            }
            Button("Revoke", systemImage: "link.badge.minus", role: .destructive) { revoke(link) }
          }
          .labelStyle(.iconOnly)
          .buttonStyle(.borderless)
          .swipeActions { Button("Revoke", systemImage: "link.badge.minus", role: .destructive) { revoke(link) } }
        }
        AsyncButton { await make() } label: { Label("New Link", systemImage: "plus") }
      } footer: {
        Text("Anyone with a link can see this item without signing in.")
      }
    }
    .overlay {
      if let failure, links == nil { LoadFailure(message: failure, retry: load) } else if links == nil { ProgressView() }
    }
    .navigationTitle("Links")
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
      links = try await session.send(API.getSharesMedia(id: id))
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
      links = try await session.send(API.getSharesMedia(id: id))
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
