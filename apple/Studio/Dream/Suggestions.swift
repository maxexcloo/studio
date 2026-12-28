import StudioKit
import SwiftUI

extension DreamProposal {
  /// Whether accepting it brings a project, new or back, rather than changing one.
  var bringsProject: Bool { ["project", "restore"].contains(kind) }

  /// What accepting it does.
  fileprivate var acceptName: String { kind == "restore" ? "Restore" : bringsProject ? "Start" : "Accept" }
}

extension Dream {
  /// The projects Dream suggests, newest first.
  var suggestedProjects: [DreamProposal] { (inbox.value ?? []).filter(\.bringsProject).sorted { $0.id > $1.id } }

  /// The changes suggested to a project; a merge shows on the project that stays.
  func suggestedChanges(to project: Int) -> [DreamProposal] {
    (inbox.value ?? []).filter { $0.projectId == project && !$0.bringsProject }.sorted { $0.id > $1.id }
  }

  func suggest() async {
    await session.perform { _ = try await session.send(API.postDreamInboxSuggest()) }
    inbox.changed()
  }

  /// Declines every project and change waiting in one go that can be taken back.
  func clearSuggestions() {
    Task {
      await session.perform {
        let cleared = try await session.send(API.postDreamInboxClear(body: DreamInboxReasonInput())).ids
        if !cleared.isEmpty { session.say("Cleared \(counted(cleared.count, "suggestion"))", undoes: "Clear Suggestions") { [self] in restore(cleared) } }
      }
      inbox.changed()
    }
  }

  fileprivate func decide(_ proposal: DreamProposal, _ body: DreamProposalFormInput) {
    let done = body.action != "accept" ? "Declined" : proposal.bringsProject ? "Started" : "Accepted"
    withAnimation {
      change(inbox) { $0.removeAll { $0.id == proposal.id } } sending: { [self] session in
        _ = try await session.send(API.putDreamInboxDecision(id: proposal.id, body: body))
        projects.changed()
        session.say("\(done) “\(proposal.title)”", undoes: body.action == "accept" ? "Accept Suggestion" : "Decline Suggestion") { [self] in restore([proposal.id]) }
      }
    }
  }

  private func restore(_ ids: [Int]) {
    Task {
      await session.perform { for id in ids { _ = try await session.send(API.deleteDreamInboxDecision(id: id)) } }
      inbox.changed()
      projects.changed()
    }
  }

  /// Declines every tidy-up Taste suggests, in one go that can be taken back.
  func clearTidyUps() {
    let ids = (taste.value?.suggestions ?? []).map(\.id)
    Task {
      var refused: [Int] = []
      await session.perform {
        for id in ids {
          _ = try await session.send(API.putTasteSuggestions(id: id, body: TasteSuggestionFormInput(action: "refuse")))
          refused.append(id)
        }
      }
      taste.changed()
      guard !refused.isEmpty else { return }
      session.say("Cleared \(counted(refused.count, "suggestion"))", undoes: "Clear Suggestions") { [self, refused] in
        Task {
          await session.perform { for id in refused { _ = try await session.send(API.deleteTasteSuggestions(id: id)) } }
          taste.changed()
        }
      }
    }
  }
}

/// Decline and Accept, with Edit and a reason to decline apart from them.
private struct Decision: View {
  var edit: (() -> Void)?
  let decline: () -> Void
  var why: (() -> Void)?
  var acceptName = "Accept"
  let accept: () -> Void
  @Environment(\.horizontalSizeClass) private var sizeClass

  var body: some View {
    Group {
      if sizeClass == .compact {
        VStack(alignment: .leading, spacing: 8) {
          HStack(spacing: 16) { others }
          choices
        }
      } else {
        HStack(spacing: 16) {
          others
          Spacer()
          choices
        }
      }
    }
    .buttonBorderShape(.capsule)
  }

