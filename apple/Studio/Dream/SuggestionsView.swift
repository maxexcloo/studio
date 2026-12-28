import StudioKit
import SwiftUI

/// Changes Dream proposes to projects, then Taste's tidy-ups, each waiting to be accepted.
struct SuggestionsView: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router

  private enum Sort: String { case newest, oldest, title }

  @AppStorage("dream.suggestions.sort") private var sort = Sort.newest
  @State private var search = ""
  @State private var only: Int?
  @State private var editing: ProjectForm.Start?
  @State private var ask: TextAsk?
  @State private var suggesting = false

  private var dream: Dream { session.dream }
  private var dreams: Bool { session.has(plugin: "dream") }

  init(project: Int?) { _only = State(initialValue: project) }

  var body: some View {
    let proposals = arranged
    let tidying = only == nil && search.isEmpty && dream.tastes ? dream.taste.value?.suggestions ?? [] : []
    Form {
      if !proposals.isEmpty || !tidying.isEmpty {
        HStack {
          Text("Nothing changes until you accept it.").foregroundStyle(.secondary)
          Spacer()
          if dreams, only == nil, search.isEmpty, dream.suggestions > 0 { Button("Clear All") { clear() }.buttonStyle(.borderless).accessibilityLabel("Clear Suggestions") }
        }
        .font(.subheadline)
        .listRowBackground(Color.clear)
      }
      ForEach(proposals, id: \.id) { proposal in
        Section {
          ProposalView(proposal: proposal, dream: dream) { editing = .suggestion(proposal) } decline: { decline(proposal, $0) } accept: { decide(proposal) } why: {
            ask = TextAsk(title: "Decline With Reason", label: "Reason (Optional)", action: "Decline", optional: true) { reason in
              decline(proposal, reason.isEmpty ? nil : reason)
            }
          }
          .swipeActions(edge: .leading) { Button("Accept", systemImage: "checkmark") { decide(proposal) }.tint(.green) }
          .swipeActions { Button("Decline", systemImage: "xmark") { decline(proposal, nil) }.tint(.gray) }
        }
      }
      ForEach(tidying, id: \.id) { suggestion in
        Section { TidyUp(suggestion: suggestion, dream: dream, ask: $ask) }
      }
    }
    .formStyle(.grouped)
    .overlay { placeholder(empty: proposals.isEmpty && tidying.isEmpty) }
    .navigationTitle("Suggestions")
    .searchable(text: $search, prompt: "Search Suggestions")
    .findable()
    #if os(iOS)
      .navigationBarTitleDisplayMode(.inline)
      .searchToolbarBehavior(.minimize)
    #endif
    .toolbar { toolbar }
    .refreshable {
      if dreams { await dream.inbox.reload() }
      if dream.tastes { await dream.taste.reload() }
    }
    .task { if dreams { await dream.inbox.follow() } }
    .task { if dreams { await dream.projects.follow() } }
    .task { if dream.tastes { await dream.taste.follow() } }
    .follows(dream.characters)
    .sheet(item: $editing) { start in
      ProjectForm(start: start, dream: dream) { if case .suggestion(let proposal) = start { decide(proposal, draft: $0) } }
        .environment(session).environment(router)
    }
    .asks($ask)
    .notices(dream)
  }

  @ViewBuilder private func placeholder(empty: Bool) -> some View {
    if empty {
      if dreams, dream.inbox.value == nil {
        if let failure = dream.inbox.failure { LoadFailure(message: failure) { await dream.inbox.reload() } } else { ProgressView() }
      } else if !search.isEmpty || only != nil {
        ContentUnavailableView("No Matches", systemImage: "magnifyingglass")
      } else {
        ContentUnavailableView("No Suggestions", systemImage: "lightbulb")
      }
    }
  }

  @ToolbarContentBuilder private var toolbar: some ToolbarContent {
    ToolbarItemGroup(placement: .primaryAction) {
      if dreams {
        Menu("View", systemImage: "line.3.horizontal.decrease") {
          Picker("Sort", selection: $sort) {
            Text("Newest First").tag(Sort.newest)
            Text("Oldest First").tag(Sort.oldest)
            Text("Title").tag(Sort.title)
          }
          let named = (dream.projects.value ?? []).filter { project in
            project.id == only || (dream.inbox.value ?? []).contains { $0.projectId == project.id }
          }
          if named.count > 1 || only != nil {
            Picker("Project", selection: $only) {
              Text("Any Project").tag(Int?.none)
              ForEach(named.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }, id: \.id) { Text($0.name).tag(Optional($0.id)) }
            }
          }
        }
        .badge(only == nil ? 0 : 1)
        Button("Suggest Now", systemImage: "sparkles") { suggest() }.disabled(suggesting)
      }
    }
  }

  private var arranged: [DreamProposal] {
    guard dreams else { return [] }
    return (dream.inbox.value ?? []).filter { proposal in
      (only == nil || proposal.projectId == only)
        && (search.isEmpty
          || "\(proposal.title) \(proposal.why ?? "") \(dream.project(proposal.projectId)?.name ?? "")".localizedStandardContains(search))
    }
    .sorted { a, b in
      switch sort {
      case .newest: (a.createdAt, a.id) > (b.createdAt, b.id)
      case .oldest: (a.createdAt, a.id) < (b.createdAt, b.id)
      case .title: a.title.localizedStandardCompare(b.title) == .orderedAscending
      }
    }
  }

  // MARK: Deciding

  private func decline(_ proposal: DreamProposal, _ reason: String?) {
    decide(proposal, body: DreamProposalFormInput(action: "dismiss", reason: reason), "Declined")
  }

  private func decide(_ proposal: DreamProposal, draft: DreamProjectInputInput? = nil) {
    decide(proposal, body: DreamProposalFormInput(action: "accept", draft: draft), "Accepted")
  }

  private func decide(_ proposal: DreamProposal, body: DreamProposalFormInput, _ done: String) {
    let dream = dream
    withAnimation {
      dream.change(dream.inbox) { $0.removeAll { $0.id == proposal.id } } sending: { session in
        _ = try await session.send(API.putDreamInboxDecision(id: proposal.id, body: body))
        dream.projects.changed()
        dream.notice = Dream.Notice(text: "\(done) “\(proposal.title)”") { restore([proposal.id]) }
      }
    }
  }

  private func restore(_ ids: [Int], tidying: [Int] = []) {
    let (session, dream) = (session, dream)
    Task {
      await session.perform {
        for id in ids { _ = try await session.send(API.deleteDreamInboxDecision(id: id)) }
        for id in tidying { _ = try await session.send(API.deleteTasteSuggestions(id: id)) }
      }
      [dream.inbox.changed, dream.projects.changed, dream.taste.changed].forEach { $0() }
    }
  }

  private func suggest() {
    suggesting = true
    Task {
      await session.perform { _ = try await session.send(API.postDreamInboxSuggest()) }
      dream.inbox.changed()
      suggesting = false
    }
  }

  /// Declines everything waiting, Taste's tidy-ups with it, in one go that can be taken back.
  private func clear() {
    let tidying = dream.tastes ? (dream.taste.value?.suggestions ?? []).map(\.id) : []
    Task {
      var (cleared, refused): ([Int], [Int]) = ([], [])
      await session.perform {
        cleared = try await session.send(API.postDreamInboxClear(body: DreamInboxReasonInput())).ids
        for id in tidying {
          _ = try await session.send(API.putTasteSuggestions(id: id, body: TasteSuggestionFormInput(action: "refuse")))
          refused.append(id)
        }
      }
      dream.inbox.changed()
      dream.taste.changed()
      let count = cleared.count + refused.count
      if count > 0 { dream.notice = Dream.Notice(text: "Cleared \(counted(count, "suggestion"))") { [cleared, refused] in restore(cleared, tidying: refused) } }
    }
  }
}

