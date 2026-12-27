import SwiftUI

/// Counts the frames a screen drops, the same way for every feature: built with MEASURE, which
/// `Scripts/measure.sh` sets, and empty otherwise. Any scrolling is counted by itself; a transition or a
/// swipe is counted by calling `watch` as it starts.
#if MEASURE
  import OSLog
  import QuartzCore

  enum Meter {
    private static let log = Logger(subsystem: "com.excloo.studio.meter", category: "meter")
    private static var marked: Set<String> = []
    private static var counter: Counter?

    private static func say(_ text: String) { log.notice("METER \(text, privacy: .public)") }

    /// Logs the time since the process began, once for each name.
    static func mark(_ name: String) {
      guard marked.insert(name).inserted else { return }
      var info = kinfo_proc()
      var size = MemoryLayout<kinfo_proc>.stride
      var mib = [CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()]
      sysctl(&mib, 4, &info, &size, nil, 0)
      let began = info.kp_proc.p_starttime
      let start = Double(began.tv_sec) + Double(began.tv_usec) / 1e6
      say("\(name) \(Int((Date.now.timeIntervalSince1970 - start) * 1000)) ms")
    }

    /// Counts frames for a moment from now, as something moves, or as `moves` moves it by each frame's time.
    static func watch(_ name: String, for seconds: Double = 0.8, moves: ((Double) -> Void)? = nil) {
      #if os(macOS)
        guard let view = NSApp.windows.first(where: \.isVisible)?.contentView else { return }
        count(name, on: view)
      #else
        count(name)
      #endif
      counter?.moves = moves
      let mine = counter
      Task {
        try? await Task.sleep(for: .seconds(seconds))
        if counter === mine { finish() }
      }
    }

    private static func finish() {
      if let report = counter?.finish() { say(report) }
      counter = nil
    }

    #if os(iOS)
      private static var scrolling: CFRunLoopObserver?

      private static func count(_ name: String) {
        finish()
        let next = Counter(name: name)
        let link = CADisplayLink(target: next, selector: #selector(Counter.frame))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
        next.start(link)
        counter = next
      }

      static func start() {
        // The run loop tracks while a finger drags and while the scroll runs on after it.
        let mode = CFRunLoopMode(RunLoop.Mode.tracking.rawValue as CFString)
        scrolling = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity([.entry, .exit]).rawValue, true, 0) { _, activity in
          MainActor.assumeIsolated { if activity == .entry { if counter == nil { count("scroll") } } else { settle() } }
        }
        CFRunLoopAddObserver(CFRunLoopGetMain(), scrolling, mode)
      }

      /// Tracking stops and starts within one scroll, so it ends only once it has stayed stopped.
      private static func settle() {
        let mine = counter
        Task {
          try? await Task.sleep(for: .milliseconds(100))
          if counter === mine, mine?.name == "scroll", RunLoop.main.currentMode != .tracking { finish() }
        }
      }
    #else
      private static func count(_ name: String, on view: NSView) {
        finish()
        let next = Counter(name: name, window: view.window)
        next.start(view.displayLink(target: next, selector: #selector(Counter.frame)))
        counter = next
      }

      static func start() {
        let centre = NotificationCenter.default
        centre.addObserver(forName: NSScrollView.willStartLiveScrollNotification, object: nil, queue: .main) { note in
          nonisolated(unsafe) let moved = note.object
          MainActor.assumeIsolated { if let view = moved as? NSScrollView { count("scroll", on: view) } }
        }
        centre.addObserver(forName: NSScrollView.didEndLiveScrollNotification, object: nil, queue: .main) { _ in
          MainActor.assumeIsolated { finish() }
        }
        if UserDefaults.standard.bool(forKey: "meter-scroll") { Task { await drive() } }
      }

      /// Scrolls the screen's main list by itself on the Mac's fastest display, down then up, three times.
      private static func drive() async {
        try? await Task.sleep(for: .seconds(4))
        guard let window = NSApp.windows.first(where: \.isVisible),
          let screen = NSScreen.screens.max(by: { $0.maximumFramesPerSecond < $1.maximumFramesPerSecond })
        else { return }
        window.setFrameOrigin(CGPoint(x: screen.visibleFrame.minX, y: screen.visibleFrame.maxY - window.frame.height))
        try? await Task.sleep(for: .seconds(1))
        guard let view = window.contentView.flatMap(lists)?.max(by: { area($0) < area($1) }) else { return say("nothing scrolls") }
        for down in [true, false, true, false, true, false] {
          count(down ? "scroll down" : "scroll up", on: view)
          counter?.moves = { [weak view] elapsed in
            guard let view, let document = view.documentView else { return }
            let far = max(0, document.frame.height - view.contentView.bounds.height)
            let at = view.contentView.bounds.origin
            view.contentView.scroll(to: CGPoint(x: at.x, y: min(max(at.y + (down ? 1 : -1) * 4000 * elapsed, 0), far)))
            view.reflectScrolledClipView(view.contentView)
          }
          try? await Task.sleep(for: .seconds(3))
          finish()
        }
        say("done")
      }

      private static func lists(in view: NSView) -> [NSScrollView] {
        ((view as? NSScrollView).map { [$0] } ?? []) + view.subviews.flatMap(lists)
      }

      private static func area(_ view: NSView) -> Double { view.bounds.width * view.bounds.height }
    #endif

    private final class Counter: NSObject {
      let name: String
      var moves: ((Double) -> Void)?
      private var link: CADisplayLink?
      private var last = 0.0
      private var gaps: [Double] = []
      /// The main thread's own processor time in each frame, which a busy computer doesn't stretch.
      private var work: [Double] = []
      private var used = 0.0
      #if os(macOS)
        private let rate: Int
        private weak var window: NSWindow?
        private let began: String

        init(name: String, window: NSWindow?) {
          self.name = name
          self.window = window
          rate = window?.screen?.maximumFramesPerSecond ?? 0
          began = Self.seen(window)
        }

        /// Whether anyone could have seen the frames: macOS may draw fewer, or none, behind a lock screen or another window.
        private static func seen(_ window: NSWindow?) -> String {
          let session = CGSessionCopyCurrentDictionary() as? [String: Any]
          return "screen \(session?["CGSSessionScreenIsLocked"] as? Bool == true ? "LOCKED" : "unlocked"), "
            + "window \(window?.occlusionState.contains(.visible) == true ? "visible" : "HIDDEN")"
        }

        private var conditions: String {
          let now = Self.seen(window)
          return " [\(began)\(now == began ? "" : ", then \(now)")]"
        }
      #else
        private let rate = UIScreen.main.maximumFramesPerSecond
        private let conditions = ""
        init(name: String) { self.name = name }
      #endif

      func start(_ link: CADisplayLink) {
        self.link = link
        link.add(to: .main, forMode: .common)
      }

      @objc func frame(_ link: CADisplayLink) {
        if last > 0 {
          gaps.append(link.timestamp - last)
          moves?(link.timestamp - last)
        }
        last = link.timestamp
        let now = Double(clock_gettime_nsec_np(CLOCK_THREAD_CPUTIME_ID)) / 1e6
        if used > 0 { work.append(now - used) }
        used = now
      }

      /// The frames shown, those that came later than the display's own rate, and the longest wait for one.
      func finish() -> String? {
        link?.invalidate()
        guard gaps.count > 20 else { return nil }
        let budget = 1 / Double(max(rate, 60))
        let late = gaps.filter { $0 > budget * 1.5 }
        let time = gaps.reduce(0, +)
        return "\(name): \(gaps.count) frames at \(Int((Double(gaps.count) / time).rounded())) fps on a \(rate) Hz display, "
          + "\(late.count) late, longest \(String(format: "%.1f", (gaps.max() ?? 0) * 1000)) ms; main thread "
          + "\(String(format: "%.1f", work.sorted()[work.count / 2])) ms a frame, \(work.filter { $0 > budget * 1000 }.count) over budget, "
          + "most \(String(format: "%.1f", work.max() ?? 0)) ms\(conditions)"
      }
    }
  }
#else
  enum Meter {
    static func mark(_ name: String) {}
    static func watch(_ name: String, for seconds: Double = 0.8) {}
    static func start() {}
  }
#endif
