import StudioKit
import SwiftUI

/// A reply's calls in order: what makes something as a card, the rest as quiet lines that open.
struct CallRunView: View {
  let run: CallRun
  let answerable: Bool

  var body: some View {
    if run.calls.count > 1 {
      CallFold(
        state: run.calls.contains { !$0.done } ? .busy : run.calls.contains { $0.outcome.error != nil } ? .failed : .done,
        title: run.calls[0].title, detail: run.context, badge: "×\(run.calls.count)"
      ) {
        ForEach(run.calls) { CallView(call: $0, answerable: answerable) }
      }
    } else {
      CallView(call: run.calls[0], answerable: answerable)
    }
  }
}

private struct CallView: View {
  let call: ChatCall
  let answerable: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      switch call.shape {
      case .makes: MadeCard(call: call)
      case .looks: LookedCall(call: call)
      case .held: HeldCall(call: call, answerable: answerable)
      case .asks(let question, let choices): AskedQuestion(question: question, choices: answerable ? choices : [])
      case .plan(let steps): PlanView(steps: steps)
      }
      CallLinks(links: call.links)
    }
  }
}

/// A call under its name: how it went, what it was about, and what it found once opened.
struct CallFold<Content: View>: View {
  enum State { case busy, failed, done }

  let state: State
  let title: String
  var detail = ""
  var badge = ""
  @ViewBuilder let content: Content
  @SwiftUI.State private var open = false
  @Environment(\.accessibilityReduceMotion) private var still

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      Button { withAnimation(still ? nil : .snappy(duration: 0.2)) { open.toggle() } } label: {
        HStack(spacing: 7) {
          mark.frame(width: 16)
          Text(title).layoutPriority(1)
          if !detail.isEmpty { Text(detail).foregroundStyle(state == .failed ? AnyShapeStyle(.red) : AnyShapeStyle(.secondary)) }
          if !badge.isEmpty { Text(badge).monospacedDigit().foregroundStyle(.tertiary).layoutPriority(1) }
          Image(systemName: "chevron.right").font(.caption2.weight(.semibold)).foregroundStyle(.tertiary)
            .rotationEffect(.degrees(open ? 90 : 0))
        }
        .lineLimit(1)
        .font(.subheadline)
        .foregroundStyle(.secondary)
        .frame(minHeight: 32)
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .accessibilityValue(open ? "Expanded" : "Collapsed")
      if open {
        VStack(alignment: .leading, spacing: 8) { content }.padding(.leading, 23)
      }
    }
  }

  @ViewBuilder private var mark: some View {
    switch state {
    case .busy: ProgressView().controlSize(.mini)
    case .failed: Image(systemName: "exclamationmark.circle").foregroundStyle(.red)
    case .done: Image(systemName: "sparkles")
    }
  }
}

/// A call that looked something up or changed it.
private struct LookedCall: View {
  @Environment(ChatStore.self) private var store
  @Environment(\.chatThread) private var thread
  let call: ChatCall

  var body: some View {
    let found = call.outcome.items
    CallFold(
      state: !call.done ? .busy : call.outcome.error != nil ? .failed : .done, title: call.title,
      detail: call.outcome.error ?? call.info.context,
      badge: found.isEmpty ? call.info.badge : "\(found.count)\(call.outcome.more ? "+" : "") \(found.count == 1 ? "Item" : "Items")"
    ) {
      if let error = call.outcome.error { Text(error).font(.footnote).foregroundStyle(.red) }
      if !call.asked.isEmpty { Text(call.asked).font(.footnote).foregroundStyle(.secondary) }
      if found.isEmpty {
        CallDetails(info: call.info)
      } else {
        PictureRow(ids: found.map(\.id), side: 64)
      }
    }
    if call.lost, let thread, !thread.results.isEmpty { PictureRow(ids: thread.results, side: 120) }
  }
}

private struct CallDetails: View {
  let info: CallInfo
  @State private var all = false

  var body: some View {
    if !info.lines.isEmpty || !info.rows.isEmpty {
      Unfolded(text: { info.copyText }) { details }
    }
  }

