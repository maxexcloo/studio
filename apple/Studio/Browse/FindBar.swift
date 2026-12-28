import StudioKit
import SwiftUI

/// What is done to a find most, in the one order the viewer, a model and a post all have it. On iPhone it all fits
/// the foot bar, and `⋯` has the rest.
struct FindActions: View {
  @Environment(Session.self) private var session
  @Environment(\.horizontalSizeClass) private var sizeClass
  let find: Find
  var index = 0

  private var browse: BrowseStore { session.browse }
  private var picture: FindPicture? { find.pictures.indices.contains(index) ? find.pictures[index] : nil }
  private var isModel: Bool { if case .model = find { true } else { false } }

  var body: some View {
    let liked = browse.liked(find), hidden = browse.hidden(find)
    Button { browse.toggleLike([find]) } label: { RatingLabel(action: .like, on: liked) }
      .accessibilityAddTraits(liked ? .isSelected : [])
      .sensoryFeedback(.toggled, trigger: liked)
      .help(liked ? "Undo Like" : "Like")
    Button { browse.toggleHidden([find]) } label: { RatingLabel(action: .dislike, on: hidden) }
      .accessibilityAddTraits(hidden ? .isSelected : [])
      .help(hidden ? "Undo Dislike" : "Dislike")
    if let picture {
      if !isModel {
        Button(.edit) { Task { await browse.edit(find, index) } }.help("Edit")
        if !picture.video { Button(.animate) { Task { await browse.animate(find, index) } }.help("Animate") }
      }
      Button(.recreate) { Task { await browse.recreate(find, index) } }.help("Recreate")
      if !isModel { ImportButton(find: find, index: index) }
    }
    if sizeClass != .compact || picture == nil || isModel { FindKeeping(find: find) }
  }
}

/// Brings a picture into the gallery, or opens the one there.
struct ImportButton: View {
  @Environment(Session.self) private var session
  let find: Find
  var index = 0

  var body: some View {
    if let id = session.browse.imported(find, index) {
      Button("Gallery", systemImage: StudioAction.showInGallery.symbol) { session.router.open(.item(ItemRoute(id: id))) }
        .help("Show in Gallery")
    } else {
      AsyncButton { await session.browse.importOne(find, index) } label: { Label("Import", systemImage: "square.and.arrow.down") }
        .help("Import")
    }
  }
}

extension View {
  /// A find's actions and menu: a bar at the foot on iPhone, and in the toolbar where there is room.
  func acts(on find: Find?) -> some View { modifier(FindActing(find: find)) }
}

private struct FindActing: ViewModifier {
  @Environment(Session.self) private var session
  @Environment(\.horizontalSizeClass) private var sizeClass
  let find: Find?

  func body(content: Content) -> some View {
    content
      .safeAreaBar(edge: .bottom) {
        if sizeClass == .compact, let find { ActionBar { FindActions(find: find) }.padding(.horizontal, 12).padding(.bottom, 8) }
      }
      .toolbar {
        if let find {
          ToolbarItemGroup(placement: .primaryAction) {
            if sizeClass != .compact { FindActions(find: find) }
            Menu(.more) { FindMenu(find: find) }
          }
        }
      }
      .menuBar { find.map { FindRows(session: session, finds: [$0]).whole() } ?? [] }
  }
}
