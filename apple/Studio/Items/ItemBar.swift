import StudioKit
import SwiftUI

/// What can be done to an item from a bar, in the order every screen shows it.
enum ItemAction: String, CaseIterable, Identifiable {
  case accept, like, dislike, edit, animate, recreate, iterate, upscale, share, collect, chat, save

  var id: Self { self }

  func suits(_ item: StoreMedia, in session: Session) -> Bool {
    switch self {
    case .edit, .animate: item.kind != "audio"
    case .iterate: item.kind == "image" && !item.prompt.isEmpty
    case .upscale: session.canUpscale(item)
    case .chat: item.kind != "audio" && session.offers(.chats)
    case .save: session.canSave(item)
    // One of Dream's discards.
    case .accept: session.has(plugin: "dream") && session.dream.discarded.contains(item.id)
    default: true
    }
  }
}

/// One action on an item, as a button for a bar or a toolbar. The style around it decides whether its name shows.
struct ItemActionButton: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  let action: ItemAction
  let item: StoreMedia
  @State private var versions: [StoreUpscale] = []

  var body: some View {
    switch action {
    case .accept:
      Button("Accept", systemImage: "checkmark") { session.dream.accept([item.id]) }.help("Accept")
    case .like:
      Button { session.rate(item, .star) } label: { RatingLabel(title: "Like", symbol: "hand.thumbsup", on: item.liked, colour: .green) }
        .accessibilityAddTraits(item.liked ? .isSelected : [])
        .sensoryFeedback(.selection, trigger: item.liked)
        .help(item.liked ? "Undo Like" : "Like")
    case .dislike:
      Button { session.rate(item, .hide) } label: { RatingLabel(title: "Dislike", symbol: "hand.thumbsdown", on: item.disliked, colour: .red) }
        .accessibilityAddTraits(item.disliked ? .isSelected : [])
        .sensoryFeedback(.selection, trigger: item.disliked)
        .help(item.disliked ? "Undo Dislike" : "Dislike")
    case .edit:
      Button("Edit", systemImage: "paintbrush") { change(.edit) }.help("Edit")
    case .animate:
      Button(item.kind == "video" ? "Extend" : "Animate", systemImage: "film") { change(.animate) }
        .help(item.kind == "video" ? "Extend" : "Animate")
    case .recreate:
      Button("Recreate", systemImage: "arrow.clockwise") { change(.recreate) }.help("Recreate")
    case .iterate:
      Button("Iterate", systemImage: "arrow.trianglehead.2.clockwise") { router.open(.trail(Trail.fresh(from: item.id))) }
        .help("Continue in Iterate")
    case .chat:
      Button("Chat", systemImage: "bubble.left") { router.open(.newChat(ChatStart(pictures: [item.id]))) }.help("Chat About This")
    case .save:
      Button("Save", systemImage: "square.and.arrow.down") { session.save([item]) }.help(Session.saveTitle)
    case .upscale:
      UpscaleMenu(item: item, versions: versions)
        .help("Upscale")
        .task(id: Shown(id: item.id, upscale: item.upscaleId)) {
          versions = []
          // Turning past an item asks nothing.
          guard (try? await Task.sleep(for: .milliseconds(400))) != nil else { return }
          versions = (try? await session.send(API.getMediaUpscales(id: item.id))) ?? []
        }
    case .share:
      #if os(macOS)
        ShareButton { MediaFile(item: item, client: session.account.client) }.help("Share")
      #else
        ShareLink(item: MediaFile(item: item, client: session.account.client), preview: SharePreview(item.label))
          .help("Share")
      #endif
    case .collect:
      Button("Collect", systemImage: "folder.badge.plus") { router.sheet = .collections([item.id]) }
        .help("Add to Collection")
    }
  }

  private struct Shown: Equatable {
    let id: Int
    let upscale: Int?
  }

  private func change(_ mode: ChangeMode) { router.sheet = .change([item.id], mode) }
}

/// Like or Dislike, filled and coloured once given.
struct RatingLabel: View {
  let title, symbol: String
  let on: Bool
  let colour: Color

  var body: some View {
    Label {
      Text(title)
    } icon: {
      Image(systemName: on ? symbol + ".fill" : symbol).foregroundStyle(on ? AnyShapeStyle(colour) : AnyShapeStyle(.primary))
    }
  }
}

/// An item's main actions in view, for the foot of a picture or a card. It scrolls sideways where they don't fit.
struct ItemBar<Trailing: View>: View {
  @Environment(Session.self) private var session
  let item: StoreMedia
  var actions = ItemAction.allCases
  var glass = true
  /// The screen's own buttons, after the item's.
  @ViewBuilder var trailing: Trailing

  var body: some View {
    ActionBar(glass: glass) {
      ForEach(actions.filter { $0.suits(item, in: session) }) { ItemActionButton(action: $0, item: item) }
      trailing
    }
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Actions")
  }
}

extension ItemBar where Trailing == EmptyView {
  init(item: StoreMedia, actions: [ItemAction] = ItemAction.allCases, glass: Bool = true) {
    self.init(item: item, actions: actions, glass: glass) {}
  }
}

/// Labelled buttons on glass, as wide as they are, scrolling sideways where they don't fit.
struct ActionBar<Buttons: View>: View {
  /// Off for bars that scroll with what they are about, where the system would draw each one's glass again every frame.
  var glass = true
  @ViewBuilder var buttons: Buttons

  var body: some View {
    ViewThatFits(in: .horizontal) {
      row
      ScrollView(.horizontal) { row }
        .scrollIndicators(.hidden)
        .clipShape(.capsule)
    }
    .buttonStyle(BarButtonStyle())
    .menuStyle(.button)
    .labelStyle(BarLabelStyle())
    .background { if !glass { Capsule().fill(.quaternary) } }
    .glassEffect(glass ? .regular : .identity, in: .capsule)
  }

  private var row: some View {
    HStack(spacing: 0) { buttons }.padding(.horizontal, 6)
  }
}

/// A symbol over its name, as a bar with room for a thumb shows each action.
struct BarLabelStyle: LabelStyle {
  func makeBody(configuration: Configuration) -> some View {
    VStack(spacing: 3) {
      configuration.icon.font(.system(size: 19)).frame(height: 22)
      configuration.title.font(.caption2).lineLimit(1).padding(.horizontal, 3)
    }
    .padding(.horizontal, 5)
    .frame(minWidth: 58, minHeight: 52)
    .contentShape(.rect)
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
  }
}

struct BarButtonStyle: ButtonStyle {
  @Environment(\.isEnabled) private var enabled

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .foregroundStyle(.primary)
      .opacity(configuration.isPressed || !enabled ? 0.4 : 1)
  }
}
