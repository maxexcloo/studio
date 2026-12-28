import StudioKit
import SwiftUI

/// Taste: what a person likes and avoids in their words, where Studio uses it, and what it learnt
/// from what they ask for, make and rate.
struct TasteView: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.dynamicTypeSize) private var type

  @State private var ask: TextAsk?
  @State private var adding: TasteList?
  /// The person of the cast being built as a character.
  @State private var building: String?
  @State private var clearing = false
  @State private var resetting = false

  private static let areas = [
    ("chats", "Chats", "chat"), ("dream", "Dream", "dream"), ("writing", "Prompt Writing", "chat"), ("suggestions", "Suggestions", "chat"),
  ]

  private var dream: Dream { session.dream }
  private var dreams: Bool { session.has(plugin: "dream") }

  var body: some View {
    RemoteView(remote: dream.taste) { taste in
      Form {
        ForEach(taste.suggestions, id: \.id) { suggestion in
          Section {
            TidyUp(suggestion: suggestion, dream: dream)
          } header: {
            if suggestion.id == taste.suggestions.first?.id {
              HStack {
                Text("Suggestions")
                Spacer()
                Button("Clear", action: dream.clearTidyUps).buttonStyle(.borderless).font(.subheadline).accessibilityLabel("Clear Suggestions")
              }
            }
          }
        }
        RuleSection(list: .always, hint: "What everything Studio writes always includes.", dream: dream) {
          ask = TextAsk(title: "Add Word to Always", label: "Word or Phrase", action: "Add") { dream.add(TasteRef(kind: "words", id: $0), to: .always) }
        }
        RuleSection(list: .never, hint: "What it never uses.", dream: dream) { adding = .never }
        areas(taste.preferences)
        TasteSideSection(list: .likes, side: taste.preferences.likes, dream: dream) { adding = .likes }
        TasteSideSection(list: .dislikes, side: taste.preferences.dislikes, dream: dream) { adding = .dislikes }
        if dreams { cast(taste.preferences.cast) }
        if dreams, let rates = dream.rates.value {
          rated("Dream LoRAs", "loras", rates.loras)
          rated("Dream Models", "models", rates.profiles)
          rated("Dream Tags", "tags", rates.tags)
        }
        learnt("Leans Away From", taste.learnt.disliked)
        asked("Learnt Avoidances", taste.asks.filter { $0.kind == "avoid" && $0.suggested != true })
        learnt("Learnt From \(sources(taste.learnt))", taste.learnt.liked, refreshes: true)
        notes(taste.notes)
        asked("Often Asked For", taste.asks.filter { $0.kind == "want" })
        if dreams, let alike = dream.rates.value?.alike, !alike.likes.isEmpty || !alike.results.isEmpty {
          Section("Variety") {
            strip("Recent Likes Look Alike", alike.likes)
            strip("Recent Results Look Alike", alike.results)
          }
        }
        danger
      }
      .formStyle(.grouped)
      .refreshable { await dream.taste.reload() }
    }
    .navigationTitle("Taste")
    #if os(iOS)
      .navigationBarTitleDisplayMode(.inline)
      .scrollDismissesKeyboard(.interactively)
    #endif
    .task { if dreams { await dream.rates.follow() } }
    .follows(dream.familyNames)
    .sheet(item: $adding) { TasteReferencePicker(list: $0, dream: dream).environment(session) }
    .sheet(isPresented: $building.presence()) {
      CharacterWizard(start: CharacterStart(build: building)) { [dream, router] made in
        dream.notice = Dream.Notice(text: "Created \(made.name)", action: "Open") { router.open(.character(made.id)) }
      }
      .environment(session).environment(router)
    }
    .asks($ask)
    .notices(dream)
  }

  private func areas(_ preferences: TastePreferences) -> some View {
    let offered = Self.areas.filter { session.has(plugin: $0.2) }
    return Group {
      if !offered.isEmpty {
        Section("Use Taste In") {
          ForEach(offered, id: \.0) { id, title, _ in
            Toggle(title, isOn: Binding { preferences.areas.contains(id) } set: { on in
              dream.save { $0.areas = Self.areas.map(\.0).filter { $0 == id ? on : preferences.areas.contains($0) } }
            })
          }
        }
      }
    }
  }

  // MARK: Cast

  private func cast(_ people: [String]) -> some View {
    Section {
      if people.isEmpty { Text("No People").foregroundStyle(.secondary) }
      ForEach(people, id: \.self) { person in
        VStack(alignment: .leading) {
          Text(person)
            .editable { write(person, in: people) } remove: { dream.save { $0.cast.removeAll { $0 == person } } }
          Button("Build Character", systemImage: "person.badge.plus") { building = person }
            .buttonStyle(PillButton())
            .accessibilityHint("Writes and pictures them.")
        }
      }
    } header: {
      heading("Cast") { Button("Add Person") { write(nil, in: people) } }
    }
  }

  private func write(_ person: String?, in people: [String]) {
    ask = TextAsk(title: person == nil ? "Add Person" : "Edit Person", label: "Person", action: person == nil ? "Add" : "Save", text: person ?? "", long: true) { text in
      guard !people.contains(text) else { return }
      dream.save { preferences in
        if let person, let index = preferences.cast.firstIndex(of: person) { preferences.cast[index] = text } else { preferences.cast.append(text) }
      }
    }
  }

  // MARK: Learnt

  private func sources(_ learnt: TasteLearnt) -> String {
    let parts = [learnt.samples > 0 ? counted(learnt.samples, "Rating") : "", learnt.creations > 0 ? counted(learnt.creations, "Creation") : ""]
    let text = parts.filter { !$0.isEmpty }.joined(separator: " & ")
    return text.isEmpty ? "Your Ratings & Creations" : text
  }

  private func learnt(_ title: String, _ traits: [TasteTrait], refreshes: Bool = false) -> some View {
    Section {
      if traits.isEmpty { Text("Nothing Yet").foregroundStyle(.secondary) }
      Preview(items: traits, id: \.key) { trait in
        let name = trait.modelName ?? dream.name(trait.kind, trait.name)
        let ref = TasteRef(kind: trait.kind, id: trait.name)
        let words = ["words", "tags"].contains(trait.kind)
        // Four icons beside large words would leave them no width, so they go beneath, named.
        let large = type.isAccessibilitySize
        let row = large ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 0))
        row {
          VStack(alignment: .leading, spacing: 1) {
            Text(name)
            Text(TasteWords.kinds[trait.kind] ?? "").font(.caption).foregroundStyle(.secondary)
          }
          .frame(maxWidth: .infinity, alignment: .leading)
          let lists: [(TasteList, String)] =
            [(.likes, "hand.thumbsup"), (.dislikes, "hand.thumbsdown")] + (words ? [(.always, "checkmark")] : []) + [(.never, "nosign")]
          let buttons = ForEach(lists, id: \.0) { list, symbol in
            Button { dream.add(ref, to: list) } label: {
              if large { Label(list.title, systemImage: symbol) } else { Image(systemName: symbol).tappable() }
            }
            .accessibilityLabel("Add \(name) to \(list.title)")
          }
          if large { Flow(spacing: 8) { buttons }.buttonStyle(.bordered) } else { buttons.buttonStyle(.borderless) }
        }
        .contextMenu {
          Button("Add to Likes", systemImage: "hand.thumbsup") { dream.add(ref, to: .likes) }
          Button("Add to Dislikes", systemImage: "hand.thumbsdown") { dream.add(ref, to: .dislikes) }
          Section {
            if words { Button("Add to Always", systemImage: "checkmark") { dream.add(ref, to: .always) } }
            Button("Add to Never", systemImage: "nosign") { dream.add(ref, to: .never) }
          }
        }
        .swipeActions(edge: .leading) {
          if words { Button("Always", systemImage: "checkmark") { dream.add(ref, to: .always) }.tint(.green) }
        }
        .swipeActions { Button("Never", systemImage: "nosign") { dream.add(ref, to: .never) }.tint(.red) }
      }
    } header: {
      heading(title) {
        if refreshes {
          AsyncButton("Refresh") {
            await session.perform { _ = try await session.send(API.postTasteRefresh()) }
            dream.taste.changed()
          }
          .accessibilityHint("Learns again from everything you've made and rated.")
        }
      }
    }
  }

  private func asked(_ title: String, _ asks: [TasteAsk]) -> some View {
    Section(title) {
      if asks.isEmpty { Text("Nothing Yet").foregroundStyle(.secondary) }
      Preview(items: asks, id: \.id) { ask in
        HStack {
          VStack(alignment: .leading, spacing: 1) {
            Text(ask.phrase)
            Text("Learnt from \(counted(ask.count, "request"))").font(.caption).foregroundStyle(.secondary)
          }
          Spacer()
          Button { withAnimation { dream.dismiss(ask) } } label: { Text("Remove").tappable() }.fixedSize().buttonStyle(.borderless).accessibilityLabel("Remove \(ask.phrase)")
        }
      }
    }
  }

  @ViewBuilder private func rated(_ title: String, _ kind: String, _ rates: [DreamLikeRate]) -> some View {
    if !rates.isEmpty {
      let named = rates.map { (name: $0.modelName ?? dream.name(kind, $0.name), rate: $0) }
        .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
      Section(title) {
        Preview(items: named, id: \.rate.name) { name, rate in LabeledContent(name, value: rate.summary).monospacedDigit() }
      }
    }
  }

  @ViewBuilder private func strip(_ title: String, _ ids: [Int]) -> some View {
    if !ids.isEmpty {
      VStack(alignment: .leading, spacing: 8) {
        Text(title)
        ThumbStrip(ids: ids)
      }
    }
  }

  // MARK: Notes

  private func notes(_ notes: [TasteNote]) -> some View {
    Section {
      if notes.isEmpty { Text("No Notes").foregroundStyle(.secondary) }
      Preview(items: notes, id: \.id) { note in
        VStack(alignment: .leading, spacing: 1) {
          Text(note.text)
          Text(Date(milliseconds: note.createdAt), format: .dateTime.weekday().day().month()).font(.caption).foregroundStyle(.secondary)
        }
        .editable { write(note) } remove: { remove(note) }
      }
    } header: {
      heading("Notes") { Button("New Note") { write(nil) } }
    }
  }

  private func write(_ note: TasteNote?) {
    let (session, dream) = (session, dream)
    ask = TextAsk(title: note == nil ? "New Note" : "Edit Note", label: "Note", action: note == nil ? "Add" : "Save", text: note?.text ?? "", long: true) { text in
      Task {
        await session.perform {
          if let note {
            _ = try await session.send(API.patchTasteNotes(id: note.id, body: TasteNoteEditInput(text: text)))
          } else {
            _ = try await session.send(API.postTasteNotes(body: TasteNoteFormInput(text: text)))
          }
        }
        dream.taste.changed()
      }
    }
  }

  private func remove(_ note: TasteNote) {
    withAnimation {
      dream.change(dream.taste) { $0.notes.removeAll { $0.id == note.id } } sending: { _ = try await $0.send(API.deleteTasteNotes(id: note.id)) }
    }
  }

  // MARK: Clearing

  private var danger: some View {
    Section("Danger Zone") {
      Button(role: .destructive) { clearing = true } label: {
        DangerLabel(title: "Clear Taste Profile…", hint: "Clears rules, likes, dislikes, notes and all learnt.")
      }
      .confirmationDialog("Clear Taste Profile", isPresented: $clearing, titleVisibility: .visible) {
        Button("Clear", role: .destructive) { forget { _ = try await $0.send(API.deleteTasteProfile()) } }
      } message: {
        Text("Clears your Always and Never rules, likes, dislikes, notes and everything learnt. Your ratings stay.")
      }
      Button(role: .destructive) { resetting = true } label: {
        DangerLabel(title: "Reset Learnt Taste…", hint: "Forgets what Studio learnt and starts fresh.")
      }
      .confirmationDialog("Reset Learnt Taste", isPresented: $resetting, titleVisibility: .visible) {
        Button("Reset", role: .destructive) { forget { _ = try await $0.send(API.postTasteReset()) } }
      } message: {
        Text("Studio forgets what it learnt and starts fresh from your next ratings, results and requests.")
      }
    }
  }

  private func forget(_ request: @escaping (Session) async throws -> Void) {
    Task {
      await session.perform { try await request(session) }
      await dream.taste.reload()
    }
  }

  private func heading<Action: View>(_ title: String, @ViewBuilder action: () -> Action) -> some View {
    HStack {
      Text(title)
      Spacer()
      action().buttonStyle(.borderless).font(.subheadline)
    }
  }
}

