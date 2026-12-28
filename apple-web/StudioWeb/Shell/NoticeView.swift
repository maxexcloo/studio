#if os(iOS)
  import UIKit

  /// A notification from the web app, in glass under the bar.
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
      addGestureRecognizer(UISwipeGestureRecognizer(target: self, action: #selector(leave)).up())
      show(notice)
    }

    required init?(coder: NSCoder) { fatalError() }

    func show(_ notice: Host.Notice) {
      id = notice.id
      words.text = notice.message
      spinner.isHidden = notice.kind != "loading"
      if notice.kind == "loading" { spinner.startAnimating() }
      icon.isHidden = !["error", "success"].contains(notice.kind)
      icon.image = UIImage(systemName: notice.kind == "error" ? "exclamationmark.circle.fill" : "checkmark.circle.fill")
      icon.tintColor = notice.kind == "error" ? .systemRed : .systemGreen
      button.isHidden = notice.action == nil
      button.configuration?.title = notice.action
      UIAccessibility.post(notification: .announcement, argument: notice.message)
    }

    func arrive(in view: UIView, below bar: UIView?) {
      translatesAutoresizingMaskIntoConstraints = false
      view.addSubview(self)
      NSLayoutConstraint.activate([
        centerXAnchor.constraint(equalTo: view.centerXAnchor),
        widthAnchor.constraint(lessThanOrEqualTo: view.widthAnchor, constant: -32),
        widthAnchor.constraint(lessThanOrEqualToConstant: 480),
        topAnchor.constraint(equalTo: view.topAnchor, constant: (bar.map { $0.convert($0.bounds, to: view).maxY } ?? 60) + 6),
      ])
      view.layoutIfNeeded()
      transform = CGAffineTransform(translationX: 0, y: -24)
      alpha = 0
      UIView.animate(springDuration: 0.35, bounce: 0.2) {
        self.transform = .identity
        self.alpha = 1
      }
    }

    @objc func leave() {
      UIView.animate(withDuration: 0.2) {
        self.transform = CGAffineTransform(translationX: 0, y: -24)
        self.alpha = 0
      } completion: { _ in
        self.removeFromSuperview()
      }
    }
  }

  extension UISwipeGestureRecognizer {
    fileprivate func up() -> Self {
      direction = .up
      return self
    }
  }
#endif
