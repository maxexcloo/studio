import SwiftUI

#if os(iOS)
  import UIKit
  typealias PlatformColor = UIColor
#else
  import AppKit
  typealias PlatformColor = NSColor
#endif

/// The web app's colours, kept so the next launch paints them before the page does.
struct Look: Equatable {
  var accent: PlatformColor
  var background: PlatformColor
  /// The scheme it is held to, or none where it follows the system's.
  var scheme: ColorScheme?

  init(_ theme: Host.Theme) {
    accent = PlatformColor(hex: theme.accent)
    background = PlatformColor(hex: theme.background)
    scheme = theme.mode == "auto" ? nil : theme.dark ? .dark : .light
  }

  private init() {
    #if os(iOS)
      (accent, background) = (.tintColor, .systemBackground)
    #else
      (accent, background) = (.controlAccentColor, .windowBackgroundColor)
    #endif
  }

  #if os(iOS)
    /// The status bar that reads on a page of its own.
    var bar: UIStatusBarStyle { scheme == .dark ? .lightContent : scheme == .light ? .darkContent : .default }
  #endif

  static var kept: Look {
    guard let data = UserDefaults.standard.data(forKey: "theme"), let theme = try? JSONDecoder().decode(Host.Theme.self, from: data)
    else { return Look() }
    var look = Look(theme)
    // Kept in the other scheme, its background would flash.
    if look.scheme == nil { look.background = Look().background }
    return look
  }
}

extension PlatformColor {
  convenience init(hex: String) {
    let value = UInt32(hex.dropFirst(), radix: 16) ?? 0
    let part = { (shift: UInt32) in CGFloat(value >> shift & 255) / 255 }
    self.init(red: part(16), green: part(8), blue: part(0), alpha: 1)
  }
}