  private var details: some View {
    let rows = all ? info.rows[...] : info.rows.prefix(8)
    return VStack(alignment: .leading, spacing: 10) {
      if !info.lines.isEmpty {
        Grid(alignment: .topLeading, horizontalSpacing: 12, verticalSpacing: 4) {
          ForEach(Array(info.lines.enumerated()), id: \.offset) { _, line in
            GridRow {
              Text(line.name).foregroundStyle(.secondary)
              Text(line.value)
            }
          }
        }
      }
      ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
        VStack(alignment: .leading, spacing: 3) {
          FlowLayout(spacing: 5) {
            Text(row.title).fontWeight(.medium)
            ForEach(row.badges, id: \.self) { Tag(text: $0) }
          }
          if !row.detail.isEmpty { Text(row.detail).foregroundStyle(.secondary).lineLimit(2) }
        }
      }
      if info.rows.count > 8 {
        Button(all ? "Show Less" : "Show \(info.rows.count - 8) More") { all.toggle() }
      }
    }
    .font(.footnote)
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

/// A small word in a capsule.
struct Tag: View {
  let text: String

  var body: some View {
    Text(text).font(.caption2).lineLimit(1).padding(.horizontal, 7).padding(.vertical, 2).background(.quaternary, in: .capsule)
  }
}

/// A question the assistant asked; an answer goes in the box, to change or send.
private struct AskedQuestion: View {
  @Environment(\.chatThread) private var thread
  let question: [MarkdownBlock]
  let choices: [String]

  var body: some View {
    MarkdownView(blocks: question)
    if !choices.isEmpty {
      FlowLayout(spacing: 8) {
        ForEach(choices, id: \.self) { choice in
          Button(choice) { thread?.box.pick(choice) }
            .buttonStyle(.bordered).buttonBorderShape(.roundedRectangle(radius: 16)).multilineTextAlignment(.leading)
        }
      }
      .disabled(thread?.kept == true)
    }
  }
}

private struct PlanView: View {
  let steps: [ChatCall.Step]

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      ForEach(Array(steps.enumerated()), id: \.offset) { _, step in
        Label {
          Text(step.words).foregroundStyle(step.done ? .secondary : .primary)
        } icon: {
          Image(systemName: step.done ? "checkmark.circle.fill" : "circle").foregroundStyle(step.done ? AnyShapeStyle(.tint) : AnyShapeStyle(.tertiary))
        }
        .font(.subheadline)
        .accessibilityElement(children: .combine)
        .accessibilityValue(step.done ? "Done" : "To Do")
      }
    }
  }
}

/// A call that waits for the person to allow it.
private struct HeldCall: View {
  @Environment(\.chatThread) private var thread
  let call: ChatCall
  let answerable: Bool
  @State private var busy = false

  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      Text(call.title).font(.subheadline.weight(.medium))
      let line = CallWords.line(call.arguments)
      if !line.isEmpty { Text(line).font(.footnote).foregroundStyle(.secondary) }
      if answerable, let thread {
        FlowLayout(spacing: 8) {
          Button("Allow") { answer { await thread.allow(call, always: false) } }.prominent()
          if call.name.contains("__") {
            Button("Always Allow") { answer { await thread.allow(call, always: true) } }.buttonStyle(.bordered)
          }
          Button("Don't Allow") { answer { await thread.say("Don't Allow") } }.buttonStyle(.bordered)
        }
        .disabled(busy || thread.kept)
      }
    }
    .callCard()
  }

  private func answer(_ send: @escaping () async -> Bool) {
    busy = true
    Task { busy = await send() }
  }
}

/// What a call's result names, to open where it lives; none whose plugin is off.
private struct CallLinks: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  let links: [CallLink]

  var body: some View {
    let offered = links.compactMap { link in route(link.place).map { (link, $0) } }.filter { session.offers($0.1) }
    if !offered.isEmpty {
      FlowLayout(spacing: 8) {
        ForEach(offered, id: \.0.id) { link, route in
          Button(link.label) { router.open(route) }.buttonStyle(.bordered).buttonBorderShape(.capsule).lineLimit(1)
        }
      }
      .controlSize(.small)
    }
  }

  private func route(_ place: CallLink.Place) -> Route? {
    switch place {
    case .comparison(let id): .comparison(id)
    case .storyboard(let id): .storyboard(id)
    case .project(let id): .dreamProject(id)
    case .character(let id): .character(id)
    case .collection(let id, let name): .gallery(GalleryQuery(view: .collection(id: id, name: name)))
    case .civitai(let id): .find(.model(id, version: nil))
    case .reddit(let path): .reddit(path: path)
    case .chatSettings: .settingsPage(.chat)
    case .taste: .taste
    case .dream: .dream
    case .suggestions: .dreamSuggestions(project: nil)
    }
  }
}

