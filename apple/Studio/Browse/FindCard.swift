import StudioKit
import SwiftUI

/// What a grid's cell shows, emptied for the next.
protocol FindShowing: AnyObject {
  func clear()
}

extension FindTileView: FindShowing {}

/// A find in a feed: its picture, name and actions, or its words where it has no picture. The system's own
/// views, as the tiles are.
final class FindCardView: NativeView, FindShowing {
  enum Action: Int { case like, dislike }

  let tile = FindTileView(frame: .zero)
  var act: (Action) -> Void = { _ in }
  var choices: () -> [MenuGroup] = { [] }

  private let title = TileText.label(lines: 2)
  private let byline = TileText.label(lines: 1)
  private let status = TileText.label(lines: 1)
  private let words = TileText.label(lines: 0)
  private let counts = TileText.label(lines: 1)
  private let tick = TileText.label(lines: 1)
  #if os(iOS)
    private let like = UIButton(type: .system)
    private let dislike = UIButton(type: .system)
    private let more = UIButton(type: .system)
  #else
    private let like = NSButton()
    private let dislike = NSButton()
    private let more = NSButton()
  #endif

  private var find: Find?
  private var marks: FindMarks?
  private var look: FindTileView.Look?
  private var text: String?
  private var footer = 0.0

  private static let quiet = NativeColor.secondaryLabelColor
  private static let main = NativeColor.labelColor

