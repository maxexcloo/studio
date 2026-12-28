import Combine
import GameController
import SwiftUI

/// Whether there are keys to press: always on a Mac, and on iPhone and iPad while a keyboard is attached.
enum Keyboard {
  static var attached: Bool {
    #if os(macOS)
      true
    #else
      GCKeyboard.coalesced != nil
    #endif
  }

  static var changes: some Publisher<Notification, Never> {
    let center = NotificationCenter.default
    return center.publisher(for: .GCKeyboardDidConnect).merge(with: center.publisher(for: .GCKeyboardDidDisconnect)).receive(on: DispatchQueue.main)
  }
}

/// Every screen's keys, A to Z.
struct ShortcutsView: View {
  @Environment(Session.self) private var session

  private struct Shortcut: Identifiable {
    let keys: String
    let title: String
    var plugin: String?
    var id: String { title }
  }

  private struct Scope: Identifiable {
    let title: String
    var plugin: String?
    let shortcuts: [Shortcut]
    var id: String { title }
  }

  var body: some View {
    Form {
      ForEach(Self.scopes.filter { $0.plugin.map(session.has(plugin:)) ?? true }) { scope in
        Section(scope.title) {
          ForEach(scope.shortcuts.filter { $0.plugin.map(session.has(plugin:)) ?? true }) { shortcut in
            LabeledContent(shortcut.title) { Text(shortcut.keys).monospaced() }
          }
        }
      }
    }
    .formStyle(.grouped)
    .navigationTitle(SettingsPage.shortcuts.title)
  }

  /// What the Mac's lists do with the row the arrow keys are on.
  private static func rows(_ row: String, opens: String = "Open") -> [Shortcut] {
    #if os(macOS)
      [Shortcut(keys: "⌫", title: "Delete the Marked \(row)"), Shortcut(keys: "↩", title: "\(opens) the Marked \(row)")]
    #else
      []
    #endif
  }

