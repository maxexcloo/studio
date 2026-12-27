#if os(macOS)
  import AppKit
  import SwiftUI

  /// The Mac's prompt field. A SwiftUI field that grows lays all of Create out again on every letter; this one
  /// asks for that only when its height changes.
  struct PromptEditor: NSViewRepresentable {
    let composer: Composer
    let title: String
    let hint: String
    /// Changes when a prompt is put in place other than by typing, which the field then shows.
    let version: String
    /// What Return does, unless it starts a new line.
    let enter: () -> Bool
    /// What the up arrow does while there are no words to move through.
    let up: () -> Void

    func makeCoordinator() -> Coordinator { Coordinator(composer) }

    func makeNSView(context: Context) -> Scroller {
      let view = Scroller()
      view.words.delegate = context.coordinator
      context.coordinator.view = view
      return view
    }

    func updateNSView(_ view: Scroller, context: Context) {
      let words = view.words
      (words.enter, words.up) = (enter, up)
      words.hint = hint
      words.setAccessibilityLabel(title)
      guard context.coordinator.shown != version else { return }
      context.coordinator.shown = version
      guard words.string != composer.draft.prompt else { return }
      words.string = composer.draft.prompt
      words.undoManager?.removeAllActions(withTarget: words)
      words.needsDisplay = true
      view.invalidateIntrinsicContentSize()
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: Scroller, context: Context) -> CGSize? {
      guard let width = proposal.width, width.isFinite, width > 0 else { return nil }
      return CGSize(width: width, height: nsView.height(for: width))
    }

    final class Coordinator: NSObject, NSTextViewDelegate {
      let composer: Composer
      weak var view: Scroller?
      var shown = ""

      init(_ composer: Composer) { self.composer = composer }

      func textDidChange(_ notification: Notification) {
        guard let view else { return }
        composer.type(view.words.string)
        view.grow()
      }
    }

    final class Scroller: NSScrollView {
      let words = Words()
      private var drawn = 0.0

      private static let lines = 4.0...14.0

      init() {
        super.init(frame: .zero)
        (drawsBackground, hasVerticalScroller, autohidesScrollers, borderType) = (false, true, true, .noBorder)
        documentView = words
      }

      @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }

      /// Create opens ready to write.
      override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if words.string.isEmpty { window?.makeFirstResponder(words) }
      }

      func height(for width: Double) -> Double {
        let line = words.layoutManager!.defaultLineHeight(for: words.font!)
        let box = (words.string.isEmpty ? " " : words.string as NSString).boundingRect(
          with: CGSize(width: width - 2 * (words.textContainer?.lineFragmentPadding ?? 0), height: .greatestFiniteMagnitude),
          options: [.usesLineFragmentOrigin, .usesFontLeading], attributes: [.font: words.font!])
        drawn = min(max(ceil(box.height / line), Self.lines.lowerBound), Self.lines.upperBound) * line
        return drawn
      }

      /// Asks for another height once the words need one.
      func grow() {
        let before = drawn
        if height(for: bounds.width) != before { invalidateIntrinsicContentSize() }
      }
    }

    /// Plain words, with the hint shown while there are none.
    final class Words: NSTextView {
      var enter: () -> Bool = { false }
      var up: () -> Void = {}
      var hint = "" { didSet { if hint != oldValue { needsDisplay = true } } }

      convenience init() {
        self.init(frame: .zero)
        (isRichText, allowsUndo, drawsBackground) = (false, true, false)
        (isVerticallyResizable, autoresizingMask) = (true, [.width])
        maxSize = CGSize(width: Double.greatestFiniteMagnitude, height: .greatestFiniteMagnitude)
        font = .preferredFont(forTextStyle: .body)
        textColor = .labelColor
        textContainerInset = .zero
        textContainer?.lineFragmentPadding = 0
        textContainer?.widthTracksTextView = true
        setAccessibilityIdentifier("prompt")
      }

      /// Pictures dropped here go to Create, as references.
      override var acceptableDragTypes: [NSPasteboard.PasteboardType] { [.string] }

      override func draw(_ rect: NSRect) {
        super.draw(rect)
        guard string.isEmpty else { return }
        hint.draw(in: bounds, withAttributes: [.font: font!, .foregroundColor: NSColor.placeholderTextColor])
      }

      override func doCommand(by selector: Selector) {
        // Tab goes on to the next control, as in any other field.
        switch selector {
        case #selector(insertNewline(_:)) where NSApp.currentEvent?.modifierFlags.contains(.shift) != true && enter(): break
        case #selector(moveUp(_:)) where string.isEmpty: up()
        case #selector(insertTab(_:)): window?.selectNextKeyView(nil)
        case #selector(insertBacktab(_:)): window?.selectPreviousKeyView(nil)
        default: super.doCommand(by: selector)
        }
      }
    }
  }
#endif
