import QuickLook
import StudioKit
import SwiftUI

/// What a message asks the thread to put over it.
@Observable
final class ThreadSheets {
  var deleting: ChatMessage?
  var deletingItem: Int?
  /// The result to take the keyboard from the message box.
  var focusing: Int?
  /// The picture a character is being made from, then the character, which can stay in the chat.
  var castingFrom: Int?
  var cast: StoreCharacter?
  var regenerating: ChatMessage?
  var selecting: SelectedText?

  struct SelectedText: Identifiable {
    let id = UUID()
    let text: String
  }
}

struct ChatRowView: View, Equatable {
  let row: ChatRow

  nonisolated static func == (a: Self, b: Self) -> Bool { a.row == b.row }

  var body: some View {
    VStack(spacing: 16) {
      if row.startsContext {
        HStack(spacing: 10) {
          VStack { Divider() }
          Text("Earlier messages are outside this model's context").font(.caption).foregroundStyle(.secondary).multilineTextAlignment(.center)
          VStack { Divider() }
        }
      }
      switch row.body {
      case .said(let message): SaidView(message: message)
      case .reply(let reply): ReplyView(reply: reply)
      }
    }
  }
}

/// What the person said, in a bubble; Edit answers it again as a new version.
private struct SaidView: View {
  @Environment(\.chatThread) private var thread
  let message: ChatMessage
  #if os(macOS)
    @Environment(\.accessibilityVoiceOverEnabled) private var speaks
  #endif
  @State private var over = false

  var body: some View {
    VStack(alignment: .trailing, spacing: 4) {
      SentView(message: message, side: 96)
      if let thread, thread.editing == message.id {
        MessageEditor(message: message, thread: thread)
      } else {
        SaidBubble(message: message).contextMenu { SaidMenu(message: message) }
        HStack(spacing: 0) {
          if let versions = message.versions { VersionSteps(versions: versions) }
          if message.content?.isEmpty == false { CopyButton { message.content ?? "" } }
          Group {
            Button("Retry", systemImage: "arrow.clockwise") { Task { await thread?.regenerate(message: message.id) } }
            Button("Edit", systemImage: "pencil") { thread?.editing = message.id }
          }
          .labelStyle(.iconOnly).buttonStyle(MessageButton()).modifier(Locks())
          Menu("Message Menu", systemImage: "ellipsis") { SaidMenu(message: message) }
            .labelStyle(.iconOnly).menuIndicator(.hidden).buttonStyle(MessageButton()).fixedSize()
        }
        #if os(macOS)
          .opacity(over || speaks || (message.versions?.count ?? 0) > 1 ? 1 : 0)
        #endif
      }
    }
    .frame(maxWidth: .infinity, alignment: .trailing)
    .onHover { over = $0 }
  }
}

struct SaidBubble: View {
  let message: ChatMessage

  var body: some View {
    if let text = message.content, !text.isEmpty {
      Text(text)
        #if os(macOS)
          .textSelection(.enabled)
        #endif
        .padding(.horizontal, 14).padding(.vertical, 9)
        .background(.quaternary, in: .rect(cornerRadius: 20))
        #if os(iOS)
          .contentShape(.contextMenuPreview, .rect(cornerRadius: 20))
        #endif
        .padding(.leading, 48)
        .accessibilityLabel("You: \(text)")
    }
  }
}

private struct SaidMenu: View {
  @Environment(\.chatThread) private var thread
  @Environment(ThreadSheets.self) private var sheets
  let message: ChatMessage

  var body: some View {
    if let text = message.content, !text.isEmpty {
      Button("Copy", systemImage: "doc.on.doc") { Clipboard.copy(text) }
      #if os(iOS)
        Button("Select Text…", systemImage: "text.cursor") { sheets.selecting = .init(text: text) }
      #endif
    }
    Section {
      Button("Edit", systemImage: "pencil") { thread?.editing = message.id }
      Button("Retry", systemImage: "arrow.clockwise") { Task { await thread?.regenerate(message: message.id) } }
    }
    .modifier(Locks())
    ForkButton(message: message.id)
    Section { Button("Delete", systemImage: "trash", role: .destructive) { sheets.deleting = message }.modifier(Locks()) }
  }
}

