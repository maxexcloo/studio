import StudioKit
import SwiftUI

/// What can be done to an item from a bar, in the order every screen shows it.
enum ItemAction: String, CaseIterable, Identifiable {
  case like, dislike, edit, animate, recreate, upscale, share, collect

  var id: Self { self }

  func suits(_ item: StoreMedia, in session: Session) -> Bool {
    switch self {
    case .edit, .animate: item.kind != "audio"
    case .upscale: session.canUpscale(item)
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
    case .like:
      Button("Like", systemImage: item.liked ? "hand.thumbsup.fill" : "hand.thumbsup") { session.rate(item, .star) }
        .tint(item.liked ? .green : nil)
        .accessibilityAddTraits(item.liked ? .isSelected : [])
        .sensoryFeedback(.selection, trigger: item.liked)
        .help(item.liked ? "Undo Like" : "Like")
    case .dislike:
      Button("Dislike", systemImage: item.disliked ? "hand.thumbsdown.fill" : "hand.thumbsdown") { session.rate(item, .hide) }
        .tint(item.disliked ? .red : nil)
        .accessibilityAddTraits(item.disliked ? .isSelected : [])
        .sensoryFeedback(.selection, trigger: item.disliked)
        .help(item.disliked ? "Undo Dislike" : "Dislike")
    case .edit:
      Button("Edit", systemImage: "paintbrush") { create(.edit(item.id)) }.help("Edit")
    case .animate:
      Button(item.kind == "video" ? "Extend" : "Animate", systemImage: "film") { create(.animate(item.id)) }
        .help(item.kind == "video" ? "Extend" : "Animate")
    case .recreate:
      Button("Recreate", systemImage: "arrow.clockwise") { create(.recreate(item.id)) }.help("Recreate")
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
      ShareLink(item: MediaFile(item: item, client: session.account.client), preview: SharePreview(item.label))
        .help("Share")
    case .collect:
      Button("Collect", systemImage: "folder.badge.plus") { router.sheet = .collections([item.id]) }
        .help("Add to Collection")
    }
  }

  private struct Shown: Equatable {
    let id: Int
    let upscale: Int?
  }

  private func create(_ start: ComposerStart) { router.sheet = .composer(start) }
}

/// An item's main actions in view, for the foot of a picture or a card. It scrolls sideways where they don't fit.
struct ItemBar<Trailing: View>: View {
  @Environment(Session.self) private var session
  let item: StoreMedia
  var actions = ItemAction.allCases
  /// The screen's own buttons, after the item's.
  @ViewBuilder var trailing: Trailing

  var body: some View {
    ScrollView(.horizontal) {
      HStack(spacing: 0) {
        ForEach(actions.filter { $0.suits(item, in: session) }) { ItemActionButton(action: $0, item: item) }
        trailing
      }
      .padding(.horizontal, 6)
    }
    .scrollIndicators(.hidden)
    .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
    .buttonStyle(BarButtonStyle())
    .menuStyle(.button)
    .labelStyle(BarLabelStyle())
    .fixedSize(horizontal: false, vertical: true)
    .clipShape(.capsule)
    .glassEffect(.regular.interactive(), in: .capsule)
    .accessibilityElement(children: .contain)
    .accessibilityLabel("Actions")
  }
}

extension ItemBar where Trailing == EmptyView {
  init(item: StoreMedia, actions: [ItemAction] = ItemAction.allCases) {
    self.init(item: item, actions: actions) {}
  }
}

/// A symbol over its name, as a bar with room for a thumb shows each action.
private struct BarLabelStyle: LabelStyle {
  func makeBody(configuration: Configuration) -> some View {
    VStack(spacing: 3) {
      configuration.icon.font(.system(size: 19)).frame(height: 22)
      configuration.title.font(.caption2).lineLimit(1)
    }
    .frame(minWidth: 58, minHeight: 52)
    .contentShape(.rect)
    .dynamicTypeSize(...DynamicTypeSize.accessibility1)
  }
}

private struct BarButtonStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .foregroundStyle(.tint)
      .opacity(configuration.isPressed ? 0.5 : 1)
  }
}
