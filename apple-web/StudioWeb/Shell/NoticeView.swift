#if os(iOS)
  import UIKit

  /// A notification from the web app, in glass at the foot of the screen.
  final class NoticeView: UIVisualEffectView {
    private(set) var id: String
    private let icon = UIImageView()
    private let spinner = UIActivityIndicatorView(style: .medium)
    private let words = UILabel()
    private let button = UIButton(configuration: .plain())
    private let act: () -> Void

    init(_ notice: Host.Notice, act: @escaping () -> Void) {
      id = notice.id
      self.act = act
      let glass = UIGlassEffect(style: .regular)
      glass.isInteractive = true
      super.init(effect: glass)
      cornerConfiguration = .capsule(maximumRadius: 26)
      words.font = .preferredFont(forTextStyle: .subheadline)
      words.adjustsFontForContentSizeCategory = true
      words.numberOfLines = 3
      icon.setContentHuggingPriority(.required, for: .horizontal)
      button.setContentCompressionResistancePriority(.required, for: .horizontal)
      button.setContentHuggingPriority(.required, for: .horizontal)
      button.addAction(UIAction { [weak self] _ in self?.act() }, for: .primaryActionTriggered)
      let row = UIStackView(arrangedSubviews: [icon, spinner, words, button])
      row.spacing = 8
      row.alignment = .center
      row.translatesAutoresizingMaskIntoConstraints = false
      contentView.addSubview(row)
      NSLayoutConstraint.activate([
        row.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 16),
        row.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -16),
        row.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 6),
        row.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -6),
        row.heightAnchor.constraint(greaterThanOrEqualToConstant: 34),
      ])
      addGestureRecognizer(UISwipeGestureRecognizer(target: self, action: #selector(leave)).down())
      show(notice)
    }

    required init?(coder: NSCoder) { fatalError() }

    func show(_ notice: Host.Notice) {
      id = notice.id
      words.text = notice.message
      spinner.isHidden = notice.kind != "loading"
      if notice.kind == "loading" { spinner.startAnimating() }
      icon.isHidden = !["error", "gone", "success"].contains(notice.kind)
      icon.image = UIImage(systemName: ["error": "exclamationmark.triangle", "gone": "wifi.slash"][notice.kind] ?? "checkmark.circle")
      icon.tintColor = ["error": .systemRed, "gone": .secondaryLabel][notice.kind] ?? .systemGreen
      button.isHidden = notice.action == nil
      button.configuration?.title = notice.action
      UIAccessibility.post(notification: .announcement, argument: notice.message)
    }

    private var away: CGAffineTransform {
      UIAccessibility.isReduceMotionEnabled ? .identity : CGAffineTransform(translationX: 0, y: 24)
    }

    func arrive() {
      superview?.layoutIfNeeded()
      transform = away
      alpha = 0
      UIView.animate(springDuration: 0.35, bounce: 0.2) {
        self.transform = .identity
        self.alpha = 1
      }
    }

    @objc func leave() {
      UIView.animate(withDuration: 0.2) {
        self.transform = self.away
        self.alpha = 0
      } completion: { _ in
        self.removeFromSuperview()
      }
    }
  }

  extension UISwipeGestureRecognizer {
    fileprivate func down() -> Self {
      direction = .down
      return self
    }
  }
#endif
