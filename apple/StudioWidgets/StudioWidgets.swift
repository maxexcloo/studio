import SwiftUI
import WidgetKit

@main
struct StudioWidgets: WidgetBundle {
  var body: some Widget {
    RecentWidget()
    CreateControl()
    #if os(iOS)
      CreateWidget()
      WorkActivity()
    #endif
  }
}

/// Create from Control Centre, the Lock Screen or the Action button.
struct CreateControl: ControlWidget {
  var body: some ControlWidgetConfiguration {
    StaticControlConfiguration(kind: "com.excloo.studio.create") {
      ControlWidgetButton(action: OpenCreate()) { Label("Create", systemImage: "sparkles") }
    }
    .displayName("Create")
    .description("Opens Studio ready to make something.")
  }
}

#if os(iOS)
  /// Create on the Lock Screen.
  struct CreateWidget: Widget {
    var body: some WidgetConfiguration {
      StaticConfiguration(kind: "create", provider: Always()) { _ in
        ZStack {
          AccessoryWidgetBackground()
          Image(systemName: "sparkles").font(.title2)
        }
        .widgetURL(URL(string: "studio://create"))
        .containerBackground(.clear, for: .widget)
        .accessibilityLabel("Create")
      }
      .configurationDisplayName("Create")
      .description("Opens Studio ready to make something.")
      .supportedFamilies([.accessoryCircular])
    }
  }

  /// A widget that never changes.
  private struct Always: TimelineProvider {
    struct Entry: TimelineEntry { let date = Date.now }
    func placeholder(in context: Context) -> Entry { Entry() }
    func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) { completion(Entry()) }
    func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
      completion(Timeline(entries: [Entry()], policy: .never))
    }
  }
#endif