/// A call that makes something: what it is making or made and with what, then its results.
private struct MadeCard: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(ChatStore.self) private var store
  @Environment(\.chatThread) private var thread
  let call: ChatCall

  @State private var editing = false
  @State private var detailed = false
  @State private var running = false
  /// The result the actions are for: the one last pointed at or opened, else the first.
  @State private var pointed: Int?

  var body: some View {
    let jobs = call.outcome.jobs.map(store.work.job)
    let known = jobs.compactMap(\.job)
    let busy = !call.done || jobs.contains { $0.live }
    let made = jobs.flatMap(\.results)
    let all = (call.outcome.items + made).map(\.id)
    let target = pointed.flatMap { all.contains($0) ? $0 : nil } ?? all.first
    let failed = call.outcome.error != nil || (!busy && !known.isEmpty && known.allSatisfy { $0.status == "failed" })
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 8) {
        if busy { ProgressView().controlSize(.small) }
        if failed { Image(systemName: "exclamationmark.circle").foregroundStyle(.red) }
        VStack(alignment: .leading, spacing: 1) {
          Text(heading(known, busy: busy, failed: failed)).font(.subheadline.weight(.medium))
          let detail = detail(known)
          if !detail.isEmpty { Text(detail).font(.caption).foregroundStyle(.secondary).lineLimit(1) }
        }
        Spacer(minLength: 0)
        if made.count > 1 {
          Button("Show in Gallery", systemImage: "photo.on.rectangle.angled") { show(made) }
            .labelStyle(.iconOnly).buttonStyle(MessageButton())
        }
        reruns
      }
      .frame(minHeight: 36)
      if let inputs = call.inputs { InputsView(inputs: inputs) }
      if let error = call.outcome.error { Text(error).font(.footnote).foregroundStyle(.red) }
      let groups = groups(jobs)
      ForEach(Array(groups.enumerated()), id: \.offset) { at, group in
        if groups.count > 1 {
          let own = group.compactMap(\.job)
          Text([own.first?.setTitle ?? "", Self.made(own)].filter { !$0.isEmpty }.joined(separator: " · "))
            .font(.caption.weight(.medium)).foregroundStyle(.secondary).padding(.top, 2)
        }
        ResultGrid(items: at == 0 ? call.outcome.items : [], jobs: group, aspect: call.inputs?.aspect ?? "", chosen: all.count > 1 ? target : nil) { pointed = $0 }
      }
      let stoppable = jobs.filter(\.stoppable)
      if stoppable.count > 1 {
        Button("Stop All", systemImage: "stop.fill") { stoppable.forEach(store.work.stop) }.font(.footnote)
      }
      ResultActions(id: target, all: all) { more }
      if detailed {
        Unfolded(text: { call.arguments.pretty }) { Text(call.arguments.pretty).font(.caption.monospaced()).textSelection(.enabled) }
          .padding(8).background(.quaternary.opacity(0.5), in: .rect(cornerRadius: 8))
      }
    }
    .callCard()
    .sheet(isPresented: $editing) {
      if let thread, let inputs = call.inputs {
        CallEditor(call: call, inputs: inputs, thread: thread).environment(session).environment(store)
      }
    }
  }

  @ViewBuilder private var reruns: some View {
    if call.reruns, call.inputs != nil {
      HStack(spacing: 0) {
        Button("Run Again", systemImage: "shuffle") { Task { await run() } }
        Button("Edit & Run", systemImage: "slider.horizontal.2.square") { editing = true }
      }
      .labelStyle(.iconOnly).buttonStyle(MessageButton())
      .disabled(running).modifier(Locks())
    }
  }

  /// The card's own rows, ahead of the item's.
  @ViewBuilder private var more: some View {
    if call.reruns, let inputs = call.inputs, !inputs.items.isEmpty || !inputs.prompts.isEmpty {
      Button("Recreate in Composer", systemImage: "arrow.clockwise") { compose(inputs) }
    }
    if session.administrator { Toggle("Details", systemImage: "curlybraces", isOn: $detailed) }
  }

  private func show(_ made: [CallOutcome.Item]) {
    var query = GalleryQuery(kind: GalleryQuery.Kind(rawValue: made[0].kind) ?? .image)
    query.ids = Array(made.map(\.id).prefix(100))
    router.open(.gallery(query))
  }

  private func run() async {
    running = true
    await session.perform { try await thread?.run(call) }
    running = false
  }

  private func compose(_ inputs: CallInputs) {
    if ["reuse", "more_like_this"].contains(call.name), let item = inputs.items.first {
      return router.sheet = .composer(.recreate(item))
    }
    var draft = Draft()
    draft.prompt = inputs.prompts.first ?? ""
    draft.model = inputs.model
    draft.count = inputs.count
    draft.loras = inputs.loras.map { Draft.Lora(name: $0.name, strength: $0.strength ?? session.catalogue.loras[$0.name]?.strength ?? 0.8) }
    if inputs.video {
      draft.references = inputs.items.prefix(1).map { Draft.Reference(item: $0, role: .start) }
    } else {
      draft.references = inputs.items.enumerated().map { Draft.Reference(item: $1, role: .reference, index: $0) }
    }
    router.sheet = .composer(.draft(inputs.video ? .video : .image, draft))
  }

  // MARK: Words

  private func heading(_ jobs: [StoreJob], busy: Bool, failed: Bool) -> String {
    let extends = !jobs.isEmpty && jobs.allSatisfy { $0.action == "extend" }
    let verbs = extends ? ("Extending", "Extended") : CallInputs.fields(call.name)?.verbs ?? ("Making", "Made")
    let what = Self.made(jobs)
    if jobs.isEmpty { return busy ? verbs.0 : call.title }
    return busy ? "\(verbs.0) \(what)" : failed ? "\(what) Failed" : "\(verbs.1) \(what)"
  }

  private static func made(_ jobs: [StoreJob]) -> String {
    let videos = jobs.count { $0.kind == "video" }, audio = jobs.count { $0.kind == "audio" }
    let images = jobs.filter { $0.kind != "video" && $0.kind != "audio" }.reduce(0) { $0 + ($1.requestSummary?.count ?? 1) }
    return [
      images > 0 ? CallWords.count(images, "Image") : "", videos > 0 ? CallWords.count(videos, "Video") : "",
      audio > 0 ? CallWords.count(audio, "Audio", "Audio") : "",
    ].filter { !$0.isEmpty }.joined(separator: " · ")
  }

  private func detail(_ jobs: [StoreJob]) -> String {
    var models: [String] = []
    for id in jobs.isEmpty ? [call.inputs?.model ?? ""] : jobs.map(\.model) {
      let name = session.catalogue.model(id)?.name ?? id
      if !name.isEmpty, !models.contains(name) { models.append(name) }
    }
    let summary = jobs.first?.requestSummary
    let shape = summary?.aspectRatio ?? summary?.size?.replacing("x", with: " × ") ?? call.inputs?.aspect ?? ""
    return ([call.outcome.person ? "Run by You" : ""] + models + [shape]).filter { !$0.isEmpty }.joined(separator: " · ")
  }

  /// The runs by the subject each joins, in the order they first come.
  private func groups(_ jobs: [ChatJob]) -> [[ChatJob]] {
    guard !jobs.isEmpty else { return call.outcome.items.isEmpty ? [] : [[]] }
    var order: [Int] = []
    var by: [Int: [ChatJob]] = [:]
    for job in jobs {
      let set = job.job?.setId ?? 0
      if by[set] == nil { order.append(set) }
      by[set, default: []].append(job)
    }
    return order.compactMap { by[$0] }
  }
}