/// Holds what changes a chat still while a reply is written or Studio is away. It alone watches for that, so a
/// reply's start and end draw none of the messages again.
struct Locks: ViewModifier {
  @Environment(\.chatThread) private var thread

  func body(content: Content) -> some View { content.disabled(thread?.locked == true) }
}

private struct ForkButton: View {
  @Environment(\.chatOpener) private var open
  @Environment(\.chatThread) private var thread
  let message: Int

  var body: some View {
    Button("Fork Chat Here", systemImage: "arrow.triangle.branch") {
      Task { if let id = await thread?.fork(at: message) { open?(.chat(id)) } }
    }
    .disabled(thread?.kept == true)
  }
}

private struct MessageEditor: View {
  let message: ChatMessage
  let thread: ChatThread
  @State private var text: String
  @FocusState private var focused: Bool

  init(message: ChatMessage, thread: ChatThread) {
    (self.message, self.thread) = (message, thread)
    _text = State(initialValue: message.content ?? "")
  }

  private var words: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

  var body: some View {
    VStack(alignment: .trailing, spacing: 8) {
      TextField("Edit Message", text: $text, axis: .vertical).textFieldStyle(.plain).lineLimit(1...12).focused($focused)
        .padding(12).background(.quaternary.opacity(0.6), in: .rect(cornerRadius: 16))
      HStack {
        Button("Cancel", role: .cancel) { thread.editing = nil }.keyboardShortcut(.cancelAction)
        AsyncButton("Send") { if await thread.edit(message, to: words) { thread.editing = nil } }
          .prominent().keyboardShortcut(.return, modifiers: .command)
          .disabled(words.isEmpty || text == message.content || thread.running)
      }
      .controlSize(.small)
    }
    .onAppear { focused = true }
  }
}

/// A sent message's pictures, which open in the viewer, and files, which open as they are.
struct SentView: View {
  @Environment(Session.self) private var session
  let message: ChatMessage
  let side: Double
  @State private var file: URL?

  var body: some View {
    if !message.images.isEmpty { PictureRow(ids: message.images, side: side, trailing: true) }
    if !message.files.isEmpty {
      FlowLayout(spacing: 6, trailing: true) {
        ForEach(message.files, id: \.id) { sent in
          AsyncButton { await open(sent) } label: { Label(sent.name, systemImage: "doc.text").lineLimit(1) }
            .buttonStyle(.bordered).buttonBorderShape(.capsule).font(.footnote)
        }
      }
      .quickLookPreview($file)
    }
  }

  private func open(_ sent: ChatFile) async {
    await session.perform {
      let from = try await session.account.client.download(API.getChatFiles(fileId: String(sent.id)))
      let folder = URL.temporaryDirectory.appending(path: UUID().uuidString)
      try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      let named = folder.appending(path: sent.name.replacing("/", with: "-"))
      try FileManager.default.moveItem(at: from, to: named)
      file = named
    }
  }
}

/// "2 of 3" between a message's versions, while it has more than one.
private struct VersionSteps: View {
  @Environment(\.chatThread) private var thread
  let versions: ChatVersions
  @State private var turning = false

  var body: some View {
    if versions.count > 1 {
      HStack(spacing: 0) {
        step("Previous Version", "chevron.left", -1)
        Text("\(versions.index) of \(versions.count)").font(.caption).monospacedDigit().foregroundStyle(.secondary)
        step("Next Version", "chevron.right", 1)
      }
      .disabled(turning).modifier(Locks())
      .accessibilityElement(children: .contain)
      .accessibilityLabel("Versions")
    }
  }

  private func step(_ title: String, _ symbol: String, _ by: Int) -> some View {
    let at = versions.index - 1 + by
    return Button(title, systemImage: symbol) {
      turning = true
      Task {
        await thread?.show(version: versions.ids[at])
        turning = false
      }
    }
    .labelStyle(.iconOnly).buttonStyle(MessageButton())
    .disabled(!versions.ids.indices.contains(at))
  }
}

private struct ReplyView: View {
  @Environment(\.chatThread) private var thread
  let reply: ChatReply?

