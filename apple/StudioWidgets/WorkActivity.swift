#if os(iOS)
  import ActivityKit
  import SwiftUI
  import WidgetKit

  /// The run being made, on the Lock Screen and in the Dynamic Island.
  struct WorkActivity: Widget {
    var body: some WidgetConfiguration {
      ActivityConfiguration(for: WorkAttributes.self) { context in
        VStack(alignment: .leading, spacing: 10) {
          HStack {
            Label(context.state.title, systemImage: symbol(context.state)).font(.headline).lineLimit(1)
            Spacer()
            Trailing(state: context.state, stale: context.isStale).font(.subheadline.monospacedDigit()).foregroundStyle(.secondary)
          }
          Bar(state: context.state)
          Note(state: context.state, stale: context.isStale).font(.footnote).foregroundStyle(.secondary)
        }
        .padding(16)
        .widgetURL(address(context.state))
      } dynamicIsland: { context in
        DynamicIsland {
          DynamicIslandExpandedRegion(.leading) { Image(systemName: symbol(context.state)).font(.title3).foregroundStyle(.tint) }
          DynamicIslandExpandedRegion(.trailing) {
            Trailing(state: context.state, stale: context.isStale).font(.subheadline.monospacedDigit())
          }
          DynamicIslandExpandedRegion(.center) { Text(context.state.title).font(.headline).lineLimit(1) }
          DynamicIslandExpandedRegion(.bottom) {
            VStack(alignment: .leading, spacing: 8) {
              Bar(state: context.state)
              Note(state: context.state, stale: context.isStale).font(.footnote).foregroundStyle(.secondary)
            }
          }
        } compactLeading: {
          Image(systemName: symbol(context.state)).foregroundStyle(.tint)
        } compactTrailing: {
          Ring(state: context.state)
        } minimal: {
          Ring(state: context.state)
        }
        .widgetURL(address(context.state))
      }
    }

    /// The item it made once it has, else Activity.
    private func address(_ state: WorkAttributes.ContentState) -> URL? {
      URL(string: state.finished ? state.item.map { "studio://images/\($0)" } ?? "studio://activity" : "studio://activity")
    }

    private func symbol(_ state: WorkAttributes.ContentState) -> String { state.finished ? "checkmark.circle.fill" : "sparkles" }
  }

  private struct Bar: View {
    let state: WorkAttributes.ContentState

    var body: some View {
      if state.finished {
        ProgressView(value: 1)
      } else if let began = state.began, let ends = state.ends, ends > began {
        ProgressView(timerInterval: began...ends, countsDown: false) { EmptyView() } currentValueLabel: { EmptyView() }
      } else {
        ProgressView(value: Double(state.progress), total: 100)
      }
    }
  }

  private struct Ring: View {
    let state: WorkAttributes.ContentState

    var body: some View {
      if state.finished {
        Image(systemName: "checkmark").foregroundStyle(.tint)
      } else {
        ProgressView(value: Double(state.progress), total: 100).progressViewStyle(.circular)
      }
    }
  }

  private struct Trailing: View {
    let state: WorkAttributes.ContentState
    let stale: Bool

    var body: some View {
      if state.finished {
        Text("Done")
      } else if let ends = state.ends, ends > .now, !stale {
        Text(timerInterval: Date.now...ends, showsHours: false).multilineTextAlignment(.trailing).frame(maxWidth: 60)
      } else {
        Text("\(state.progress)%")
      }
    }
  }

  private struct Note: View {
    let state: WorkAttributes.ContentState
    let stale: Bool

    var body: some View {
      if stale, !state.finished {
        Text("Open Studio to catch up")
      } else if state.waiting > 0 {
        Text("\(state.phase) · \(state.waiting) waiting")
      } else {
        Text(state.phase)
      }
    }
  }
#endif
