#if os(iOS)
  import SwiftUI
  import UIKit
  import WebKit

  /// One level of a tab: the page while it shows, else a picture of it as it was left.
  final class PlaceController: UIViewController, UISearchBarDelegate {
    private unowned let shell: TabsController
    var level: String
    private var picture: UIView?
    private var standIn: UIHostingController<Unreachable>?
    private var bars = Bars()
    private var state: Host.State?

    init(shell: TabsController, level: String) {
      self.shell = shell
      self.level = level
      super.init(nibName: nil, bundle: nil)
      navigationItem.largeTitleDisplayMode = .never
      navigationItem.backButtonDisplayMode = .minimal
    }

    required init?(coder: NSCoder) { fatalError() }

    override func viewDidLoad() {
      super.viewDidLoad()
      view.backgroundColor = shell.page.look.background
      if shell.page.phase == .opening, let image = UIImage(contentsOfFile: StudioPage.picture.path()) {
        // The page as it was left, until it has drawn.
        let held = UIImageView(image: image)
        held.contentMode = .top
        held.clipsToBounds = true
        cover(with: held)
      }
    }

    override func viewWillTransition(to size: CGSize, with coordinator: any UIViewControllerTransitionCoordinator) {
      super.viewWillTransition(to: size, with: coordinator)
      // A picture taken at another size no longer fits.
      if view.window == nil { uncover() }
    }

    /// Takes the page in, beneath the picture of it as it was left where `covered`.
    func take(_ web: WKWebView, covered: Bool = false) {
      loadViewIfNeeded()
      web.frame = view.bounds
      web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      view.insertSubview(web, at: 0)
      setContentScrollView(web.scrollView)
      if covered, picture == nil {
        let blank = UIView()
        blank.backgroundColor = shell.page.look.background
        cover(with: blank)
      }
    }

    /// Keeps a picture of the page as it is now over it.
    func hold() {
      guard shell.page.view.superview === view, let shot = shell.page.view.snapshotView(afterScreenUpdates: false) else { return }
      cover(with: shot)
    }

    private func cover(with next: UIView) {
      picture?.removeFromSuperview()
      next.frame = view.bounds
      next.autoresizingMask = [.flexibleWidth, .flexibleHeight]
      next.isUserInteractionEnabled = false
      picture = next
      view.addSubview(next)
    }

    func uncover() {
      picture?.removeFromSuperview()
      picture = nil
    }

    /// Shows why there is no page, where there is none, and drops the launch's picture once there is.
    func stand(for page: StudioPage) {
      view.backgroundColor = page.look.background
      standIn?.view.removeFromSuperview()
      standIn?.removeFromParent()
      standIn = nil
      switch page.phase {
      case .opening: break
      case .shown: uncover()
      case .failed(let offline):
        uncover()
        let host = UIHostingController(rootView: Unreachable(page: page, offline: offline))
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)
        standIn = host
      }
    }

    func show(_ next: Host.State) {
      guard next != state else { return }
      state = next
      bars.draw(next, on: navigationItem, page: shell.page, search: self)
    }

    // MARK: Search

    func searchBar(_ bar: UISearchBar, textDidChange text: String) {
      if let search = state?.search { shell.page.search(search.id, text) }
    }

    func searchBarSearchButtonClicked(_ bar: UISearchBar) { bar.resignFirstResponder() }
  }
#endif