  var body: some View {
    let writing = reply == nil ? thread?.reply : nil
    let thinking = reply?.thought?.text ?? writing?.thinking ?? ""
    let live = reply?.live ?? writing?.blocks ?? []
    VStack(alignment: .leading, spacing: 10) {
      if !thinking.isEmpty { ThoughtView(text: thinking, seconds: reply?.thought?.seconds ?? writing?.seconds) }
      if !live.isEmpty {
        GrowingMarkdownView(blocks: live, reply: writing)
      } else if let blocks = reply?.blocks, !blocks.isEmpty {
        MarkdownView(blocks: blocks)
          #if os(macOS)
            .textSelection(.enabled)
          #endif
      }
      if let reply {
        ForEach(reply.runs) { CallRunView(run: $0, answerable: reply.answerable) }
        if reply.message.stats?.stopped == true { Text("Stopped").font(.caption).foregroundStyle(.secondary) }
        if reply.ends { ReplyFooter(reply: reply) }
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

/// A reply's reasoning, folded away.
struct ThoughtView: View {
  let text: String
  let seconds: Int?
  @State private var open = false
  @Environment(\.accessibilityReduceMotion) private var still

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      Button { withAnimation(still ? nil : .snappy(duration: 0.2)) { open.toggle() } } label: {
        HStack(spacing: 5) {
          Text(seconds.map { "Thought for \($0) s" } ?? "Thinking…")
          Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).rotationEffect(.degrees(open ? 90 : 0))
        }
        .font(.subheadline).foregroundStyle(.secondary).frame(minHeight: 32).contentShape(.rect)
      }
      .buttonStyle(.plain)
      .accessibilityValue(open ? "Expanded" : "Collapsed")
      if open {
        Unfolded(text: { text }, follows: seconds == nil) { Text(text).font(.footnote).foregroundStyle(.secondary).textSelection(.enabled) }
          .padding(.leading, 12)
          .overlay(alignment: .leading) { Capsule().fill(.quaternary).frame(width: 3) }
      }
    }
  }
}

/// Long words opened in a chat, which scroll by themselves past a part of the screen, with Copy in their corner.
struct Unfolded<Content: View>: View {
  /// What Copy takes.
  let text: () -> String
  /// Keeps to the end as words come, until scrolled up.
  var follows = false
  @ViewBuilder let content: Content

  var body: some View {
    AtMost(height: 320) {
      ScrollView {
        content.frame(maxWidth: .infinity, alignment: .leading).padding(.trailing, 40)
      }
      .scrollBounceBehavior(.basedOnSize)
      .defaultScrollAnchor(follows ? .bottom : .top)
    }
    .frame(minHeight: 36, alignment: .top)
    .overlay(alignment: .topTrailing) { CopyButton(text: text) }
  }
}

/// As tall as its view asks to be, up to a limit.
private struct AtMost: Layout {
  let height: Double

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let size = subviews[0].sizeThatFits(ProposedViewSize(width: proposal.width, height: nil))
    return CGSize(width: size.width, height: min(size.height, height))
  }

  func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
    subviews[0].place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
  }
}

/// Who wrote a finished reply, and what can be done with it.
private struct ReplyFooter: View {
  @Environment(\.dynamicTypeSize) private var type
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(ChatStore.self) private var store
  @Environment(ThreadSheets.self) private var sheets
  @Environment(\.chatThread) private var thread
  let reply: ChatReply