/// Decline and Accept, with Edit apart from them.
private struct Decision: View {
  var edit: (() -> Void)?
  let decline: () -> Void
  var why: (() -> Void)?
  let accept: () -> Void

  var body: some View {
    ViewThatFits(in: .horizontal) {
      HStack(spacing: 10) {
        change
        Spacer()
        choices
      }
      VStack(alignment: .leading, spacing: 10) {
        change
        choices
      }
    }
    .buttonBorderShape(.capsule)
    .fixedSize(horizontal: false, vertical: true)
  }

  @ViewBuilder private var change: some View {
    if let edit { Button("Edit", systemImage: "pencil", action: edit).buttonStyle(.borderless) }
  }

  private var choices: some View {
    HStack(spacing: 10) {
      if let why {
        Menu("Decline") {
          Button(action: why) {
            Label("Decline With Reason…", systemImage: "text.bubble")
            Text("Says why, to steer later ones.")
          }
        } primaryAction: {
          decline()
        }
        .menuStyle(.button)
        .buttonStyle(.bordered)
        .accessibilityHint("Hold to give a reason")
      } else {
        Button("Decline", action: decline).buttonStyle(.bordered)
      }
      Button("Accept", action: accept).buttonStyle(.borderedProminent)
    }
  }
}

private struct ProposalView: View {
  let proposal: DreamProposal
  let dream: Dream
  let edit: () -> Void
  let decline: (String?) -> Void
  let accept: () -> Void
  let why: () -> Void

  private static let kinds = ["merge": "Merge", "project": "New Project", "restore": "Restore"]