  override init(frame: CGRect) {
    super.init(frame: frame)
    for part in [tile, words, title, byline, status, counts, tick, like, dislike, more] as [NativeView] { addSubview(part) }
    #if os(iOS)
      clipsToBounds = true
      for (button, action) in [(like, Action.like), (dislike, .dislike)] {
        button.addAction(UIAction { [weak self] _ in self?.act(action) }, for: .primaryActionTriggered)
      }
      more.showsMenuAsPrimaryAction = true
      more.menu = UIMenu(children: [
        UIDeferredMenuElement.uncached { [weak self] show in show(MenuGroup.menu(self?.choices() ?? []) { _ in }.children) }
      ])
      dress(more, "ellipsis", "More")
    #else
      wantsLayer = true
      layer?.masksToBounds = true
      for button in [like, dislike, more] {
        button.isBordered = false
        button.imagePosition = .imageOnly
        button.target = self
      }
      (like.action, dislike.action, more.action) = (#selector(rate), #selector(rate), #selector(open))
      dislike.tag = Action.dislike.rawValue
      dress(more, "ellipsis", "More")
    #endif
  }

  required init?(coder: NSCoder) { fatalError("made in code") }

  #if os(iOS)
    private func dress(_ button: UIButton, _ symbol: String, _ name: String, on: Bool = false) {
      let font = TileText.font(.subheadline, false)
      button.setImage(UIImage(systemName: symbol, withConfiguration: UIImage.SymbolConfiguration(font: font)), for: .normal)
      button.tintColor = on ? .systemGreen : .secondaryLabel
      button.accessibilityLabel = name
      button.accessibilityTraits = on ? [.button, .selected] : .button
    }

    override func layoutSubviews() {
      super.layoutSubviews()
      place()
    }
  #else
    override var isFlipped: Bool { true }

    private func dress(_ button: NSButton, _ symbol: String, _ name: String, on: Bool = false) {
      button.image = NSImage(systemSymbolName: symbol, accessibilityDescription: name)
      button.symbolConfiguration = .init(textStyle: .body)
      button.contentTintColor = on ? .systemGreen : .secondaryLabelColor
      button.setAccessibilityLabel(name)
      button.setAccessibilitySelected(on)
      button.toolTip = name
    }

    @objc private func rate(_ sender: NSButton) { Action(rawValue: sender.tag).map(act) }
    @objc private func open(_ sender: NSButton) {
      MenuGroup.menu(choices()) { _ in }.popUp(positioning: nil, at: CGPoint(x: 0, y: sender.bounds.maxY + 4), in: sender)
    }

    override func layout() {
      super.layout()
      place()
    }

    override func viewDidChangeEffectiveAppearance() {
      super.viewDidChangeEffectiveAppearance()
      paint()
    }
  #endif

  private func paint() {
    #if os(iOS)
      backgroundColor = footer > 0 ? .secondarySystemBackground : .quaternarySystemFill
      layer.cornerRadius = footer > 0 ? 14 : 0
    #else
      effectiveAppearance.performAsCurrentDrawingAppearance {
        layer?.backgroundColor = (footer > 0 ? NSColor.secondarySystemFill : .quaternarySystemFill).cgColor
      }
      layer?.cornerRadius = footer > 0 ? 14 : 0
    #endif
  }

  // MARK: Showing

  /// `footer` is what a feed adds under a picture, and none among tiles, where a card has no actions.
  func show(_ find: Find, marks: FindMarks, look: FindTileView.Look, size: CGSize, footer: Double, words text: String?, session: Session) {
    let pictured = !find.pictures.isEmpty
    tile.isHidden = !pictured
    if pictured {
      var bare = look
      bare.captions = false
      tile.show(find, marks: marks, look: bare, size: CGSize(width: size.width, height: size.height - footer), session: session)
    }
    guard find != self.find || marks != self.marks || look != self.look || footer != self.footer || text != self.text else { return }
    (self.find, self.marks, self.look, self.footer, self.text) = (find, marks, look, footer, text)

    title.write(TileText.text([.words(find.title)], .subheadline, color: Self.main))
    byline.write(TileText.text([.words(find.byline)], .caption1, heavy: false, color: Self.quiet))
    write(words, pictured ? nil : text.map { TileText.text([.words($0)], .footnote, heavy: false, color: Self.quiet) })
    write(status, pictured ? nil : marks.status.map { TileText.text([.words($0)], .caption1, color: marks.good ? .systemGreen : Self.quiet) })
    write(tick, pictured ? nil : look.selected.map {
      TileText.text([.symbol($0 ? "checkmark.circle.fill" : "circle")], .title3, color: $0 ? .systemTeal : Self.quiet)
    })

    var numbers: [TileText.Piece] = []
    if let comments = find.comments { numbers += [.symbol("bubble.right"), .words(TileText.short(comments) + "  ")] }
    if let likes = find.likes { numbers += [.symbol(find.site == .reddit ? "arrow.up" : "hand.thumbsup"), .words(TileText.short(likes))] }
    write(counts, footer > 0 && !numbers.isEmpty ? TileText.text(numbers, .caption1, heavy: false, color: Self.quiet) : nil)
    for button in [like, dislike, more] { button.isHidden = footer == 0 }
    if footer > 0 {
      dress(like, marks.liked ? "hand.thumbsup.fill" : "hand.thumbsup", "Like", on: marks.liked)
      dress(dislike, "hand.thumbsdown", "Dislike")
    }
    paint()
    say(find, marks, pictured, selected: look.selected == true)
    #if os(iOS)
      setNeedsLayout()
    #else
      needsLayout = true
    #endif
  }

  func clear() {
    tile.clear()
    find = nil
  }

  private func write(_ label: TileLabel, _ text: NSAttributedString?) {
    label.isHidden = text == nil
    if let text { label.write(text) }
  }

  /// The picture, or the name where there is none, stands for the find beside the card's buttons.
  private func say(_ find: Find, _ marks: FindMarks, _ pictured: Bool, selected: Bool) {
    let numbers = [find.comments.map { "\($0) comments" }, find.likes.map { "\($0) \(find.site == .reddit ? "points" : "likes")" }].compactMap(\.self)
    let value = ([marks.value(of: find)] + numbers).filter { !$0.isEmpty }.joined(separator: ", ")
    let label = [find.label, pictured ? nil : text].compactMap(\.self).joined(separator: ", ")
    for (part, on) in [(tile, pictured), (title, !pictured)] as [(NativeView, Bool)] {
      #if os(iOS)
        part.isAccessibilityElement = on
        part.accessibilityIdentifier = on ? "find" : nil
        (part.accessibilityLabel, part.accessibilityValue) = (label, value)
        part.accessibilityTraits = selected ? [.button, .selected] : .button
      #else
        part.setAccessibilityElement(on)
        part.setAccessibilityRole(.button)
        part.setAccessibilityIdentifier(on ? "find" : "")
        part.setAccessibilityLabel(label)
        part.setAccessibilityValue(value)
        part.setAccessibilitySelected(selected)
      #endif
    }
  }

  // MARK: Placing

  private func place() {
    let (bounds, edge) = (bounds, 12.0)
    guard bounds.width > 0 else { return }
    tile.frame = CGRect(x: 0, y: 0, width: bounds.width, height: bounds.height - footer)
    var room = bounds.width - edge * 2
    if !tick.isHidden {
      let size = TileText.fit(tick, room)
      tick.frame = CGRect(x: bounds.maxX - edge - size.width, y: edge, width: size.width, height: size.height)
      room -= size.width + 8
    }
    var y = (tile.isHidden ? 0 : bounds.height - footer) + edge
    for label in [title, byline, status] where !label.isHidden {
      let size = TileText.fit(label, room)
      label.frame = CGRect(x: edge, y: y, width: room, height: size.height)
      y += size.height + 3
    }
    let low = bounds.height - (footer > 0 ? 44 : edge)
    if !words.isHidden {
      let width = bounds.width - edge * 2
      words.frame = CGRect(x: edge, y: y, width: width, height: max(0, min(TileText.fit(words, width).height, low - y)))
    }
    guard footer > 0 else { return }
    let (side, middle) = (44.0, bounds.height - 24)
    // Each button is as large as a thumb, its symbol in line with the words.
    like.frame = CGRect(x: 0, y: middle - side / 2, width: side, height: side)
    dislike.frame = CGRect(x: side - 4, y: middle - side / 2, width: side, height: side)
    more.frame = CGRect(x: bounds.width - side, y: middle - side / 2, width: side, height: side)
    if !counts.isHidden {
      let size = TileText.fit(counts, bounds.width - side * 3)
      counts.frame = CGRect(x: bounds.width - side - 4 - size.width, y: middle - size.height / 2, width: size.width, height: size.height)
    }
  }
}

#if os(iOS)
  extension UIColor {
    fileprivate static var labelColor: UIColor { .label }
    fileprivate static var secondaryLabelColor: UIColor { .secondaryLabel }
  }
#endif
