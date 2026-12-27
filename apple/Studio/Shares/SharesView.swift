import StudioKit
import SwiftUI

/// The chats anyone with their link can read. An item's own links are on its page.
struct SharesView: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router

  @State private var links: [SharesChatLink]?
  @State private var failure: String?
  @State private var revoking: SharesChatLink?

  var body: some View {
    List {
      if let links, !links.isEmpty {
        Section {
          ForEach(links, id: \.chatId) { row($0) }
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
    VStack(alignment: .leading, spacing: 8) {
      Button { router.open(.chat(link.chatId)) } label: {
        VStack(alignment: .leading, spacing: 3) {
          Text(title(link)).font(.body.weight(.medium)).lineLimit(2)
          Text("Shared \(Date(studio: link.createdAt), format: .dateTime.day().month().year().hour().minute())")
            .font(.subheadline).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .disabled(!session.has(plugin: "chat"))
      .accessibilityHint("Opens the chat.")
      ViewThatFits(in: .horizontal) {
        HStack { actions(link) }.labelStyle(.titleAndIcon).fixedSize()
        HStack { actions(link) }.labelStyle(.iconOnly).fixedSize()
      }
      .buttonStyle(.bordered)
    }
    .padding(.vertical, 4)
    .contextMenu { actions(link) }
    .swipeActions { Button("Revoke…", systemImage: "link.badge.minus") { revoking = link }.tint(.red) }
  }

  @ViewBuilder private func actions(_ link: SharesChatLink) -> some View {
    if let url = link.url.flatMap(URL.init) {
      ShareLink("Share", item: url)
      Button("Copy", systemImage: "doc.on.doc") { Pasteboard.copy(url.absoluteString) }
    }
    AsyncButton { await update(link) } label: { Label("Update", systemImage: "arrow.clockwise") }
      .accessibilityHint("Adds what came since.")
    Button("Revoke…", systemImage: "link.badge.minus", role: .destructive) { revoking = link }
  }

  private func load() async {
    do {
      links = try await session.send(API.getSharesChats()).sorted { $0.createdAt > $1.createdAt }
      failure = nil
    } catch is CancellationError {
    } catch {
      failure = error.localizedDescription
    }
  }

  private func update(_ link: SharesChatLink) async {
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
  @State private var revoking: SharesListed?
  @State private var failure: String?

  var body: some View {
    List {
      Section {
        ForEach(links ?? [], id: \.id) { link in
          HStack {
            Text("Made \(Date(studio: link.createdAt).formatted(date: .abbreviated, time: .shortened))")
            Spacer()
            if let url = made[link.id] ?? link.url.flatMap(URL.init) {
              Button("Copy Link", systemImage: "doc.on.doc") { Pasteboard.copy(url.absoluteString) }
              ShareLink(item: url)
            }
            Button("Revoke…", systemImage: "link.badge.minus", role: .destructive) { revoking = link }
          }
          .labelStyle(.iconOnly)
          .buttonStyle(.borderless)
          .swipeActions { Button("Revoke…", systemImage: "link.badge.minus") { revoking = link }.tint(.red) }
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