  var body: some View {
    let project = dream.project(proposal.projectId)
    VStack(alignment: .leading, spacing: 12) {
      VStack(alignment: .leading, spacing: 3) {
        Text(proposal.title).font(.headline)
        Text([Self.kinds[proposal.kind] ?? project?.name ?? "", Date(milliseconds: proposal.createdAt).ago, goes].filter { !$0.isEmpty }.joined(separator: " · "))
          .font(.caption).foregroundStyle(.secondary)
      }
      if let why = proposal.why, !why.isEmpty { Text(why).font(.subheadline) }
      if let scope = proposal.scope, !scope.isEmpty { Text(scope).font(.subheadline).foregroundStyle(.secondary) }
      if !proposal.examples.isEmpty {
        VStack(alignment: .leading, spacing: 4) { ForEach(proposal.examples, id: \.self) { Text("• \($0)") } }
          .font(.subheadline).foregroundStyle(.secondary)
      }
      if !proposal.evidence.isEmpty { ThumbStrip(ids: proposal.evidence) }
      if let folded = dream.project(proposal.mergeId) { part("Folds In \(folded.name)") { Text(folded.brief.description).strikethrough().foregroundStyle(.secondary) } }
      ForEach(dream.changes(from: project, to: proposal.draft)) { change in
        // Without a project to change, all of it is new and reads plain.
        part(change.label) { project == nil ? Text(change.after) : Text(change.marked) }
      }
      Decision(edit: edit, decline: { decline(nil) }, why: why, accept: accept)
    }
    .padding(.vertical, 6)
  }

  private func part(_ label: String, _ text: () -> Text) -> some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(label).font(.caption).foregroundStyle(.secondary)
      text().font(.subheadline)
    }
    .accessibilityElement(children: .combine)
  }

  /// How long one in its last two days still waits.
  private var goes: String {
    guard let at = proposal.goesAt else { return "" }
    let days = max(1, Int((Date(milliseconds: at).timeIntervalSinceNow / 86_400).rounded(.up)))
    return days <= 2 ? "Goes in \(counted(days, "Day"))" : ""
  }
}

/// A change Taste suggests to its own lists, with why and what it would have done.
private struct TidyUp: View {
  @Environment(Session.self) private var session
  let suggestion: TasteSuggestion
  let dream: Dream
  @Binding var ask: TextAsk?

  var body: some View {
    let change = suggestion.change
    VStack(alignment: .leading, spacing: 12) {
      VStack(alignment: .leading, spacing: 3) {
        Text(suggestion.title).font(.headline)
        Text(["Taste", Date(milliseconds: suggestion.createdAt).ago].joined(separator: " · ")).font(.caption).foregroundStyle(.secondary)
      }
      Text("\(suggestion.why) \(suggestion.preview > 0 ? "Would have changed \(suggestion.preview) of your last 100 results." : "Only tidies the list.")")
        .font(.subheadline)
      line("Likes", change.likes.remove.map(name), change.likes.add.map(name))
      line("Dislikes", change.dislikes.remove.map(name), change.dislikes.add.map(name))
      line("Learnt", change.forget.map(\.phrase), [])
      Decision(edit: added.map { ref in { edit(ref) } }, decline: { decide("refuse") }, accept: { decide("accept") })
    }
    .padding(.vertical, 6)
  }

  @ViewBuilder private func line(_ label: String, _ gone: [String], _ added: [String]) -> some View {
    if !gone.isEmpty || !added.isEmpty {
      VStack(alignment: .leading, spacing: 4) {
        Text(label).font(.caption).foregroundStyle(.secondary)
        Flow {
          ForEach(gone, id: \.self) { Text($0).strikethrough().foregroundStyle(.secondary).font(.subheadline).accessibilityLabel("Takes out \($0)") }
          ForEach(added, id: \.self) { TasteTag(text: $0, prominent: true).accessibilityLabel("Adds \($0)") }
        }
      }
    }
  }

  private func name(_ ref: TasteRef) -> String {
    dream.name(ref.kind, ref.id) + (ref.always == true ? " (Always)" : ref.never == true ? " (Never)" : "")
  }

  private var added: TasteRef? {
    (suggestion.change.likes.add + suggestion.change.dislikes.add).first { ["words", "tags"].contains($0.kind) }
  }

  private func edit(_ ref: TasteRef) {
    ask = TextAsk(title: "Edit Suggestion", label: "Entry", action: "Accept", text: ref.id) { decide("accept", String($0.prefix(80))) }
  }

  private func decide(_ action: String, _ phrase: String? = nil) {
    let (dream, suggestion) = (dream, suggestion)
    withAnimation {
      dream.change(dream.taste) { $0.suggestions.removeAll { $0.id == suggestion.id } } sending: { session in
        _ = try await session.send(API.putTasteSuggestions(id: suggestion.id, body: TasteSuggestionFormInput(action: action, phrase: phrase)))
        dream.notice = Dream.Notice(text: "\(action == "accept" ? "Accepted" : "Declined") “\(suggestion.title)”") {
          Task {
            await session.perform { _ = try await session.send(API.deleteTasteSuggestions(id: suggestion.id)) }
            dream.taste.changed()
          }
        }
      }
    }
  }
}