  var body: some View {
    FlowLayout(spacing: 0) {
      if let name = reply.message.stats.flatMap({ store.model($0.model)?.name ?? session.catalogue.model($0.model)?.name }) {
        Text(name).font(.caption).foregroundStyle(.secondary).lineLimit(1).frame(maxWidth: type.isAccessibilitySize ? 300 : 160).fixedSize().padding(.trailing, 8).frame(minHeight: 36)
      }
      CopyButton { thread?.words(ofTurn: reply.message.turn) ?? "" }
      if let versions = reply.versions { VersionSteps(versions: versions) }
      if reply.last {
        Button("Regenerate", systemImage: "arrow.clockwise") { Task { await thread?.regenerate() } }
          .labelStyle(.iconOnly).buttonStyle(MessageButton()).modifier(Locks())
      }
      Group {
        ForkButton(message: reply.message.id)
        Button("Make Images", systemImage: "photo.badge.plus") { makeImages() }.modifier(Locks())
        if let made = reply.made {
          let kind = made.hasVideo ? .video : made.cover.flatMap { store.work.item($0).media }.flatMap { GalleryQuery.Kind(rawValue: $0.kind) } ?? .image
          let query = GalleryQuery(kind: kind, view: .run(id: made.id, name: thread?.title ?? "Chat"))
          if kind != .audio { Button("Review Run", systemImage: "rectangle.stack") { router.open(.review(query)) } }
          Button("Show in Gallery", systemImage: "photo.on.rectangle.angled") { router.open(.gallery(query)) }
        }
      }
      .labelStyle(.iconOnly).buttonStyle(MessageButton())
      Menu("Message Menu", systemImage: "ellipsis") {
        #if os(iOS)
          Button("Select Text…", systemImage: "text.cursor") { sheets.selecting = .init(text: thread?.words(ofTurn: reply.message.turn) ?? "") }
        #endif
        Button("Regenerate With…", systemImage: "arrow.clockwise") { sheets.regenerating = reply.message }.modifier(Locks())
        Section { Button("Delete", systemImage: "trash", role: .destructive) { sheets.deleting = reply.message }.modifier(Locks()) }
        // How fast the model wrote is fleet detail, for administrators only.
        if session.administrator, let stats = reply.message.stats { Section(stats.words) {} }
      }
      .labelStyle(.iconOnly).menuIndicator(.hidden).buttonStyle(MessageButton()).fixedSize()
    }
  }

  private func makeImages() {
    let words = (thread?.words(ofTurn: reply.message.turn) ?? "").prefix(4000)
    let quoted = words.split(separator: "\n", omittingEmptySubsequences: false).map { "> \($0)" }.joined(separator: "\n")
    Task { await thread?.say("Make images from this reply:\n\n\(quoted)") }
  }
}

extension ChatStats {
  /// How the reply was written: only what was measured.
  fileprivate var words: String {
    func took(_ ms: Int) -> String { "\((Double(ms) / 1000).formatted(.number.precision(.fractionLength(1)))) s" }
    let writing = Double(durationMs - (firstTokenMs ?? 0)) / 1000
    var parts: [String] = []
    if outputTokens > 0 { parts.append("\(outputTokens) tokens") }
    if writing > 0, outputTokens > 1 {
      let speed = Double(outputTokens) / writing
      parts.append("\(speed.formatted(.number.precision(.fractionLength(speed < 10 ? 1 : 0)))) tok/s")
    }
    if let firstTokenMs, firstTokenMs > 0 { parts.append("\(took(firstTokenMs)) to first") }
    if let firstAnswerMs, firstAnswerMs > 0 { parts.append("\(took(firstAnswerMs)) to answer") }
    if durationMs > 0 { parts.append(took(durationMs)) }
    return parts.joined(separator: " · ")
  }
}

/// A message waiting for the reply to end; Steer sends it into the reply at its next step.
struct QueuedView: View {
  let message: ChatMessage
  let thread: ChatThread

  var body: some View {
    VStack(alignment: .trailing, spacing: 2) {
      SentView(message: message, side: 64).opacity(0.6)
      SaidBubble(message: message).opacity(0.6)
      HStack(spacing: 14) {
        if message.queue != "steer" {
          AsyncButton("Steer") { await thread.steer(message) }.help("Sends this into the reply at its next step.")
        }
        Button("Remove") { thread.delete(message) }.help("Drops this queued message.")
      }
      .font(.footnote).buttonStyle(.borderless).frame(minHeight: 32)
    }
    .frame(maxWidth: .infinity, alignment: .trailing)
  }
}

/// A failure in one line beside Retry, with what follows folded away.
struct FailedReply: View {
  let error: String
  let retry: () async -> Void

  var body: some View {
    let lines = error.split(separator: "\n", maxSplits: 1)
    VStack(alignment: .leading, spacing: 4) {
      HStack {
        Label(lines.first.map(String.init) ?? "Failed", systemImage: "exclamationmark.circle").foregroundStyle(.red)
        Spacer()
        AsyncButton("Retry", action: retry).buttonStyle(.bordered)
      }
      .font(.subheadline)
      if lines.count > 1 {
        DisclosureGroup("Details") { Text(lines[1]).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading) }
          .font(.footnote).foregroundStyle(.secondary)
      }
    }
  }
}