  private static let scopes: [Scope] = {
    var scopes = [
      Scope(title: "Characters", shortcuts: [Shortcut(keys: "⌥⌘N", title: "New Character")] + rows("Character", opens: "Edit")),
      Scope(
        title: "Chat", plugin: "chat",
        shortcuts: [
          Shortcut(keys: "⇧⌘C", title: "Copy the Last Reply"),
          Shortcut(keys: "D", title: "Dislike the Focused Result"),
          Shortcut(keys: "↑", title: "Edit Your Last Message, From an Empty Message Box"),
          Shortcut(keys: "⇥", title: "Focus the Newest Result"),
          Shortcut(keys: "F", title: "Like the Focused Result"),
          Shortcut(keys: "⇧⌘O", title: "New Chat"),
          Shortcut(keys: "⌘↩", title: "Save an Edited Message"),
          Shortcut(keys: "⌘K", title: "Search Chats"),
          Shortcut(keys: "↩", title: "Send"),
          Shortcut(keys: "⌥↩", title: "Steer the Reply"),
          Shortcut(keys: "⎋", title: "Stop the Reply, From an Empty Message Box"),
        ] + rows("Chat")),
      Scope(
        title: "Compare", plugin: "compare",
        shortcuts: [
          Shortcut(keys: "0", title: "Clear Winner, or Fit in Split"),
          Shortcut(keys: "⎋", title: "Close"),
          Shortcut(keys: "⌘R", title: "Compare Again"),
          Shortcut(keys: "← →", title: "Move the Divider, in Split"),
          Shortcut(keys: "⌥⌘N", title: "New Comparison"),
          Shortcut(keys: "1–9", title: "Pick a Winner, or Clear It"),
          Shortcut(keys: "+", title: "Zoom In"),
          Shortcut(keys: "−", title: "Zoom Out"),
        ]),
      Scope(
        title: "Composer",
        shortcuts: [
          Shortcut(keys: "⌘↩", title: "Generate"),
          Shortcut(keys: "⇧⌘Z", title: "Redo, in the Mask Editor"),
          Shortcut(keys: "⌘Z", title: "Undo, in the Mask Editor"),
        ]),
      Scope(
        title: "Dream", plugin: "dream",
        shortcuts: [
          Shortcut(keys: "A", title: "Accept"),
          Shortcut(keys: "↑", title: "Details"),
          Shortcut(keys: "D", title: "Dislike"),
          Shortcut(keys: "C", title: "Full Screen"),
          Shortcut(keys: "⎋", title: "Leave Full Screen"),
          Shortcut(keys: "F", title: "Like"),
          Shortcut(keys: "→", title: "The Side After"),
          Shortcut(keys: "←", title: "The Side Before"),
          Shortcut(keys: "Z", title: "Undo"),
          Shortcut(keys: "U", title: "Upscale"),
          Shortcut(keys: "+", title: "Zoom In"),
        ]),
      Scope(
        title: "Item",
        shortcuts: [
          Shortcut(keys: "⌘K", title: "Add to Collection"),
          Shortcut(keys: "⇧⌘E", title: "Animate, or Extend a Video"),
          Shortcut(keys: "⌘⌫", title: "Delete"),
          Shortcut(keys: "⌘I", title: "Details"),
          Shortcut(keys: "⌘D", title: "Dislike"),
          Shortcut(keys: "⌘E", title: "Edit"),
          Shortcut(keys: "⌘L", title: "Like"),
          Shortcut(keys: "⌥⌘O", title: "Open in New Window"),
          Shortcut(keys: "⌘R", title: "Recreate"),
          Shortcut(keys: "⇧⌘R", title: "Run Again"),
        ]),
      Scope(
        title: "Iterate",
        shortcuts: [
          Shortcut(keys: "⌘↓", title: "Go to the Newest Step"),
          Shortcut(keys: "⌥⌘N", title: "New Session"),
          Shortcut(keys: "↩", title: "Run"),
        ] + rows("Session")),
      Scope(
        title: "Storyboards", plugin: "storyboard",
        shortcuts: [Shortcut(keys: "⌥⌘N", title: "New Storyboard, or a New Shot in One")]),
      Scope(
        title: "Studio",
        shortcuts: [
          Shortcut(keys: "⌘0", title: "Activity"),
          Shortcut(keys: "⌘[", title: "Back"),
          Shortcut(keys: "⌘N", title: "Create"),
          Shortcut(keys: "⌘1–⌘5", title: "Go to Each Tab"),
          Shortcut(keys: "⌘?", title: "Keyboard Shortcuts"),
          Shortcut(keys: "⇧⌘N", title: "New Window"),
          Shortcut(keys: "⌘F", title: "Search"),
          Shortcut(keys: "⌘,", title: "Settings"),
          Shortcut(keys: "⌘Z", title: "Undo What Was Just Done"),
        ]),
      Scope(
        title: "Viewer",
        shortcuts: [
          Shortcut(keys: "A", title: "Accept a Dream Discard", plugin: "dream"),
          Shortcut(keys: "⇧←", title: "Back 5 Seconds"),
          Shortcut(keys: "⌫", title: "Delete"),
          Shortcut(keys: "I", title: "Details"),
          Shortcut(keys: "D", title: "Dislike"),
          Shortcut(keys: "E", title: "Edit"),
          Shortcut(keys: "0", title: "Fit"),
          Shortcut(keys: "⇧→", title: "Forward 5 Seconds"),
          Shortcut(keys: "C", title: "Full Screen"),
          Shortcut(keys: "⎋", title: "Leave Full Screen, Close Details, Then the Viewer"),
          Shortcut(keys: "F", title: "Like"),
          Shortcut(keys: "→", title: "Next"),
          Shortcut(keys: "K or Space", title: "Play or Pause"),
          Shortcut(keys: "←", title: "Previous"),
          Shortcut(keys: "P", title: "Recreate in Composer"),
          Shortcut(keys: "R", title: "Run Again"),
          Shortcut(keys: "U", title: "Show the Original or the Upscale, or Upscale"),
          Shortcut(keys: "T", title: "Thumbnails"),
          Shortcut(keys: "+", title: "Zoom In"),
          Shortcut(keys: "−", title: "Zoom Out"),
        ]),
    ]
    let gallery = [
      Shortcut(keys: "⌘C", title: "Copy the Marked or Selected Items"),
      Shortcut(keys: "⌫", title: "Delete the Marked or Selected Items"),
      Shortcut(keys: "D", title: "Dislike the Marked or Selected Items"),
      Shortcut(keys: "⌥⌘F", title: "Filters"),
      Shortcut(keys: "⌘V", title: "Import the Clipboard"),
      Shortcut(keys: "⌘+", title: "Larger Tiles"),
      Shortcut(keys: "⎋", title: "Leave Selecting"),
      Shortcut(keys: "F", title: "Like the Marked or Selected Items"),
      Shortcut(keys: "↩", title: "Open the Marked Item"),
      Shortcut(keys: "⌘A", title: "Select All"),
      Shortcut(keys: "⌘−", title: "Smaller Tiles"),
    ]
    scopes.append(Scope(title: "Gallery", shortcuts: gallery))
    return scopes.sorted { $0.title < $1.title }
  }()
}
