import StudioKit
import SwiftUI

extension Date {
  /// A time as Studio writes it, with or without fractions of a second.
  init?(studio text: String) {
    let plain = Date.ISO8601FormatStyle()
    guard let date = (try? plain.parse(text)) ?? (try? Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(text)) else { return nil }
    self = date
  }
}

extension DreamStateView {
  /// What Dream is doing or why it waits, with when it resumes.
  var summary: String {
    if paused { return "Paused" }
    let reason =
      if !error.isEmpty { error } else {
        switch status {
        case "exploring": "Exploring"
        case "learning": "Making Something"
        case "offline": "Waiting for Models"
        case "quota_reached": "Limit Reached"
        default: "Waiting to Run"
        }
      }
    let at = Date(milliseconds: resumesAt)
    guard at > .now else { return reason }
    return "\(reason) · Resumes \(Calendar.current.isDateInToday(at) ? at.formatted(date: .omitted, time: .shortened) : at.formatted(.relativeDay))"
  }

  /// The kinds Dream makes that have a daily limit.
  var kinds: [(kind: String, title: String, quota: DreamQuota)] {
    [("image", "Images", image, effective.images), ("video", "Videos", video, effective.videos)]
      .filter { $0.3 && $0.2.limit > 0 }.map { ($0.0, $0.1, $0.2) }
  }
}

/// What Dream is doing and has used of today's limits, what waits for an answer, and everywhere else it leads.
struct StatusView: View {
  @Environment(\.dismiss) private var dismiss
  @Environment(Router.self) private var router
  let dream: Dream
  let morning: () -> Void
  @State private var withdrawing = false

  var body: some View {
    NavigationStack {
      // Where it leads is there whether or not its state has come.
      Form {
        waiting
        if let state = dream.state.value {
          Section {
            LabeledContent("Status", value: state.summary)
            LabeledContent("Ready", value: "\(counted(dream.deck.ready("image"), "Image")) · \(counted(dream.deck.ready("video"), "Video"))")
            if state.pending > 0 { LabeledContent("On the Way", value: state.pending.formatted()) }
            if let cloud = state.cloud { LabeledContent("Cloud Today", value: line(cloud)) }
            if !state.locked.contains("paused") {
              Button(state.paused ? "Resume" : "Pause", systemImage: state.paused ? "play" : "pause") { dream.pause(!state.paused) }
            }
          }
          ForEach(state.kinds, id: \.kind) { kind, title, quota in
            Section {
              Gauge(value: Double(min(quota.used, quota.limit)), in: 0...Double(quota.limit)) {
                LabeledContent("\(title) Today", value: "\(quota.used) of \(quota.limit)").monospacedDigit()
              }
              .gaugeStyle(.accessoryLinearCapacity)
              if quota.used >= quota.limit, quota.admitted < quota.ceiling {
                AsyncButton(kind == "image" ? "Reset Image Limit" : "Reset Video Limit") { await dream.resetLimit(kind) }
              }
            } footer: {
              VStack(alignment: .leading) {
                if let shares = shares(state.today[kind]) { Text(shares) }
                if kind == "video", quota.lent > 0 { Text("\(quota.lent) Lent to Images While Videos Wait Unseen") }
              }
            }
          }
          let failed = state.counts.image.failed + state.counts.video.failed
          if failed > 0 {
            Section {
              Button("Withdraw Failed…", role: .destructive) { withdrawing = true }
                .confirmationDialog("Withdraw Failed Cards", isPresented: $withdrawing, titleVisibility: .visible) {
                  Button("Withdraw", role: .destructive) { Task { await dream.withdrawFailed() } }
                } message: {
                  Text("Takes \(counted(failed, "failed card")) out of Dream for good, rather than retrying them.")
                }
            }
          }
        } else if let failure = dream.state.failure {
          Section { LoadFailure(message: failure) { await dream.state.reload() } }
        } else {
          Section { ProgressView().frame(maxWidth: .infinity) }
        }
        places
      }
      .formStyle(.grouped)
      .drawerGround()
      .navigationTitle("Status")
      #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
      #endif
      .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
    }
    .drawer()
    #if os(macOS)
      .frame(width: 420, height: 460)
    #endif
  }

  /// What waits for an answer.
  @ViewBuilder private var waiting: some View {
    if dream.waitingAnswers > 0 {
      Section("Waiting") {
        if dream.picks > 0 { row("Morning Picks", "sunrise", dream.picks, morning) }
        if dream.suggestions > 0 { row("Suggestions", "lightbulb", dream.suggestions) { leave(.dreamSuggestions(project: nil)) } }
        if let ask = dream.avoiding {
          Text("Avoid “\(ask.phrase)” everywhere? You often dislike it.")
          Button("Avoid") { withAnimation { dream.save { $0.dislikes.refs.append(TasteRef(kind: "words", id: ask.phrase, never: true)) } } }
          Button("Dismiss") { withAnimation { dream.dismiss(ask) } }
        }
      }
    }
  }

  private var places: some View {
    Section {
      if dream.suggestions == 0 { row("Suggestions", "lightbulb") { leave(.dreamSuggestions(project: nil)) } }
      row("Projects", "folder") { leave(.dreamProjects) }
      if dream.tastes { row("Taste", "sparkles") { leave(.taste) } }
      row("Discards", "archivebox") { leave(.dreamDiscards) }
      row("Dream Settings", "gear") { leave(.dreamSettings) }
    }
  }

  private func leave(_ route: Route) {
    dismiss()
    router.open(route)
  }

  private func row(_ title: String, _ symbol: String, _ count: Int = 0, _ open: @escaping () -> Void) -> some View {
    Button(action: open) {
      LabeledContent {
        HStack(spacing: 8) {
          if count > 0 { Text(count, format: .number).monospacedDigit() }
          Image(systemName: "chevron.forward").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
        }
      } label: {
        Label(title, systemImage: symbol)
      }
      .contentShape(.rect)
    }
    .buttonStyle(.plain)
    .accessibilityLabel(count > 0 ? "\(title), \(count)" : title)
  }

  /// Today's share of a kind's cards from each part of the mix that gave any.
  private func shares(_ split: DreamSplit?) -> String? {
    guard let split else { return nil }
    let total = split.comparison + split.existing + split.new
    guard total > 0 else { return nil }
    return [("Comparisons", split.comparison), ("Gallery", split.existing), ("New", split.new)]
      .filter { $0.1 > 0 }
      .map { "\($0.0) \((Double($0.1) / Double(total)).formatted(.percent.precision(.fractionLength(0))))" }
      .joined(separator: " · ")
  }

  private func line(_ cloud: DreamCloudStatus) -> String {
    guard cloud.held else { return cloud.today.formatted() }
    let until = cloud.resetsAt.flatMap(Date.init(studio:)).map { " Until \($0.formatted(.relativeDay))" } ?? ""
    return "\(cloud.today.formatted()) · Running Locally\(until)"
  }
}
