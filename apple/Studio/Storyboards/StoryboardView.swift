import StudioKit
import SwiftUI

/// One storyboard: its brief and its shots in playing order, to write, edit and rearrange.
struct StoryboardView: View {
  private enum Editing: Identifiable {
    case storyboard, new
    case shot(StoryboardShot)

    var id: Int {
      switch self {
      case .storyboard: -1
      case .new: -2
      case .shot(let shot): shot.id
      }
    }
  }

  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.dismiss) private var dismiss

  let id: Int

  @State private var storyboard: StoryboardStoryboard?
  @State private var gone = false
  @State private var failure: String?
  @State private var editing: Editing?
  @State private var asking = false
  @State private var sending = false
  @State private var deleting = false
  @State private var dropping: StoryboardShot?
  @State private var whole = false
  /// The last change sent, which the next waits for, and how many there are.
  @State private var changing: (last: Task<Void, Never>?, count: Int) = (nil, 0)

  /// Its write goes on wherever it was asked for, so Studio says whether one is under way.
  private var writing: Bool { sending || storyboard?.writing == true }

  var body: some View {
    Group {
      if let storyboard { list(storyboard) } else { placeholder }
    }
    .navigationTitle(storyboard.map { storyboardName($0.title, $0.brief) } ?? "Storyboard")
    .navigationSubtitle(storyboard.map { storyboardLength($0.shots.count, $0.shots.reduce(0) { $0 + $1.seconds }) } ?? "")
    #if os(iOS)
      .navigationBarTitleDisplayMode(.inline)
    #endif
    .toolbar { if let storyboard { toolbar(storyboard) } }
    .sheet(item: $editing) { editing in
      switch editing {
      case .storyboard: StoryboardForm(editing: storyboard, delete: { deleting = true }) { show($0) }
      case .new: ShotForm(storyboard: id) { show($0) }
      case .shot(let shot): ShotForm(storyboard: id, editing: shot, delete: { dropping = shot }) { show($0) }
      }
    }
    .sheet(isPresented: $asking) { WriteShots(replacing: storyboard?.shots.count ?? 0) { count in Task { await write(count) } } }
    .confirmationDialog("Delete Storyboard", isPresented: $deleting, titleVisibility: .visible) {
      Button("Delete", role: .destructive) { Task { await delete() } }
    } message: {
      if let storyboard { Text("\(storyboardName(storyboard.title, storyboard.brief)) and its shots are deleted for good.") }
    }
    .confirmationDialog("Delete Shot", isPresented: $dropping.presence(), titleVisibility: .visible, presenting: dropping) { shot in
      Button("Delete", role: .destructive) { drop(shot) }
    } message: { _ in
      Text("The shot is deleted for good; the others stay as they are.")
    }
    .task { await load() }
    .onStudioEvent { event in
      switch event {
      case .storyboardChanged(let change): if change.id == id { Task { await load() } }
      case .characterSaved, .characterDeleted, .reset: Task { await load() }
      default: break
      }
    }
  }

  @ViewBuilder private var placeholder: some View {
    if gone {
      ContentUnavailableView("Storyboard Not Found", systemImage: "rectangle.3.group")
    } else if let failure {
      LoadFailure(message: failure, retry: load)
    } else {
      ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
    }
  }

  private func list(_ storyboard: StoryboardStoryboard) -> some View {
    List {
      if !storyboard.brief.isEmpty || !storyboard.characters.isEmpty {
        Section {
          if !storyboard.brief.isEmpty {
            Text(storyboard.brief)
              .lineLimit(whole ? nil : 4)
              .contentShape(.rect)
              .onTapGesture { withAnimation(.snappy) { whole.toggle() } }
          }
          if !storyboard.characters.isEmpty {
            Label(names(storyboard.characters), systemImage: "person.2").foregroundStyle(.secondary)
          }
        }
      }
      Section {
        if writing {
          HStack(spacing: 10) {
            ProgressView()
            Text("Writing Shots").foregroundStyle(.secondary)
          }
          .frame(maxWidth: .infinity, minHeight: 80)
        } else {
          ForEach(Array(storyboard.shots.enumerated()), id: \.element.id) { at, shot in row(shot, at: at) }
            .onMove { move(storyboard, $0, $1) }
          Button("New Shot", systemImage: "plus") { editing = .new }.keyboardShortcut("n", modifiers: [.command, .option])
        }
      } header: {
        Text("Shots")
      } footer: {
        if session.catalogue.writes, storyboard.brief.isEmpty { Text("Add a brief, and Studio can write the shots from it.") }
      }
    }
    #if os(iOS)
      .listStyle(.insetGrouped)
      .frame(maxWidth: 820)
      .frame(maxWidth: .infinity)
      .background(Color(.systemGroupedBackground))
    #endif
    .accessibilityIdentifier("shots")
  }

  private func row(_ shot: StoryboardShot, at: Int) -> some View {
    Button { editing = .shot(shot) } label: {
      HStack(alignment: .firstTextBaseline, spacing: 12) {
        Text(at + 1, format: .number).monospacedDigit().foregroundStyle(.secondary).frame(minWidth: 20, alignment: .trailing)
        VStack(alignment: .leading, spacing: 2) {
          Text(shot.prompt).lineLimit(3)
          Text(facts(shot)).font(.footnote).foregroundStyle(.secondary).lineLimit(2)
        }
        Spacer(minLength: 0)
      }
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .swipeActions { Button("Delete", systemImage: "trash") { dropping = shot }.tint(.red) }
    .contextMenu { Button("Delete", systemImage: "trash", role: .destructive) { dropping = shot } }
    .accessibilityActions {
      if at > 0 { Button("Move Up") { move(storyboard, [at], at - 1) } }
      if at + 1 < storyboard?.shots.count ?? 0 { Button("Move Down") { move(storyboard, [at], at + 2) } }
    }
  }

  private func facts(_ shot: StoryboardShot) -> String {
    [Duration.seconds(shot.seconds).formatted(.time(pattern: .minuteSecond)), shot.camera, names(shot.characters)]
      .filter { !$0.isEmpty }.joined(separator: " · ")
  }

  private func names(_ people: [StoryboardPerson]) -> String { people.map(\.name).joined(separator: ", ") }

  @ToolbarContentBuilder private func toolbar(_ storyboard: StoryboardStoryboard) -> some ToolbarContent {
    if session.catalogue.writes {
      ToolbarItem(placement: .primaryAction) {
        Button("Write…", systemImage: "sparkles") { asking = true }
          .disabled(writing || storyboard.brief.isEmpty)
          .help(storyboard.brief.isEmpty ? "Add a Brief to Write From" : "Write the Shots From the Brief")
      }
    }
    ToolbarItemGroup(placement: .primaryAction) {
      if session.has(plugin: "chat") {
        Button("Chat About This", systemImage: "bubble.left") { chat(storyboard) }.help("Chat About This")
      }
      Button("Edit…", systemImage: "pencil") { editing = .storyboard }.help("Edit Storyboard")
    }
  }

  // MARK: Changing

  private func show(_ next: StoryboardStoryboard) {
    if next != storyboard { withAnimation(storyboard == nil ? nil : .default) { storyboard = next } }
  }

  private func load() async {
    do {
      let changes = changing
      await changes.last?.value
      let next = try await session.send(API.getStoryboardStoryboards(id: id))
      // One read while something was changed would undo it.
      if changing.count == changes.count { show(next) }
      failure = nil
    } catch is CancellationError {
    } catch StudioError.refused(404, _, _) {
      (gone, storyboard) = (true, nil)
    } catch {
      failure = error.localizedDescription
    }
  }

  /// Shows a change at once and sends it after those before it, whose answers would undo it. One refused goes back.
  private func change(_ next: StoryboardStoryboard, _ send: @escaping () async throws -> StoryboardStoryboard) {
    let earlier = changing.last
    let place = changing.count + 1
    show(next)
    changing = (
      Task {
        await earlier?.value
        var answer: StoryboardStoryboard?
        let sent = await session.perform { answer = try await send() }
        guard changing.count == place else { return }
        changing.last = nil
        if sent, let answer { show(answer) } else { await load() }
      }, place
    )
  }

  private func move(_ storyboard: StoryboardStoryboard?, _ from: IndexSet, _ to: Int) {
    guard var next = storyboard else { return }
    next.shots.move(fromOffsets: from, toOffset: to)
    let body = StoryboardOrderFormInput(shots: next.shots.map(\.id))
    change(next) { try await session.send(API.putStoryboardStoryboardsOrder(id: id, body: body)) }
  }

  private func write(_ count: Int) async {
    sending = true
    let body = StoryboardWriteFormInput(count: count, replace: storyboard?.shots.isEmpty == false)
    await session.perform { show(try await session.send(API.postStoryboardStoryboardsWrite(id: id, body: body))) }
    sending = false
  }

  private func drop(_ shot: StoryboardShot) {
    guard var next = storyboard else { return }
    next.shots.removeAll { $0.id == shot.id }
    change(next) { try await session.send(API.deleteStoryboardStoryboardsShots(id: id, shot: shot.id)) }
  }

  private func delete() async {
    if await session.perform({ _ = try await session.send(API.deleteStoryboardStoryboards(id: id)) }) { dismiss() }
  }

  private func chat(_ storyboard: StoryboardStoryboard) {
    struct File: Encodable {
      let storyboard: Int
      let title: String
      let brief: String
      let shots: [StoryboardShot]
    }
    let file = File(storyboard: storyboard.id, title: storyboard.title, brief: storyboard.brief, shots: storyboard.shots)
    guard let text = try? String(decoding: JSONEncoder().encode(file), as: UTF8.self) else { return }
    router.open(.newChat(ChatStart(hint: "What should change in this storyboard?", file: (storyboardName(storyboard.title, storyboard.brief), text))))
  }
}
