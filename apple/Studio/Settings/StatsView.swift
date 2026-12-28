import StudioKit
import SwiftUI

/// What this account has made, at a glance.
struct StatsView: View {
  @Environment(Session.self) private var session

  @State private var stats: StoreAccountStats?

  var body: some View {
    SettingsForm(page: .stats, value: $stats) {
      try await session.send(API.getStats(timeZone: TimeZone.current.identifier))
    } content: { stats in
      Section("Made") {
        fact("Images", stats.images.formatted())
        fact("Videos", stats.videos.formatted())
        if stats.audio > 0 { fact("Audio", stats.audio.formatted()) }
        fact("Megapixels", stats.megapixels.formatted(.number.precision(.fractionLength(0...1))))
        fact("Render Time", Self.long(stats.milliseconds))
        if stats.upscales > 0 { fact("Upscales", stats.upscales.formatted()) }
      }
      Section("Days") {
        fact("Active Days", stats.activeDays.formatted())
        if let day = Self.day(stats.busiestDay) { fact("Busiest Day", day) }
        fact("Current Streak", Self.count(stats.streak, "day"))
        if let day = Self.day(stats.firstDay) { fact("First Result", day) }
        fact("Longest Streak", Self.count(stats.longestStreak, "day"))
        if stats.busiestOutputs > 0 { fact("Most in a Day", Self.count(stats.busiestOutputs, "result")) }
        if let model = stats.modelName, !model.isEmpty { fact("Most-Used Model", model) }
      }
    }
  }

  private func fact(_ name: String, _ value: String) -> some View {
    LabeledContent(name) { Text(value).monospacedDigit() }
  }

  private static func count(_ count: Int, _ noun: String) -> String { "\(count.formatted()) \(noun)\(count == 1 ? "" : "s")" }

  /// A date as Studio sends it, 2026-12-06, read in this time zone.
  private static func day(_ text: String?) -> String? {
    guard let text, let date = try? Date(text, strategy: .iso8601.year().month().day()) else { return nil }
    return date.formatted(Date.FormatStyle(timeZone: .gmt).day().month(.abbreviated).year())
  }

  private static func long(_ milliseconds: Int) -> String {
    Duration.milliseconds(milliseconds).formatted(.units(allowed: [.hours, .minutes, .seconds], width: .abbreviated, maximumUnitCount: 2))
  }
}
