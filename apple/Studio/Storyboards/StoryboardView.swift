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
  @Environment(\.horizontalSizeClass) private var sizeClass

  let id: Int

  @State private var storyboard: StoryboardStoryboard?
  /// It as Studio last gave it, shown once no change made here is on its way.
  @State private var known: StoryboardStoryboard?
  @State private var pending = 0
  @State private var changing: Task<Void, Never>?
  @State private var gone = false
  @State private var failure: String?
  @State private var editing: Editing?
  @State private var asking = false
  @State private var sending = false
  @State private var deleting = false
  @State private var dropping: StoryboardShot?
  @State private var whole = false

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
    .menuBar { storyboard.map(rows) ?? [] }
    .sheet(item: $editing) { editing in
      switch editing {
      case .storyboard: StoryboardForm(editing: storyboard, delete: { deleting = true }) { answered($0) }
      case .new: ShotForm(storyboard: id) { answered($0) }
      case .shot(let shot): ShotForm(storyboard: id, editing: shot, delete: { dropping = shot }) { answered($0) }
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
    HStack(alignment: .firstTextBaseline, spacing: 12) {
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
      .accessibilityActions {
        if at > 0 { Button("Move Up") { move(storyboard, [at], at - 1) } }
        if at + 1 < storyboard?.shots.count ?? 0 { Button("Move Down") { move(storyboard, [at], at + 2) } }
      }
      Button("Delete", systemImage: "trash") { dropping = shot }
        .labelStyle(.iconOnly).buttonStyle(.borderless).foregroundStyle(.secondary)
        .accessibilityLabel("Delete Shot \(at + 1)").help("Delete Shot")
    }
    .swipeActions { Button("Delete", systemImage: "trash") { dropping = shot }.tint(.red) }
    .contextMenu { Button("Delete", systemImage: "trash", role: .destructive) { dropping = shot } }
  }

  private func facts(_ shot: StoryboardShot) -> String {
    [Duration.seconds(shot.seconds).formatted(.time(pattern: .minuteSecond)), shot.camera, names(shot.characters)]
      .filter { !$0.isEmpty }.joined(separator: " · ")
  }

  private func names(_ people: [StoryboardPerson]) -> String { people.map(\.name).joined(separator: ", ") }

  private func rows(_ storyboard: StoryboardStoryboard) -> [MenuGroup] {
    var making: [MenuRow] = [.button("New Shot…", "plus") { editing = .new }]
    if session.catalogue.writes, !writing, !storyboard.brief.isEmpty { making.append(.button("Write Shots…", "sparkles") { asking = true }) }
    if session.has(plugin: "chat") { making.append(.button("Chat About This", "bubble.left") { chat(storyboard) }) }
    return [
      MenuGroup(rows: making), MenuGroup(rows: [.button("Edit Storyboard…", "pencil") { editing = .storyboard }]),
      MenuGroup(rows: [.button("Delete Storyboard…", "trash", destructive: true) { deleting = true }]),
    ]
  }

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
      if sizeClass != .compact { Button("Delete…", systemImage: "trash") { deleting = true }.help("Delete Storyboard") }
    }
  }

  // MARK: Changing

  private func show(_ next: StoryboardStoryboard) {
    if next != storyboard { withAnimation(storyboard == nil ? nil : .default) { storyboard = next } }
  }

  private func load() async {
    do {
      answered(try await session.send(API.getStoryboardStoryboards(id: id)))
      failure = nil
    } catch is CancellationError {
    } catch StudioError.refused(404, _, _) {
      (gone, storyboard) = (true, nil)
    } catch {
      failure = error.localizedDescription
    }
  }

  private func answered(_ next: StoryboardStoryboard) {
    known = next
    if pending == 0 { show(next) }
  }

  /// Shows a change at once and sends it after any before it; once all are answered, what Studio has shows.
  private func change(_ next: StoryboardStoryboard, _ send: @escaping () async throws -> StoryboardStoryboard) {
    show(next)
    pending += 1
    let before = changing
    changing = Task {
      await before?.value
      await session.perform { answered(try await send()) }
      pending -= 1
      if pending == 0, let known { show(known) }
    }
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
    await session.perform { answered(try await session.send(API.postStoryboardStoryboardsWrite(id: id, body: body))) }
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
