import StudioKit
import SwiftUI

/// The best of the night's results, with what Dream learnt.
struct MorningPicks: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  @Environment(\.dismiss) private var dismiss
  @Environment(\.dynamicTypeSize) private var type
  let dream: Dream
  @State private var judged: Set<Int> = []

  private var columns: [GridItem] {
    [GridItem(.adaptive(minimum: type.isAccessibilitySize ? 260 : 150, maximum: type.isAccessibilitySize ? 500 : 260), spacing: 16)]
  }

  var body: some View {
    NavigationStack {
      RemoteView(remote: dream.morning) { morning in
        let picks = morning.cards.filter { !dream.deck.isOff($0) && !$0.media.isEmpty }
        List {
          Section {
            if picks.isEmpty {
              ContentUnavailableView("No More Picks", systemImage: "sunrise")
            } else {
              LazyVGrid(columns: columns, spacing: 16) {
                ForEach(picks, id: \.id) { card in pick(card, among: picks).transition(.scale(0.9).combined(with: .opacity)) }
              }
            }
          }
          .listRowBackground(Color.clear)
          .listRowInsets(EdgeInsets())
          .listRowSeparator(.hidden)
          learnt(morning.learnt)
          unliked(morning.unliked)
        }
      }
      .drawerGround()
      .navigationTitle("Morning Picks")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Undo", systemImage: "arrow.uturn.backward") { withAnimation(.snappy) { dream.deck.undo(among: judged) } }
            .disabled(!dream.deck.canUndo(among: judged))
        }
        ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
      }
    }
    .drawer()
    #if os(macOS)
      .frame(width: 620, height: 620)
    #endif
  }

  private func pick(_ card: DreamCard, among picks: [DreamCard]) -> some View {
    let item = card.media[0]
    return VStack(alignment: .leading, spacing: 8) {
      Button { deal(card, among: picks) } label: {
        Color.clear.aspectRatio(1, contentMode: .fit)
          .overlay { GeometryReader { MediaTile(item: item, size: $0.size).equatable() } }
          .clipShape(.rect(cornerRadius: 14))
      }
      .buttonStyle(.plain)
      .accessibilityLabel("Show \(card.title(item)) in Dream")
      Text(card.title(item)).font(.subheadline.weight(.medium)).lineLimit(type.isAccessibilitySize ? 3 : 1)
      Text(dream.model(of: card, item)).font(.caption).foregroundStyle(.secondary).lineLimit(type.isAccessibilitySize ? 3 : 1)
      VStack(spacing: 8) {
        Button {
          judge(card) {
            _ = try await $0.send(API.putDreamCardsVerdict(id: card.id, body: DreamFeedbackInput(action: "dislike", reason: "similar")))
          }
        } label: {
          Label("Less of This", systemImage: "minus").frame(maxWidth: .infinity, minHeight: 30)
        }
        Button {
          judge(card) { _ = try await $0.send(API.postDreamCardsMore(id: card.id, body: DreamMemberFormInput(mediaId: item.id))) }
        } label: {
          Label("More of This", systemImage: "plus").frame(maxWidth: .infinity, minHeight: 30)
        }
      }
      .font(.subheadline)
      .lineLimit(1)
      .minimumScaleFactor(0.8)
      .buttonStyle(.bordered)
      .buttonBorderShape(.capsule)
    }
  }

  private func judge(_ card: DreamCard, sending request: @escaping (Session) async throws -> Void) {
    judged.insert(card.id)
    withAnimation(.snappy) { dream.deck.judge(card, sending: request) }
  }

  /// Deals a pick on top of the deck, with the rest of its kind behind it.
  private func deal(_ card: DreamCard, among picks: [DreamCard]) {
    var view = dream.deck.view
    view.clear()
    view.kind = card.kind
    dream.deck.view = view
    dream.deck.revive([card] + picks.filter { $0.kind == card.kind && $0.id != card.id })
    dismiss()
  }

  @ViewBuilder private func learnt(_ lessons: [DreamLesson]) -> some View {
    let kinds = ["lora": "LoRA", "model": "Model", "tag": "Tag"]
    if !lessons.isEmpty {
      Section("What Dream Learnt") {
        ForEach(lessons, id: \.self.key) { lesson in
          LabeledContent {
            Text(
              lesson.strength.map { "Best at \($0.formatted())" }
                ?? (lesson.decided > 0 ? "Liked \(lesson.liked) of \(lesson.decided)" : "Preferred"))
          } label: {
            Text(lesson.kind == "lora" ? dream.lora(lesson.name) : lesson.modelName ?? lesson.name)
            Text(kinds[lesson.kind] ?? "")
          }
        }
        if dream.tastes {
          Button("Open Taste", systemImage: "sparkles") {
            dismiss()
            router.open(.taste)
          }
        }
      }
    }
  }

  @ViewBuilder private func unliked(_ models: [DreamUnlikedModel]) -> some View {
    let named = models.filter { $0.modelName != nil }
    if !named.isEmpty {
      Section("Models Without Likes") {
        ForEach(named, id: \.model) { model in
          LabeledContent(model.modelName ?? "") {
            Text(
              "\(counted(model.results, "Result")) · \(Duration.milliseconds(model.tookMs).formatted(.units(allowed: [.hours, .minutes, .seconds], width: .narrow, maximumUnitCount: 2)))"
            )
          }
        }
      }
    }
  }
}

extension DreamLesson { fileprivate var key: String { "\(kind) \(name)" } }