/// What a call makes with: its prompts, the items it starts from, its recipe and LoRAs.
private struct InputsView: View {
  @Environment(Session.self) private var session
  let inputs: CallInputs
  @State private var all = false

  var body: some View {
    let prompts = all ? inputs.prompts[...] : inputs.prompts.prefix(3)
    VStack(alignment: .leading, spacing: 6) {
      ForEach(Array(prompts.enumerated()), id: \.offset) { Text($1).font(.footnote).foregroundStyle(.secondary).lineLimit(all ? nil : 3) }
      if inputs.prompts.count > 3 {
        Button(all ? "Show Less" : "Show \(inputs.prompts.count - 3) More") { all.toggle() }.font(.footnote)
      }
      if !inputs.recipe.isEmpty || !inputs.loras.isEmpty || !inputs.items.isEmpty {
        FlowLayout(spacing: 6) {
          ForEach(inputs.items, id: \.self) {
            MediaImage(id: $0, size: CGSize(width: 32, height: 32)).clipShape(.rect(cornerRadius: 6)).accessibilityLabel("Reference")
          }
          if !inputs.recipe.isEmpty { Tag(text: inputs.recipe) }
          ForEach(inputs.loras) { Tag(text: $0.words(session.catalogue)) }
        }
      }
    }
  }
}

extension CallInputs.LoRA {
  func words(_ catalogue: Catalogue) -> String {
    let title = catalogue.loras[name]?.name ?? name
    return strength.map { "\(title) \(CallWords.number($0))" } ?? title
  }
}

extension View {
  fileprivate func callCard() -> some View {
    padding(12)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(.background.secondary, in: .rect(cornerRadius: 14))
      .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(.separator.opacity(0.6), lineWidth: 0.5) }
  }
}