extension TasteTrait { fileprivate var key: String { "\(kind) \(name)" } }

extension DreamLikeRate {
  /// Its rate once enough verdicts back it.
  fileprivate var summary: String {
    let rate = decided >= 10 ? "\((Double(liked) / Double(decided)).formatted(.percent.precision(.fractionLength(0)))) of \(decided)" : "Too few verdicts"
    return [strength.flatMap { $0 == 0 ? nil : "Best at \($0.formatted())" }, rate].compactMap(\.self).joined(separator: " · ")
  }
}

extension View {
  /// A row of written words, which a tap edits, with Remove beside it.
  fileprivate func editable(edit: @escaping () -> Void, remove: @escaping () -> Void) -> some View {
    HStack(spacing: 8) {
      Button(action: edit) {
        HStack {
          frame(maxWidth: .infinity, alignment: .leading)
          Image(systemName: "pencil").foregroundStyle(.secondary).accessibilityHidden(true)
        }
        .contentShape(.rect)
      }
      .buttonStyle(.plain)
      .accessibilityHint("Edits it")
      Button(role: .destructive, action: remove) { Label("Remove", systemImage: "trash").labelStyle(.iconOnly).tappable() }.buttonStyle(.borderless)
    }
    .swipeActions { Button("Remove", systemImage: "trash", role: .destructive, action: remove) }
    .contextMenu {
      Button("Edit", systemImage: "pencil", action: edit)
      Section { Button("Remove", systemImage: "trash", role: .destructive, action: remove) }
    }
  }
}

private struct DangerLabel: View {
  let title: String
  let hint: String

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(title)
      Text(hint).font(.caption).foregroundStyle(.secondary)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}
