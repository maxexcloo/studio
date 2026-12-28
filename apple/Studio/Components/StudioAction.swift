import SwiftUI

/// What can be done to a thing, named and drawn one way in bars, menus, swipes, the menu bar and Shortcuts,
/// in the order every screen lists them.
enum StudioAction: String, CaseIterable, Identifiable {
  case accept, like, dislike
  case edit, animate, recreate, runAgain, iterate, upscale
  case compare, chat, collect, project
  case share, save, copy, copyLink
  case details, report
  case delete
  // What screens and records have beside them.
  case open, change, rename, create, newChat, showInGallery, select, sortFilter, revoke, undo, more

  var id: Self { self }

  /// Its name on a button.
  var title: String {
    switch self {
    case .accept: "Accept"
    case .like: "Like"
    case .dislike: "Dislike"
    case .edit, .change: "Edit"
    case .animate: "Animate"
    case .recreate: "Recreate"
    case .runAgain: "Run Again"
    case .iterate: "Iterate"
    case .upscale: "Upscale"
    case .compare: "Compare"
    case .chat: "Chat"
    case .collect: "Collect"
    case .project: "Project"
    case .share: "Share"
    case .save: "Save"
    case .copy: "Copy"
    case .copyLink: "Copy Link"
    case .details: "Details"
    case .report: "Report"
    case .delete: "Delete"
    case .open: "Open in New Window"
    case .rename: "Rename"
    case .create: "Open in Create"
    case .newChat: "New Chat"
    case .showInGallery: "Show in Gallery"
    case .select: "Select"
    case .sortFilter: "Sort & Filter"
    case .revoke: "Revoke Link"
    case .undo: "Undo"
    case .more: "More"
    }
  }

  /// Its name in a menu, which has room to say more, with "…" where something is asked for first.
  var menuTitle: String {
    switch self {
    case .edit, .animate, .recreate, .report, .change, .rename, .share: title + "…"
    case .iterate: "Continue in Iterate"
    case .chat: "Chat About This"
    case .collect: "Add to Collection…"
    case .project: "Add to Dream Project…"
    case .save: Session.saveTitle
    default: title
    }
  }

  var symbol: String {
    switch self {
    case .accept: "checkmark"
    case .like: "hand.thumbsup"
    case .dislike: "hand.thumbsdown"
    case .edit: "paintbrush"
    case .animate: "film"
    case .recreate: "arrow.clockwise"
    case .runAgain: "shuffle"
    case .iterate: "arrow.trianglehead.2.clockwise"
    case .upscale: "arrow.up.left.and.arrow.down.right"
    case .compare: "rectangle.split.2x1"
    case .chat: "bubble.left"
    case .collect: "folder.badge.plus"
    case .project: "moon.stars"
    case .share: "square.and.arrow.up"
    case .save: "square.and.arrow.down"
    case .copy: "document.on.document"
    case .copyLink: "link"
    case .details: "info.circle"
    case .report: "flag"
    case .delete: "trash"
    case .open: "macwindow.badge.plus"
    case .change, .rename: "pencil"
    case .create: "sparkles"
    case .newChat: "square.and.pencil"
    case .showInGallery: "photo.on.rectangle.angled"
    case .select: "checkmark.circle"
    case .sortFilter: "line.3.horizontal.decrease"
    case .revoke: "minus.circle"
    case .undo: "arrow.uturn.backward"
    case .more: "ellipsis"
    }
  }

  var role: ButtonRole? { self == .delete || self == .revoke ? .destructive : nil }

  /// Its key in the menu bar.
  var key: KeyboardShortcut? {
    switch self {
    case .edit: KeyboardShortcut("e")
    case .animate: KeyboardShortcut("e", modifiers: [.command, .shift])
    case .recreate: KeyboardShortcut("r")
    case .runAgain: KeyboardShortcut("r", modifiers: [.command, .shift])
    case .like: KeyboardShortcut("l")
    case .dislike: KeyboardShortcut("d")
    case .collect: KeyboardShortcut("k")
    case .open: KeyboardShortcut("o", modifiers: [.command, .option])
    case .delete: KeyboardShortcut(.delete)
    default: nil
    }
  }
}

extension Label where Title == Text, Icon == Image {
  init(_ action: StudioAction, _ title: String? = nil) { self.init(title ?? action.title, systemImage: action.symbol) }
}

extension Button where Label == SwiftUI.Label<Text, Image> {
  /// `asks` is for one that asks first, whose row stays where it is when swiped.
  init(_ action: StudioAction, _ title: String? = nil, asks: Bool = false, perform: @escaping () -> Void) {
    self.init(title ?? action.title, systemImage: action.symbol, role: asks ? nil : action.role, action: perform)
  }
}

extension Menu where Label == SwiftUI.Label<Text, Image> {
  init(_ action: StudioAction, _ title: String? = nil, @ViewBuilder content: () -> Content) {
    self.init(title ?? action.title, systemImage: action.symbol, content: content)
  }
}

extension MenuRow {
  static func button(_ action: StudioAction, _ title: String? = nil, _ run: @escaping () -> Void) -> Self {
    Self(title: title ?? action.menuTitle, symbol: action.symbol, destructive: action.role == .destructive, action: action, does: .run(run))
  }
}