  @ViewBuilder private var others: some View {
    if let edit { Button(action: edit) { Label(.change).hitArea() }.buttonStyle(.borderless) }
    if let why {
      Button(action: why) { Label("Decline With Reason…", systemImage: "text.bubble").hitArea() }.buttonStyle(.borderless)
        .accessibilityHint("Says why, to steer later ones.")
    }
  }

  private var choices: some View {
    HStack(spacing: 8) {
      Button("Decline", action: decline).buttonStyle(.bordered)
      Button(acceptName, action: accept).buttonStyle(.borderedProminent)
    }
    #if os(iOS)
      .controlSize(.large)
    #endif
  }
}

/// A project Dream suggests, or a change to one, with what it rests on and Studio's answers to it.
struct ProposalView: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  let proposal: DreamProposal
  let dream: Dream
  @State private var editing: ProjectForm.Start?
  @State private var ask: TextAsk?

  var body: some View {
    let project = proposal.bringsProject ? nil : dream.project(proposal.projectId)
    // Each a row of its own.
    Group {
      VStack(alignment: .leading, spacing: 4) {
        Text(proposal.title).font(.headline)
        Text([Date(milliseconds: proposal.createdAt).ago, goes].filter { !$0.isEmpty }.joined(separator: " · "))
          .font(.caption).foregroundStyle(.secondary)
      }
      if !proposal.evidence.isEmpty { ThumbStrip(ids: proposal.evidence) }
      if let why = proposal.why, !why.isEmpty { Text(why).font(.subheadline) }
      if let project {
        if let folded = dream.project(proposal.mergeId) { part("Folds In \(folded.name)") { Text(folded.brief.description).strikethrough().foregroundStyle(.secondary) } }
        ForEach(dream.changes(from: project, to: proposal.draft)) { change in part(change.label) { Text(change.marked) } }
      }
      Decision(edit: { editing = .suggestion(proposal) }, decline: { decline(nil) }, why: {
        ask = TextAsk(title: "Decline With Reason", label: "Reason (Optional)", action: "Decline", optional: true) { decline($0.isEmpty ? nil : $0) }
      }, acceptName: proposal.acceptName, accept: { accept(nil) })
      .sheet(item: $editing) { ProjectForm(start: $0, dream: dream) { accept($0) }.environment(session).environment(router) }
      .asks($ask)
    }
  }

  private func accept(_ draft: DreamProjectInputInput?) { dream.decide(proposal, DreamProposalFormInput(action: "accept", draft: draft)) }

  private func decline(_ reason: String?) { dream.decide(proposal, DreamProposalFormInput(action: "dismiss", reason: reason)) }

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
struct TidyUp: View {
  @Environment(Session.self) private var session
  let suggestion: TasteSuggestion
  let dream: Dream
  @State private var ask: TextAsk?

  var body: some View {
    let change = suggestion.change
    Group {
      VStack(alignment: .leading, spacing: 4) {
        Text(suggestion.title).font(.headline)
        Text(Date(milliseconds: suggestion.createdAt).ago).font(.caption).foregroundStyle(.secondary)
      }
      Text("\(suggestion.why) \(suggestion.preview > 0 ? "Would have changed \(suggestion.preview) of your last 100 results." : "Only tidies the list.")")
        .font(.subheadline)
      line("Likes", change.likes.remove.map(name), change.likes.add.map(name))
      line("Dislikes", change.dislikes.remove.map(name), change.dislikes.add.map(name))
      line("Learnt", change.forget.map(\.phrase), [])
      Decision(edit: added.map { ref in { edit(ref) } }, decline: { decide("refuse") }, accept: { decide("accept") }).asks($ask)
    }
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
        session.say("\(action == "accept" ? "Accepted" : "Declined") “\(suggestion.title)”", undoes: action == "accept" ? "Accept Suggestion" : "Decline Suggestion") {
          Task {
            await session.perform { _ = try await session.send(API.deleteTasteSuggestions(id: suggestion.id)) }
            dream.taste.changed()
          }
        }
      }
    }
  }
}
