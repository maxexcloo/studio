// Built only with -D MEASURE: logs how long launch took and how many frames came late while scrolling.
#if MEASURE
  import OSLog
  import QuartzCore
  import SwiftUI

  enum Meter {
    private static let log = Logger(subsystem: "com.excloo.studio.meter", category: "meter")

    private static func say(_ text: String) { log.notice("METER \(text, privacy: .public)") }

    private static var link: CADisplayLink?
    private static let target = Target()
    private static var marked: Set<String> = []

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

    #if os(iOS)
      static func watchFrames() {
        guard link == nil else { return }
        link = CADisplayLink(target: target, selector: #selector(Target.frame))
        link?.add(to: .main, forMode: .common)
      }

      fileprivate final class Target: NSObject {
        private var last = 0.0
        private var frames = 0
        private var late = 0
        private var lost = 0.0
        private var worst = 0.0

        @objc func frame(_ link: CADisplayLink) {
          defer { last = link.timestamp }
          // The run loop tracks while a finger drags and while the scroll runs on after it.
          guard RunLoop.main.currentMode == .tracking else {
            if frames > 30 {
              say(
                "scrolled \(frames) frames, \(late) late, worst \(Int(worst * 1000)) ms, \(String(format: "%.1f", lost * 1000 / (Double(frames) * link.duration))) ms/s hitch")
            }
            (frames, late, lost, worst) = (0, 0, 0, 0)
            return
          }
          guard frames > 0 else {
            frames = 1
            return
          }
          frames += 1
          let gap = link.timestamp - last
          if gap > link.duration * 1.5 {
            late += 1
            lost += gap - link.duration
            worst = max(worst, gap)
          }
        }
      }
    #else
      static func watchFrames() {}
      private final class Target {}
    #endif
  }
#endif
