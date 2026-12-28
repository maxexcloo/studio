import StudioKit
import SwiftUI

extension StudioAction {
  /// What an item's bar holds, in every action's one order.
  static let bar: [Self] = [.accept, .like, .dislike, .edit, .animate, .recreate, .iterate, .upscale, .chat, .collect, .share, .save]

  /// Whether an item can have it done, from a bar.
  func suits(_ item: StoreMedia, in session: Session) -> Bool {
    switch self {
    case .edit, .animate: item.kind != "audio"
    case .iterate: item.kind == "image" && !item.prompt.isEmpty
    case .upscale: session.canUpscale(item)
    case .chat: item.kind != "audio" && session.offers(.chats)
    case .project: item.kind != "audio" && session.has(plugin: "dream")
    case .save: session.canSave(item)
    // One of Dream's discards.
    case .accept: session.has(plugin: "dream") && session.dream.discarded.contains(item.id)
    case .like, .dislike, .recreate, .collect, .share, .report: true
    default: false
    }
  }

  /// Its name for an item: a video is extended rather than animated.
  func title(for item: StoreMedia?) -> String { self == .animate && item?.kind == "video" ? "Extend" : title }
}

/// One action on an item, as a button for a bar or a toolbar. The style around it decides whether its name shows.
struct ItemActionButton: View {
  @Environment(Session.self) private var session
  @Environment(Router.self) private var router
  let action: StudioAction
  let item: StoreMedia
  @State private var versions: [StoreUpscale] = []

  var body: some View {
    switch action {
    case .accept:
      Button(.accept) { session.dream.accept([item.id]) }.help("Accept")
    case .like:
      Button { session.rate(item, .star) } label: { RatingLabel(action: .like, on: item.liked) }
        .accessibilityAddTraits(item.liked ? .isSelected : [])
        .sensoryFeedback(.toggled, trigger: item.liked)
        .help(item.liked ? "Undo Like" : "Like")
    case .dislike:
      Button { session.rate(item, .hide) } label: { RatingLabel(action: .dislike, on: item.disliked) }
        .accessibilityAddTraits(item.disliked ? .isSelected : [])
        .sensoryFeedback(.toggled, trigger: item.disliked)
        .help(item.disliked ? "Undo Dislike" : "Dislike")
    case .edit:
      Button(.edit) { change(.edit) }.help("Edit")
    case .animate:
      Button(.animate, action.title(for: item)) { change(.animate) }.help(action.title(for: item))
    case .recreate:
      Button(.recreate) { change(.recreate) }.help("Recreate")
    case .iterate:
      Button(.iterate) { router.open(.trail(Trail.fresh(from: item.id))) }
        .help("Continue in Iterate")
    case .chat:
      Button(.chat) { router.open(.newChat(ChatStart(pictures: [item.id]))) }.help("Chat About This")
    case .save:
      Button(.save) { session.save([item]) }.help(Session.saveTitle)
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
      Button(.collect) { router.sheet = .collections([item.id]) }.help("Add to Collection")
    case .project:
      Button(.project) { router.sheet = .projects([item.id]) }.help("Add to Dream Project")
    case .report:
      Button(.report) { router.sheet = .report(item.id) }.help("Report")
    default: EmptyView()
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
  let action: StudioAction
  let on: Bool

  var body: some View {
    Label {
      Text(action.title)
    } icon: {
      Image(systemName: on ? action.symbol + ".fill" : action.symbol)
        .foregroundStyle(on ? AnyShapeStyle(action == .like ? Color.green : .red) : AnyShapeStyle(.primary))
        .contentTransition(.symbolEffect(.replace))
        .moves(with: on)
    }
  }
}

/// An item's main actions in view, for the foot of a picture or a card: Share at its start, and Delete at its end where
/// the screen offers it.
struct ItemBar<Trailing: View>: View {
  @Environment(Session.self) private var session
  let item: StoreMedia
  var actions = StudioAction.bar
  var glass = true
  var delete: (() -> Void)?
  /// The screen's own buttons, after the item's.
  @ViewBuilder var trailing: Trailing

  var body: some View {
    ActionBar(glass: glass) {
      ForEach(actions.filter { $0 != .share && $0.suits(item, in: session) }) { ItemActionButton(action: $0, item: item) }
      trailing
    } share: {
      if actions.contains(.share) { ItemActionButton(action: .share, item: item) }
    } delete: {
      if let delete { Button(.delete, asks: true, perform: delete) }
    }
    .accessibilityLabel("Actions")
  }
}

extension ItemBar where Trailing == EmptyView {
  init(item: StoreMedia, actions: [StudioAction] = StudioAction.bar, glass: Bool = true, delete: (() -> Void)? = nil) {
    self.init(item: item, actions: actions, glass: glass, delete: delete) {}
  }
}
